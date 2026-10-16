import { afterEach, describe, expect, it, vi } from "vitest";

import { INSPECT_BUDGET_MS, TinyFishClient, TinyFishError, inspectPollPlan, listingsToMarkdown, readJobPage, screenshotStepIds } from "./client.js";

const fetchMock = vi.fn();

afterEach(() => {
  fetchMock.mockReset();
});

function client(apiKey = "test-key"): TinyFishClient {
  return new TinyFishClient({ apiKey, fetchImpl: fetchMock as unknown as typeof fetch });
}

describe("TinyFishClient", () => {
  it("searches with the Search API and an API key header", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      query: "nurse job openings hiring Lagos",
      results: [
        { position: 1, site_name: "greenhouse.io", snippet: "Apply", title: "Ward nurse", url: "https://boards.greenhouse.io/acme/jobs/9" },
      ],
      total_results: 1,
      page: 0,
    }));
    const hits = await client().search({ query: "nurse job openings hiring Lagos", purpose: "Find nurse jobs in Lagos", countryCode: "NG" });
    expect(hits).toEqual([
      {
        title: "Ward nurse",
        siteName: "greenhouse.io",
        url: "https://boards.greenhouse.io/acme/jobs/9",
        snippet: "Apply",
      },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url.startsWith("https://api.search.tinyfish.ai?")).toBe(true);
    expect(url).toContain("location=NG");
    expect(url).toContain("purpose=");
    expect(init.method).toBe("GET");
    expect(headers(init).get("X-API-Key")).toBe("test-key");
    expect(url).toContain("exclude_domains=");
    expect(url).not.toContain("site%3A");
  });

  it("scopes an employer search with include_domains and keeps the result date", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      results: [{ position: 1, site_name: "kpmg.com", snippet: "Audit intern", title: "Audit intern", url: "https://kpmg.com/careers/1", date: "2026-10-01" }],
    }));
    const hits = await client().search({ query: "KPMG internship UK", purpose: "Find KPMG internships", includeDomains: ["kpmg.com", "kpmg.taleo.net"] });
    expect(hits[0]?.posted).toBe("2026-10-01");
    const [url] = fetchMock.mock.calls[0] as [string];
    const params = new URL(url).searchParams;
    expect(params.get("include_domains")).toBe("kpmg.com,kpmg.taleo.net");
    expect(params.has("exclude_domains")).toBe(false);
    expect(params.get("query")).toBe("KPMG internship UK");
  });

  it("stays under the documented 30 searches a minute per key", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ results: [] }));
    const shared = client();
    for (let call = 0; call < 28; call += 1) await shared.search({ query: "nurse", purpose: "jobs" });
    await expect(shared.search({ query: "nurse", purpose: "jobs" })).rejects.toMatchObject({ code: "RATE_LIMIT_EXCEEDED" });
    expect(fetchMock).toHaveBeenCalledTimes(28);
  });

  it("starts an async automation and polls or cancels that run", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ run_id: "run-1" }))
      .mockResolvedValueOnce(jsonResponse({
        run_id: "run-1",
        status: "COMPLETED",
        result: { submitted: true, confirmation: "Application received", notes: "" },
        error: null,
      }))
      .mockResolvedValueOnce(jsonResponse({ run_id: "run-1", status: "CANCELLED" }));
    const api = client();
    const started = await api.startApplication({
      url: "https://boards.greenhouse.io/acme/jobs/9",
      goal: "Apply with Ada",
      proxyCountry: "US",
    });
    expect(started).toEqual({ runId: "run-1" });
    const startInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://agent.tinyfish.ai/v1/automation/run-async");
    const body = JSON.parse(String(startInit.body)) as Record<string, unknown>;
    expect(body.url).toBe("https://boards.greenhouse.io/acme/jobs/9");
    expect(body.browser_profile).toBe("stealth");
    expect(body.proxy_config).toEqual({ enabled: true, country_code: "US" });
    expect(body.goal).toBe("Apply with Ada");
    expect(body.output_schema).toMatchObject({ type: "object" });
    expect(JSON.stringify(body.output_schema)).not.toContain("additionalProperties");
    expect(body.agent_config).toEqual({ max_duration_seconds: 300 });
    expect(body).not.toHaveProperty("api_integration");

    const snapshot = await api.getRun("run-1");
    expect(snapshot.status).toBe("COMPLETED");
    expect(snapshot.result).toMatchObject({ submitted: true });
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://agent.tinyfish.ai/v1/runs/run-1?screenshots=none&html=none");

    await api.cancelRun("run-1");
    expect(String(fetchMock.mock.calls[2]?.[0])).toBe("https://agent.tinyfish.ai/v1/runs/run-1/cancel");
    expect((fetchMock.mock.calls[2]?.[1] as RequestInit).method).toBe("POST");
  });

  it("opens a job page with run-async and stops polling when the run finishes", async () => {
    const sleeps: number[] = [];
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ run_id: "job-1" }))
      .mockResolvedValueOnce(jsonResponse({ run_id: "job-1", status: "RUNNING" }))
      .mockResolvedValueOnce(jsonResponse({
        run_id: "job-1",
        status: "COMPLETED",
        result: {
          title: "Data intern",
          company: "Kuda",
          location: "Lagos",
          remote: "hybrid",
          deadline: "30 June",
          requirements: "Excel",
          eligibility: "OND to BSc",
          salary: "",
          apply_url: "https://jobs.example/data-intern/apply",
        },
      }));
    const api = new TinyFishClient({
      apiKey: "test-key",
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const page = await api.inspectJob("https://jobs.example/data-intern");
    expect(page.title).toBe("Data intern");
    expect(page.applyUrl).toBe("https://jobs.example/data-intern/apply");
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://agent.tinyfish.ai/v1/automation/run-async");
    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as { goal: string; url: string };
    expect(body.url).toBe("https://jobs.example/data-intern");
    expect(body.goal).toContain("Do not submit");
    expect(sleeps.length).toBeGreaterThan(0);
    expect(readJobPage({ title: "Analyst", reasoning: "hidden" }, "https://jobs.example/a").title).toBe("Analyst");
  });

  it("fetches page html and absolute links, and surfaces a per-url error", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      results: [{
        text: '<a href="https://www.jobberman.com/listings/nurse">Ward nurse</a>',
        links: ["https://www.myjobmag.com/job/lab-analyst"],
      }],
      errors: [],
    }));
    const text = await client().fetchPage("https://www.jobberman.com/jobs");
    expect(text).toContain("Ward nurse");
    expect(text).toContain("https://www.myjobmag.com/job/lab-analyst");
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.fetch.tinyfish.ai");
    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as {
      urls: string[];
      format: string;
      links: boolean;
      purpose: string;
      per_url_timeout_ms: number;
    };
    expect(body.urls).toEqual(["https://www.jobberman.com/jobs"]);
    expect(body.format).toBe("html");
    expect(body.links).toBe(true);
    expect(body.purpose).toContain("listings");
    expect(body.per_url_timeout_ms).toBe(90_000);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);

    fetchMock.mockResolvedValueOnce(jsonResponse({ results: [], errors: [{ url: "https://www.jobberman.com/jobs", error: "timeout" }] }));
    await expect(client().fetchPage("https://www.jobberman.com/jobs")).rejects.toMatchObject({ code: "timeout" });
  });

  it("polls a listing run until the structured result is ready", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ run_id: "board-1" }))
      .mockResolvedValueOnce(jsonResponse({ run_id: "board-1", status: "PENDING" }))
      .mockResolvedValueOnce(jsonResponse({
        run_id: "board-1",
        status: "COMPLETED",
        result: { listings: [{ title: "Ward nurse", url: "https://www.jobberman.com/listings/ward-nurse" }] },
      }));
    const api = new TinyFishClient({ apiKey: "test-key", fetchImpl: fetchMock as unknown as typeof fetch, sleep: async () => {} });
    const text = await api.scrapeListings("https://www.jobberman.com/jobs");
    expect(text).toBe("[Ward nurse](https://www.jobberman.com/listings/ward-nurse)");
    const goal = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as { goal: string; output_schema: { required: string[] } };
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://agent.tinyfish.ai/v1/automation/run-async");
    expect(goal.goal).toContain("absolute URL");
    expect(goal.output_schema.required).toEqual(["listings"]);
    expect(JSON.stringify(goal.output_schema)).not.toContain("additionalProperties");
    expect(goal).not.toHaveProperty("agent_config.mode");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(listingsToMarkdown({ listings: [] })).toBe("");
    expect(
      listingsToMarkdown({
        listings: [{ title: "", url: "https://bloomberg.avature.net/careers/JobDetail/Markets-Analyst/21620" }],
      }),
    ).toBe("[Markets Analyst](https://bloomberg.avature.net/careers/JobDetail/Markets-Analyst/21620)");
  });

  it("asks the Meta agent for title, url, and location without changing other listing runs", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ run_id: "meta-1" }))
      .mockResolvedValueOnce(jsonResponse({
        run_id: "meta-1",
        status: "COMPLETED",
        result: {
          jobs: [{
            title: "Software Engineer, Product",
            url: "https://www.metacareers.com/profile/job_details/1981788412485869",
            location: "London, UK",
          }],
        },
      }));
    const api = new TinyFishClient({ apiKey: "test-key", fetchImpl: fetchMock as unknown as typeof fetch, sleep: async () => {} });
    const text = await api.scrapeMetaJobs("https://www.metacareers.com/jobs?q=software+engineer");
    const goal = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as {
      url: string;
      goal: string;
      output_schema: { required: string[]; properties: { jobs: { items: { required: string[] } } } };
    };
    expect(goal.url).toBe("https://www.metacareers.com/jobs?q=software+engineer");
    expect(goal.goal).toContain("Meta careers");
    expect(goal.goal).toContain("at least 20");
    expect(goal.output_schema.required).toEqual(["jobs"]);
    expect(goal.output_schema.properties.jobs.items.required).toEqual(["title", "url", "location"]);
    expect(JSON.stringify(goal.output_schema)).not.toContain("additionalProperties");
    expect(text).toContain("Software Engineer, Product");
    expect(text).not.toContain("listings");
  });

  it("refuses to call TinyFish without a key and surfaces API errors", async () => {
    await expect(client("").search({ query: "nurse", purpose: "jobs" })).rejects.toMatchObject({
      code: "MISSING_API_KEY",
    });
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValue(jsonResponse({ error: { code: "INSUFFICIENT_CREDITS", message: "empty wallet" } }, 402));
    await expect(client().search({ query: "nurse", purpose: "jobs" })).rejects.toBeInstanceOf(TinyFishError);
  });

  it("rejects additionalProperties in the form schema and keeps the INVALID_INPUT body", async () => {
    const payload = {
      error: {
        code: "INVALID_INPUT",
        message: 'output_schema field "additionalProperties" is not supported at #.',
        details: [{ path: ["output_schema"], message: 'field "additionalProperties" is not supported' }],
      },
      request_id: "req-1",
    };
    fetchMock.mockResolvedValue(jsonResponse(payload, 400));
    const error = await client()
      .inspectApplication("https://boards.greenhouse.io/acme/jobs/9")
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TinyFishError);
    const tiny = error as TinyFishError;
    expect(tiny.code).toBe("INVALID_INPUT");
    expect(tiny.status).toBe(400);
    expect(tiny.message).toContain("additionalProperties");
    expect(tiny.message).toContain("output_schema");
    expect(tiny.body).toContain("INVALID_INPUT");
    expect(tiny.body).toContain("req-1");
    const posted = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as {
      url: string;
      goal: string;
      output_schema: unknown;
      agent_config: Record<string, unknown>;
    };
    expect(posted.url).toBe("https://boards.greenhouse.io/acme/jobs/9");
    expect(posted.goal.length).toBeGreaterThan(0);
    expect(JSON.stringify(posted.output_schema)).not.toContain("additionalProperties");
    expect(posted.agent_config).toEqual({ max_duration_seconds: 240 });
    expect(posted.agent_config.mode).toBeUndefined();
  });

  it("polls a job read for about three and a half minutes, then retries once", async () => {
    const plan = inspectPollPlan(INSPECT_BUDGET_MS);
    expect(plan[0]).toBe(2_000);
    expect(Math.max(...plan)).toBeLessThanOrEqual(12_000);
    expect(plan.some((wait) => wait > 3_000)).toBe(true);
    const budget = plan.reduce((sum, wait) => sum + wait, 0);
    expect(budget).toBe(INSPECT_BUDGET_MS);
    expect(budget).toBeGreaterThan(90_000);
    expect(budget).toBeLessThanOrEqual(240_000);

    const sleeps: number[] = [];
    const lines: string[] = [];
    let started = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/run-async")) {
        started += 1;
        const body = JSON.parse(String(init?.body)) as { agent_config: { max_duration_seconds: number } };
        expect(body.agent_config.max_duration_seconds).toBe(240);
        return jsonResponse({ run_id: `run-${started}` });
      }
      if (target.endsWith("/cancel")) return jsonResponse({ error: { code: "GONE", message: "already finished" } }, 409);
      return jsonResponse({ run_id: "run", status: "RUNNING" });
    });
    const api = new TinyFishClient({
      apiKey: "test-key",
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      log: {
        info(message) {
          lines.push(message);
        },
        warn(message) {
          lines.push(message);
        },
        error(message) {
          lines.push(message);
        },
      },
    });
    const error = await api.inspectJob("https://jobs.example/slow").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TinyFishError);
    const tiny = error as TinyFishError;
    expect(tiny.code).toBe("TIMEOUT");
    expect(tiny.runId).toBe("run-2");
    expect(started).toBe(2);
    expect(sleeps.slice(0, plan.length)).toEqual(plan);
    expect(sleeps.slice(plan.length)).toEqual(plan);
    const logged = lines.join("\n");
    expect(logged).toContain("Job link timeout run=run-1 status=RUNNING");
    expect(logged).toContain("Job link timeout run=run-2 status=RUNNING");
    expect(logged).toContain("Job link run run-1 status=RUNNING");
    expect(logged).toContain("Job link cancel run=run-1");
  });

  it("retries a failed run once and ignores one slow poll", async () => {
    const lines: string[] = [];
    let started = 0;
    let polls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      const target = String(url);
      if (target.endsWith("/run-async")) {
        started += 1;
        return jsonResponse({ run_id: `run-${started}` });
      }
      if (target.endsWith("/cancel")) return jsonResponse({ status: "CANCELLED" });
      polls += 1;
      if (polls === 1) {
        const timeout = new Error("The operation was aborted due to timeout");
        timeout.name = "TimeoutError";
        throw timeout;
      }
      if (started === 1) {
        return jsonResponse({ run_id: "run-1", status: "FAILED", error: { message: "browser crashed" } });
      }
      return jsonResponse({
        run_id: "run-2",
        status: "COMPLETED",
        result: {
          title: "Ward nurse",
          company: "Kuda",
          location: "Lagos",
          remote: "onsite",
          deadline: "",
          posted: "",
          requirements: "",
          eligibility: "",
          salary: "",
          apply_url: "https://jobs.example/nurse",
        },
      });
    });
    const api = new TinyFishClient({
      apiKey: "test-key",
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      log: {
        info(message) {
          lines.push(message);
        },
        warn(message) {
          lines.push(message);
        },
        error(message) {
          lines.push(message);
        },
      },
    });
    const page = await api.inspectJob("https://jobs.example/nurse");
    expect(page.title).toBe("Ward nurse");
    expect(started).toBe(2);
    const logged = lines.join("\n");
    expect(logged).toContain("Job link poll run=run-1 status=TIMEOUT");
    expect(logged).toContain("Job link run run-1 status=FAILED body=browser crashed");
  });

  it("keeps polling the same run after telling the caller it is still open", async () => {
    const plan = inspectPollPlan(INSPECT_BUDGET_MS);
    let started = 0;
    let follow = false;
    const sleeps: number[] = [];
    fetchMock.mockImplementation(async (url: string) => {
      const target = String(url);
      if (target.endsWith("/run-async")) {
        started += 1;
        return jsonResponse({ run_id: `run-${started}` });
      }
      if (target.endsWith("/cancel")) return jsonResponse({ status: "CANCELLED" });
      if (follow) {
        return jsonResponse({
          run_id: "run-2",
          status: "COMPLETED",
          result: {
            title: "Ward nurse",
            company: "Kuda",
            location: "Lagos",
            remote: "onsite",
            deadline: "",
            posted: "",
            requirements: "A student ID",
            eligibility: "",
            salary: "",
            apply_url: "https://jobs.example/nurse",
          },
        });
      }
      return jsonResponse({ run_id: "run", status: "RUNNING" });
    });
    const api = new TinyFishClient({
      apiKey: "test-key",
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    let noted = "";
    const page = await api.inspectJob("https://jobs.example/nurse", {
      onStillReading: (update) => {
        follow = true;
        noted = update.runId;
      },
    });
    expect(page.title).toBe("Ward nurse");
    expect(page.requirements).toBe("A student ID");
    expect(started).toBe(2);
    expect(noted).toBe("run-2");
    expect(sleeps).toEqual([...plan, ...plan]);
  });

  it("downloads the latest step that captured a screenshot, with the API key", async () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          run_id: "run-1",
          steps: [
            { id: "step-a", screenshot: "https://cdn.example/a.jpg" },
            { id: "step-b", screenshot: "https://cdn.example/b.jpg" },
            { id: "step-c", screenshot: null },
          ],
        }),
      )
      .mockResolvedValueOnce(new Response(jpeg, { status: 200, headers: { "Content-Type": "image/jpeg" } }));
    const bytes = await client().confirmationImage("run-1");
    expect(bytes).toEqual(jpeg);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://agent.tinyfish.ai/v1/runs/run-1/steps/step-b/screenshot");
    const init = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(headers(init).get("X-API-Key")).toBe("test-key");
    expect(headers(init).get("Accept")).toBe("image/jpeg");
  });

  it("walks back one step when the newest screenshot fails, and returns null with no screenshots", async () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ steps: [{ id: "step-a", screenshot: "x" }, { id: "step-b", screenshot: "y" }] }),
      )
      .mockResolvedValueOnce(new Response("gone", { status: 404 }))
      .mockResolvedValueOnce(new Response(jpeg, { status: 200 }));
    expect(await client().confirmationImage("run-2")).toEqual(jpeg);
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("/steps/step-a/screenshot");

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(jsonResponse({ steps: [{ id: "step-a", screenshot: null }] }));
    expect(await client().confirmationImage("run-3")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("screenshotStepIds", () => {
  it("keeps newest first, skips steps without a screenshot, and drops unsafe ids", () => {
    expect(
      screenshotStepIds([
        { id: "one", screenshot: "a" },
        { id: "../escape", screenshot: "b" },
        { id: "two", screenshot: "" },
        { id: "three", screenshot: "c" },
        "junk",
      ]),
    ).toEqual(["three", "one"]);
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function headers(init: RequestInit): Headers {
  return new Headers(init.headers);
}
