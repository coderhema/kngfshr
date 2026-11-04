import { describe, expect, it } from "vitest";

import { TinyFishError, explainTinyFish, type TinyFish } from "../tinyfish/client.js";
import type { TregClient } from "../tinyfish/treg.js";
import { ExaClient } from "./client.js";
import { ExaWeb } from "./web.js";

type Call = { url: string; body: Record<string, unknown> };

function exaWith(handler: (url: string, body: Record<string, unknown>) => { status?: number; body: unknown }): { exa: ExaClient; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url: String(input), body });
    const reply = handler(String(input), body);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  }) as typeof fetch;
  return { exa: new ExaClient({ apiKey: "k", fetchImpl }), calls };
}

const NOW = Date.parse("2026-11-04T12:00:00.000Z");

function fakeTreg(): TregClient {
  return {
    enabled: () => true,
    search: async () => [{ title: "From treg", siteName: "treg.example", url: "https://treg.example/job", snippet: "" }],
    extract: async (url: string) => ({ url, title: "Treg page", text: "Treg text" }),
  } as unknown as TregClient;
}

describe("ExaWeb", () => {
  it("searches with a publish-date window, includeDomains, and location", async () => {
    const { exa, calls } = exaWith(() => ({
      body: { results: [{ id: "1", url: "https://www.linkedin.com/jobs/view/1", title: "Data Intern", publishedDate: "2026-11-04T08:00:00.000Z", highlights: ["Lagos", "Apply now"] }] },
    }));
    const web = new ExaWeb({ exa, now: () => NOW });
    const hits = await web.search({ query: "data intern lagos", purpose: "Find openings", countryCode: "NG", includeDomains: ["linkedin.com"], postedWithinHours: 24 });
    expect(calls[0]?.body).toMatchObject({
      query: "data intern lagos",
      includeDomains: ["linkedin.com"],
      startPublishedDate: "2026-11-03T12:00:00.000Z",
      userLocation: "NG",
      contents: { highlights: { maxCharacters: 800 } },
    });
    expect(hits).toEqual([
      { title: "Data Intern", siteName: "linkedin.com", url: "https://www.linkedin.com/jobs/view/1", snippet: "Lagos … Apply now", posted: "2026-11-04" },
    ]);
  });

  it("excludes re-posting aggregators when no host is named, and retries an empty dated search undated", async () => {
    let call = 0;
    const { exa, calls } = exaWith(() => {
      call += 1;
      return { body: { results: call === 1 ? [] : [{ id: "2", url: "https://boards.greenhouse.io/acme/jobs/2", title: "Intern" }] } };
    });
    const hits = await new ExaWeb({ exa, now: () => NOW }).search({ query: "intern", purpose: "p", postedWithinHours: 24 });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body.excludeDomains).toContain("facebook.com");
    expect(calls[0]?.body.startPublishedDate).toBeDefined();
    expect(calls[1]?.body.startPublishedDate).toBeUndefined();
    expect(hits[0]?.url).toBe("https://boards.greenhouse.io/acme/jobs/2");
  });

  it("falls back to treg when Exa fails", async () => {
    const { exa } = exaWith(() => ({ status: 503, body: { error: "overloaded", tag: "SERVICE_OVERLOADED" } }));
    const hits = await new ExaWeb({ exa, treg: fakeTreg() }).search({ query: "intern", purpose: "p" });
    expect(hits[0]?.title).toBe("From treg");
  });

  it("maps Exa credit errors to the codes the bot explains", async () => {
    const { exa } = exaWith(() => ({ status: 402, body: { error: "no credits", tag: "NO_MORE_CREDITS" } }));
    const error = await new ExaWeb({ exa }).search({ query: "intern", purpose: "p" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TinyFishError);
    expect((error as TinyFishError).code).toBe("INSUFFICIENT_CREDITS");
    expect(explainTinyFish(error)).toMatch(/out of credits/);
  });

  it("reads a posting fresh through /contents and reports per-URL failures", async () => {
    const { exa, calls } = exaWith(() => ({
      body: {
        results: [{ id: "https://a.example/job", url: "https://a.example/job", title: "Role", text: "Posting text", publishedDate: "2026-11-01T00:00:00Z", extras: { links: ["https://a.example/apply"] } }],
        statuses: [
          { id: "https://a.example/job", status: "success" },
          { id: "https://b.example/gone", status: "error", error: { tag: "CRAWL_NOT_FOUND", httpStatusCode: 404 } },
        ],
      },
    }));
    const web = new ExaWeb({ exa });
    const page = await web.readPosting("https://a.example/job");
    expect(calls[0]?.url).toBe("https://api.exa.ai/contents");
    expect(calls[0]?.body).toMatchObject({ maxAgeHours: 1, livecrawlTimeout: 15_000, extras: { links: 100 } });
    expect(page).toMatchObject({ title: "Role", text: "Posting text", publishedDate: "2026-11-01", links: ["https://a.example/apply"] });
    const checked = await web.checkLinks(["https://a.example/job", "https://b.example/gone"]);
    expect(checked.pages.map((item) => item.url)).toEqual(["https://a.example/job"]);
    expect(checked.errors).toEqual([{ url: "https://b.example/gone", error: "page_not_found", status: 404 }]);
  });

  it("returns page HTML with links as anchors for board scrapers", async () => {
    const { exa, calls } = exaWith(() => ({
      body: { results: [{ id: "u", url: "https://jobs.example/board", title: "Board", text: "<h1>Jobs</h1>", extras: { links: ["https://jobs.example/board/1"] } }] },
    }));
    const html = await new ExaWeb({ exa }).fetchPage("https://jobs.example/board");
    expect(calls[0]?.body).toMatchObject({ text: { includeHtmlTags: true } });
    expect(html).toContain("<h1>Jobs</h1>");
    expect(html).toContain('<a href="https://jobs.example/board/1">');
  });

  it("extracts a job with a JSON-schema summary and keeps page_status codes", async () => {
    const summary = JSON.stringify({ page_status: "ok", title: "Analyst Intern", company: "Acme", location: "Lagos", remote: "onsite", deadline: "2026-12-01", posted: "", requirements: "Excel", eligibility: "Students", salary: "NGN 200,000", apply_url: "https://acme.example/apply" });
    const { exa, calls } = exaWith(() => ({
      body: { results: [{ id: "u", url: "https://acme.example/job", title: "Analyst Intern", text: "…", summary, publishedDate: "2026-11-02T00:00:00Z" }] },
    }));
    const job = await new ExaWeb({ exa }).inspectJob("https://acme.example/job");
    const sent = calls[0]?.body as { summary: { schema: { properties: Record<string, unknown> } }; maxAgeHours: number };
    expect(sent.summary.schema.properties.page_status).toBeDefined();
    expect(sent.maxAgeHours).toBe(1);
    expect(job).toMatchObject({ title: "Analyst Intern", company: "Acme", deadline: "2026-12-01", salary: "NGN 200,000", applyUrl: "https://acme.example/apply", posted: "2026-11-02" });

    const closed = exaWith(() => ({ body: { results: [{ id: "u", url: "https://acme.example/job", summary: JSON.stringify({ page_status: "closed", title: "x" }) }] } }));
    await expect(new ExaWeb({ exa: closed.exa }).inspectJob("https://acme.example/job")).rejects.toMatchObject({ code: "POSTING_CLOSED" });

    const missing = exaWith(() => ({ body: { results: [], statuses: [{ id: "https://gone.example", status: "error", error: { tag: "CRAWL_NOT_FOUND", httpStatusCode: 404 } }] } }));
    await expect(new ExaWeb({ exa: missing.exa }).inspectJob("https://gone.example")).rejects.toMatchObject({ code: "PAGE_NOT_FOUND" });
  });

  it("reads application form fields from the page", async () => {
    const summary = JSON.stringify({ page_status: "ok", title: "Intern", company: "Acme", location: "", remote: "", deadline: "", posted: "", requirements: "", eligibility: "", salary: "", apply_url: "", blocker: "none", blocker_note: "", fields: [{ key: "email", label: "Email", required: true }] });
    const { exa } = exaWith(() => ({ body: { results: [{ id: "u", url: "https://acme.example/apply", summary }] } }));
    const form = await new ExaWeb({ exa }).inspectApplication("https://acme.example/apply");
    expect(form.blocker).toBe("none");
    expect(form.fields.map((field) => field.key)).toEqual(["email"]);
  });

  it("scrapes listings into the markdown the bot already parses", async () => {
    const summary = JSON.stringify({ listings: [{ title: "Intern A", url: "https://x.example/a", posted: "2026-11-01", commitment: "internship", workplace: "remote", summary: "" }] });
    const { exa } = exaWith(() => ({ body: { results: [{ id: "u", url: "https://x.example/jobs", summary }] } }));
    expect(await new ExaWeb({ exa }).scrapeListings("https://x.example/jobs")).toContain("[Intern A](https://x.example/a)");
  });

  it("keeps agent runs off unless a TinyFish agent is passed in", async () => {
    const { exa, calls } = exaWith(() => ({ body: {} }));
    const web = new ExaWeb({ exa });
    const error = await web.startApplication({ url: "https://x.example", goal: "g", proxyCountry: null }).catch((caught: unknown) => caught);
    expect((error as TinyFishError).code).toBe("AGENT_DISABLED");
    expect(explainTinyFish(error)).not.toMatch(/TinyFish/);
    await expect(web.cancelRun("r")).resolves.toBeUndefined();
    expect(await web.confirmationImage("r")).toBeNull();
    expect(calls).toHaveLength(0);

    const started: string[] = [];
    const agent = { startApplication: async (input: { url: string }) => (started.push(input.url), { runId: "run-1" }) } as unknown as TinyFish;
    expect(await new ExaWeb({ exa, agent }).startApplication({ url: "https://x.example", goal: "g", proxyCountry: null })).toEqual({ runId: "run-1" });
    expect(started).toEqual(["https://x.example"]);
  });
});
