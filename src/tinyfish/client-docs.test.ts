import { afterEach, describe, expect, it, vi } from "vitest";

import { APPLICATION_OUTPUT_SCHEMA } from "../jobs/apply.js";
import { TinyFishClient, pageStatusCode, readFetchBatch } from "./client.js";

const fetchMock = vi.fn();

afterEach(() => {
  fetchMock.mockReset();
});

function client(): TinyFishClient {
  return new TinyFishClient({ apiKey: "test-key", fetchImpl: fetchMock as unknown as typeof fetch, sleep: async () => undefined });
}

function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...extra } });
}

/** https://docs.tinyfish.ai/key-concepts/structured-output: keywords outside this list are rejected with 400. */
const ALLOWED = new Set(["anyOf", "enum", "format", "items", "maxItems", "maximum", "minItems", "minimum", "nullable", "properties", "propertyOrdering", "required", "type"]);

function schemaProblems(node: unknown, path = "#", depth = 0): string[] {
  if (!node || typeof node !== "object" || Array.isArray(node)) return [`${path} is not an object schema`];
  const record = node as Record<string, unknown>;
  const problems: string[] = [];
  if (depth > 10) problems.push(`${path} is deeper than 10`);
  for (const key of Object.keys(record)) if (!ALLOWED.has(key)) problems.push(`${path}.${key} is not allowed`);
  if (Array.isArray(record.type)) problems.push(`${path} uses a type array`);
  if (record.enum && record.type !== "string") problems.push(`${path} enum needs type string`);
  const properties = record.properties as Record<string, unknown> | undefined;
  for (const name of (record.required as string[] | undefined) ?? []) {
    if (!properties || !(name in properties)) problems.push(`${path} requires missing ${name}`);
  }
  for (const [name, child] of Object.entries(properties ?? {})) problems.push(...schemaProblems(child, `${path}/${name}`, depth + 1));
  if (record.items) problems.push(...schemaProblems(record.items, `${path}/items`, depth + 1));
  return problems;
}

function agentBodies(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls
    .filter(([url]) => String(url).includes("/v1/automation/"))
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

describe("TinyFish agent goals and schemas follow the docs", () => {
  it("sends schemas the structured-output validator accepts, and no beta-only fields", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/v1/automation/run-async")) return jsonResponse({ run_id: "run-1" });
      return jsonResponse({ run_id: "run-1", status: "COMPLETED", result: { page_status: "ok", title: "Intern", apply_url: "https://x.example/1", listings: [] } });
    });
    const api = client();
    await api.inspectJob("https://jobs.example.com/1");
    await api.inspectApplication("https://jobs.example.com/1");
    await api.scrapeListings("https://jobs.example.com");
    await api.startApplication({ url: "https://jobs.example.com/1", goal: "Apply", proxyCountry: null });
    const bodies = agentBodies();
    expect(bodies).toHaveLength(4);
    for (const body of bodies) {
      expect(schemaProblems(body.output_schema)).toEqual([]);
      expect((body.output_schema as { type: string }).type).toBe("object");
      expect(body.agent_config).toEqual({ max_duration_seconds: expect.any(Number) });
      expect(body).not.toHaveProperty("capture_config");
    }
    expect(schemaProblems(APPLICATION_OUTPUT_SCHEMA)).toEqual([]);
  });

  it("writes goals with steps, a cookie banner rule, guardrails, and edge cases", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/v1/automation/run-async")) return jsonResponse({ run_id: "run-1" });
      return jsonResponse({ run_id: "run-1", status: "COMPLETED", result: { page_status: "ok", title: "Intern", apply_url: "https://x.example/1", listings: [] } });
    });
    const api = client();
    await api.inspectJob("https://jobs.example.com/1");
    await api.inspectApplication("https://jobs.example.com/1");
    await api.scrapeListings("https://jobs.example.com");
    for (const body of agentBodies()) {
      const goal = String(body.goal);
      expect(goal).toMatch(/^1\. /m);
      expect(goal).toMatch(/cookie or consent banner/i);
      expect(goal).toMatch(/captcha/i);
    }
    const [job, form] = agentBodies();
    expect(String(job?.goal)).toContain('"page_status": "ok"');
    expect(String(form?.goal)).toContain("Do not fill or click Submit");
  });

  it("treats a COMPLETED run that reports a closed, missing, or blocked page as that failure, without a retry", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/v1/automation/run-async")) return jsonResponse({ run_id: "run-1" });
      return jsonResponse({ run_id: "run-1", status: "COMPLETED", result: { page_status: "closed", title: "Intern", apply_url: "" } });
    });
    await expect(client().inspectJob("https://jobs.example.com/1")).rejects.toMatchObject({ code: "POSTING_CLOSED" });
    expect(agentBodies()).toHaveLength(1);
    expect(pageStatusCode({ page_status: "blocked", title: "x" })).toBe("SITE_BLOCKED");
    expect(pageStatusCode({ page_status: "not_found" })).toBe("PAGE_NOT_FOUND");
    expect(pageStatusCode({ page_status: "not_a_posting" })).toBe("NOT_A_POSTING");
    expect(pageStatusCode({ page_status: "ok", title: "Intern" })).toBeNull();
    expect(pageStatusCode({ reason: "Access denied by the site" })).toBe("SITE_BLOCKED");
  });

  it("does not rerun an AGENT_FAILURE, and reruns a SYSTEM_FAILURE once", async () => {
    const failing = (category: string) =>
      fetchMock.mockImplementation(async (url: string) => {
        if (url.includes("/v1/automation/run-async")) return jsonResponse({ run_id: "run-1" });
        return jsonResponse({ run_id: "run-1", status: "FAILED", error: { code: "TASK_FAILED", message: "no form", category, retry_after: null } });
      });
    failing("AGENT_FAILURE");
    await expect(client().inspectJob("https://jobs.example.com/1")).rejects.toMatchObject({ code: "TASK_FAILED" });
    expect(agentBodies()).toHaveLength(1);
    fetchMock.mockReset();
    failing("SYSTEM_FAILURE");
    await expect(client().inspectJob("https://jobs.example.com/1")).rejects.toMatchObject({ code: "FAILED" });
    expect(agentBodies()).toHaveLength(2);
  });

  it("reads the run error code, category, and retry_after", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ run_id: "run-1", status: "FAILED", error: { code: "SITE_BLOCKED", message: "blocked", category: "AGENT_FAILURE", retry_after: 30 } }));
    const run = await client().getRun("run-1");
    expect(run).toMatchObject({ errorCode: "SITE_BLOCKED", errorCategory: "AGENT_FAILURE", retryAfterSeconds: 30 });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("screenshots=none&html=none");
  });
});

describe("TinyFish Search and Fetch follow the docs", () => {
  it("pauses Search for Retry-After seconds after a 429", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: "RATE_LIMIT_EXCEEDED", message: "slow down" } }, 429, { "Retry-After": "30" }));
    const api = client();
    await expect(api.search({ query: "nurse", purpose: "jobs" })).rejects.toMatchObject({ status: 429 });
    await expect(api.search({ query: "nurse", purpose: "jobs" })).rejects.toMatchObject({ code: "RATE_LIMIT_EXCEEDED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads a posting through Fetch as markdown with iframe links, bounded per URL", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      results: [{ url: "https://acme.com/careers/1", final_url: "https://acme.com/careers/1-intern", title: "Intern", description: "Join", text: "# Intern", published_date: "2026-09-01", iframe_links: ["https://boards.greenhouse.io/embed/job_app?token=1"] }],
      errors: [],
    }));
    const page = await client().readPosting("https://acme.com/careers/1");
    expect(page).toMatchObject({ finalUrl: "https://acme.com/careers/1-intern", publishedDate: "2026-09-01", iframeLinks: ["https://boards.greenhouse.io/embed/job_app?token=1"] });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.fetch.tinyfish.ai");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ urls: ["https://acme.com/careers/1"], format: "markdown", iframe_links: true, per_url_timeout_ms: 30_000 });
    expect(typeof body.purpose).toBe("string");
  });

  it("checks up to ten links in one Fetch call and keeps per-URL errors", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      results: [{ url: "https://a.example/1", final_url: "https://a.example/1", title: "A", text: "x", links: [] }],
      errors: [{ url: "https://b.example/2", error: "page_not_found", status: 404 }],
    }));
    const urls = Array.from({ length: 12 }, (_, index) => `https://a.example/${index}`);
    const batch = await client().checkLinks(urls);
    expect(batch.errors).toEqual([{ url: "https://b.example/2", error: "page_not_found", status: 404 }]);
    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as { urls: string[]; ttl: number };
    expect(body.urls).toHaveLength(10);
    expect(body.ttl).toBe(3600);
  });

  it("parses an empty or malformed Fetch body without throwing", () => {
    expect(readFetchBatch({})).toEqual({ pages: [], errors: [] });
    expect(readFetchBatch({ results: [null, { title: "no url" }], errors: [{ url: "x" }] })).toEqual({ pages: [], errors: [{ url: "x", error: "unknown", status: null }] });
  });
});
