import { describe, expect, it } from "vitest";

import { ExaClient, ExaError, summaryObject } from "./client.js";

type Call = { url: string; init: RequestInit; body: Record<string, unknown> };

function mockFetch(responses: Array<{ status?: number; body: unknown }>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const next = responses.shift() ?? { body: { results: [] } };
    calls.push({ url: String(input), init: init ?? {}, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("ExaClient", () => {
  it("posts /search with x-api-key, filters, and contents", async () => {
    const { fetchImpl, calls } = mockFetch([
      {
        body: {
          results: [
            { id: "u1", url: "https://jobs.example.com/1", title: "Intern", publishedDate: "2026-11-03T00:00:00.000Z", highlights: ["Apply by Dec 1"] },
          ],
        },
      },
    ]);
    const exa = new ExaClient({ apiKey: "exa-secret", fetchImpl });
    const results = await exa.search({
      query: "software engineering intern lagos",
      includeDomains: ["linkedin.com"],
      excludeDomains: ["reddit.com"],
      startPublishedDate: "2026-11-03T00:00:00.000Z",
      userLocation: "ng",
      numResults: 10,
      contents: { highlights: { maxCharacters: 800 } },
    });
    expect(calls[0]?.url).toBe("https://api.exa.ai/search");
    expect((calls[0]?.init.headers as Record<string, string>)["x-api-key"]).toBe("exa-secret");
    expect(calls[0]?.body).toMatchObject({
      query: "software engineering intern lagos",
      type: "auto",
      numResults: 10,
      includeDomains: ["linkedin.com"],
      startPublishedDate: "2026-11-03T00:00:00.000Z",
      userLocation: "NG",
      contents: { highlights: { maxCharacters: 800 } },
    });
    // includeDomains wins; Exa takes one or the other.
    expect(calls[0]?.body.excludeDomains).toBeUndefined();
    expect(results[0]).toMatchObject({ url: "https://jobs.example.com/1", title: "Intern", highlights: ["Apply by Dec 1"] });
  });

  it("posts /contents with maxAgeHours and reads statuses", async () => {
    const { fetchImpl, calls } = mockFetch([
      {
        body: {
          results: [{ id: "https://a.example/job", url: "https://a.example/job", title: "A", text: "Body", extras: { links: ["https://a.example/apply"] } }],
          statuses: [
            { id: "https://a.example/job", status: "success" },
            { id: "https://b.example/gone", status: "error", error: { tag: "CRAWL_NOT_FOUND", httpStatusCode: 404 } },
          ],
        },
      },
    ]);
    const exa = new ExaClient({ apiKey: "k", fetchImpl });
    const out = await exa.contents(["https://a.example/job", "https://b.example/gone", "not-a-url"], {
      text: { maxCharacters: 1000 },
      extras: { links: 10 },
      maxAgeHours: 1,
      livecrawlTimeout: 12_000,
    });
    expect(calls[0]?.url).toBe("https://api.exa.ai/contents");
    expect(calls[0]?.body).toMatchObject({ urls: ["https://a.example/job", "https://b.example/gone"], maxAgeHours: 1, livecrawlTimeout: 12_000 });
    expect(calls[0]?.body.livecrawl).toBeUndefined();
    expect(out.results[0]?.links).toEqual(["https://a.example/apply"]);
    expect(out.statuses[1]).toEqual({ id: "https://b.example/gone", status: "error", tag: "CRAWL_NOT_FOUND", httpStatusCode: 404 });
  });

  it("throws a typed error, never leaks the key, and pauses after 402", async () => {
    const { fetchImpl, calls } = mockFetch([{ status: 402, body: { requestId: "r", error: "Out of credits for exa-secret", tag: "NO_MORE_CREDITS" } }]);
    let now = 1_000_000;
    const exa = new ExaClient({ apiKey: "exa-secret", fetchImpl, now: () => now });
    const error = await exa.search({ query: "x" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ExaError);
    expect((error as ExaError).status).toBe(402);
    expect((error as ExaError).tag).toBe("NO_MORE_CREDITS");
    expect((error as ExaError).message).not.toContain("exa-secret");
    await expect(exa.search({ query: "x" })).rejects.toMatchObject({ tag: "COOLING_DOWN" });
    expect(calls).toHaveLength(1);
    now += 11 * 60_000;
    await exa.search({ query: "x" });
    expect(calls).toHaveLength(2);
  });

  it("refuses without a key", async () => {
    const { fetchImpl, calls } = mockFetch([]);
    await expect(new ExaClient({ apiKey: "", fetchImpl }).search({ query: "x" })).rejects.toMatchObject({ tag: "MISSING_API_KEY" });
    expect(calls).toHaveLength(0);
  });

  it("waits instead of going past 8 searches a second", async () => {
    const { fetchImpl } = mockFetch([]);
    let now = 0;
    const waits: number[] = [];
    const exa = new ExaClient({
      apiKey: "k",
      fetchImpl,
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
    });
    for (let index = 0; index < 9; index += 1) await exa.search({ query: `q${index}` });
    expect(waits.length).toBe(1);
  });

  it("reads /answer citations", async () => {
    const { fetchImpl, calls } = mockFetch([{ body: { answer: "Yes", citations: [{ url: "https://x.example", title: "X" }] } }]);
    const out = await new ExaClient({ apiKey: "k", fetchImpl }).answer("Is it open?");
    expect(calls[0]?.url).toBe("https://api.exa.ai/answer");
    expect(out).toEqual({ answer: "Yes", citations: [{ url: "https://x.example", title: "X" }] });
  });

  it("parses schema summaries", () => {
    expect(summaryObject('{"title":"Intern"}')).toEqual({ title: "Intern" });
    expect(summaryObject('Here: {"title":"Intern"}')).toEqual({ title: "Intern" });
    expect(summaryObject("plain words")).toBeNull();
  });
});
