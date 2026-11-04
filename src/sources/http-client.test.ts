import { describe, expect, it } from "vitest";

import type { TinyFish } from "../tinyfish/client.js";
import type { TregClient } from "../tinyfish/treg.js";
import { HttpSourceClient, PAGE_USER_AGENT, SourceFetchError, TREG_PAGE_CAP_PER_HOUR } from "./http-client.js";
import { extractPostings, listingPatternFor } from "./page.js";
import { failureText } from "./refresh.js";

const PAGE = `<html><body>${"<p>jobs</p>".repeat(40)}</body></html>`;

function fakeTreg(calls: string[]): TregClient {
  return {
    enabled: () => true,
    extract: async (url: string) => {
      calls.push(url);
      return { url, title: "", text: "treg page" };
    },
  } as unknown as TregClient;
}

describe("HttpSourceClient.fetchPage", () => {
  it("reads boards over plain HTTP with an honest user agent and never pays when it works", async () => {
    const agents: string[] = [];
    const treg: string[] = [];
    const client = new HttpSourceClient({
      treg: fakeTreg(treg),
      fetchImpl: async (_url, init) => {
        agents.push(new Headers(init?.headers).get("User-Agent") ?? "");
        return new Response(PAGE, { status: 200 });
      },
    });
    expect(await client.fetchPage("https://www.jobberman.com/jobs")).toBe(PAGE);
    expect(agents).toEqual([PAGE_USER_AGENT]);
    expect(treg).toEqual([]);
  });

  it("falls back to treg at most a few times an hour, then fails with the real reasons", async () => {
    let now = 0;
    const treg: string[] = [];
    const client = new HttpSourceClient({
      treg: fakeTreg(treg),
      now: () => now,
      fetchImpl: async () => new Response("<title>Just a moment...</title>", { status: 403 }),
    });
    for (let i = 0; i < TREG_PAGE_CAP_PER_HOUR; i += 1) expect(await client.fetchPage(`https://gradcracker.com/${i}`)).toBe("treg page");
    const error = await client.fetchPage("https://gradcracker.com/x").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SourceFetchError);
    expect((error as Error).message).toBe("http: HTTP 403 (blocked)");
    expect(treg).toHaveLength(TREG_PAGE_CAP_PER_HOUR);
    now = 3_600_001;
    expect(await client.fetchPage("https://gradcracker.com/later")).toBe("treg page");
  });

  it("uses TinyFish only when it was handed one, and reports every step that failed", async () => {
    const tinyfish = { fetchPage: async () => { throw new Error("busy"); } } as unknown as TinyFish;
    const client = new HttpSourceClient({ tinyfish, fetchImpl: async () => { throw new TypeError("fetch failed"); } });
    const error = await client.fetchPage("https://www.myjobmag.com/").catch((caught: unknown) => caught);
    expect((error as Error).message).toBe("http: network error; tinyfish: busy");
    expect(failureText(error)).toBe("SourceFetchError: http: network error; tinyfish: busy");
  });
});

describe("board page parsing", () => {
  it("reads postings from a WordPress RSS feed with dates", () => {
    const rss = `<?xml version="1.0"?><rss><channel>
      <item><title>Graduate Trainee at Dangote Group</title><link>https://www.hotnigerianjobs.com/hotjobs/712345/graduate-trainee-at-dangote.html</link><pubDate>Thu, 22 Oct 2026 09:00:00 +0000</pubDate><description>Lagos graduate trainee programme</description></item>
      <item><title>About us</title><link>https://www.hotnigerianjobs.com/about</link></item>
    </channel></rss>`;
    const found = extractPostings({
      sourceId: "board:hotnigerianjobs",
      organisation: "Hot Nigerian Jobs",
      pageUrl: "https://www.hotnigerianjobs.com/feed/",
      text: rss,
      audienceHint: "nigeria-board",
      countryCode: "NG",
      now: Date.UTC(2026, 9, 25),
    });
    expect(found.map((posting) => posting.url)).toEqual(["https://www.hotnigerianjobs.com/hotjobs/712345/graduate-trainee-at-dangote.html"]);
    expect(found[0]?.title).toContain("Graduate Trainee");
  });

  it("knows the listing path for local boards", () => {
    expect(listingPatternFor("https://www.jobberman.com/jobs")?.test("/listings/analyst-abc")).toBe(true);
    expect(listingPatternFor("https://www.myjobmag.com/")?.test("/job/analyst-at-x")).toBe(true);
    expect(listingPatternFor("https://example.com/")).toBeNull();
  });
});

describe("HttpSourceClient with Exa", () => {
  it("caches discovery searches and caps them per hour", async () => {
    const { EXA_SEARCH_CAP_PER_HOUR, EXA_SEARCH_CACHE_MS } = await import("./http-client.js");
    let now = 0;
    const queries: string[] = [];
    const exa = {
      search: async (request: { query: string }) => (queries.push(request.query), [{ title: "t", siteName: "s", url: "https://s.example/1", snippet: "" }]),
      fetchPage: async () => "",
    };
    const client = new HttpSourceClient({ exa, now: () => now });
    await client.searchWeb("interns", "NG");
    await client.searchWeb("interns", "NG");
    expect(queries).toEqual(["interns"]);
    now += EXA_SEARCH_CACHE_MS + 1;
    await client.searchWeb("interns", "NG");
    expect(queries).toHaveLength(2);
    for (let index = 0; index < EXA_SEARCH_CAP_PER_HOUR; index += 1) await client.searchWeb(`q${index}`).catch(() => []);
    await expect(client.searchWeb("one more")).rejects.toThrow(/hourly cap/);
  });

  it("reads a board that answers 403 through Exa", async () => {
    const pages: string[] = [];
    const exa = { search: async () => [], fetchPage: async (url: string) => (pages.push(url), "<a href=\"https://board.example/job/1\">Job</a>") };
    const client = new HttpSourceClient({ exa, fetchImpl: async () => new Response("denied", { status: 403 }) });
    expect(await client.fetchPage("https://board.example/jobs")).toContain("board.example/job/1");
    expect(pages).toEqual(["https://board.example/jobs"]);
  });

  it("says how to turn discovery on when no reader is set", async () => {
    await expect(new HttpSourceClient({}).searchWeb("x")).rejects.toThrow(/EXA_API_KEY/);
  });
});
