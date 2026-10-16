import { describe, expect, it } from "vitest";

import { avoidRepeat } from "../messages.js";
import { signalsFromProfile } from "../opportunities/student.js";
import { RuleRanker } from "../rank/rule-ranker.js";
import { dashboardHtml } from "../stats/page.js";
import { emptyCounts } from "../stats/traffic.js";
import { Store } from "../store.js";
import { liveHitMatches, parseSearchText } from "./constraints.js";
import { recentSearches, resetSearches } from "./diagnostics.js";
import { avatureBoard } from "./employers.js";
import { findRankedListings } from "./find.js";
import { fetchOpenBoards } from "./careers.js";
import { probeApplyLink } from "./open-link.js";
import { avatureJobHeading, avatureKeyword, avaturePageUrl, fetchAvatureListings, parseAvatureListings } from "./avature.js";
import { isReadableTitle } from "./page.js";

const NOW = Date.UTC(2026, 9, 20);
const LONDON = "https://bloomberg.avature.net/careers/JobDetail/2027-Bloomberg-Customer-Support-Language-Speakers/45256";
const SYDNEY = "https://bloomberg.avature.net/careers/JobDetail/2027-Enterprise-Technology-Services-Internship-Sydney/21015";
const SENIOR = "https://bloomberg.avature.net/careers/JobDetail/Senior-Software-Engineer/45685";
const BOARD = "https://bloomberg.avature.net/careers/SearchJobs";

const HTML = `
<article class="article article--result">
  <h3><a class="link" href="${LONDON}">2027 Bloomberg Customer Support - Language Speakers</a></h3>
  <span class="list-item-location">London, United Kingdom</span>
</article>
<article class="article article--result">
  <a class="link" href="${SYDNEY}">2027 Enterprise Technology Services Internship - Sydney</a>
  <span class="list-item-location">Sydney, New South Wales, Australia</span>
</article>
<article class="article article--result">
  <a class="link" href="${SENIOR}">Senior Software Engineer</a>
  <span class="list-item-location">New York, New York, United States of America</span>
</article>
<a href="${BOARD}">Search</a>
`;

describe("Avature SearchJobs", () => {
  it("uses Bloomberg SearchJobs as the primary board", () => {
    expect(avatureBoard("Bloomberg")).toEqual({
      kind: "avature",
      searchUrl: "https://bloomberg.avature.net/careers/SearchJobs",
    });
    const url = avaturePageUrl(BOARD, { keyword: "internship", location: "UK", offset: 12, pageSize: 12 });
    expect(url).toContain("keyword=internship");
    expect(url).toContain("search=internship");
    expect(url).toContain("jobOffset=12");
    expect(url).toContain("listOffset=12");
    expect(url).toContain("location=UK");
    expect(avatureKeyword({ ...queryFrom("Bloomberg internships in the UK") })).toBe("internship");
  });

  it("keeps a London student programme and drops other countries and senior roles", async () => {
    resetSearches();
    const query = queryFrom("Look for Bloomberg Internships for EMEA students in the UK");
    expect(liveHitMatches({ title: "Summer Analyst", snippet: "London, United Kingdom", siteName: "Bloomberg" }, query)).toBe(true);
    expect(
      liveHitMatches(
        { title: "Customer Support Early Professional Program", snippet: "London, United Kingdom", siteName: "Bloomberg" },
        query,
      ),
    ).toBe(true);
    expect(liveHitMatches({ title: "Senior Software Engineer", snippet: "London, United Kingdom", siteName: "Bloomberg" }, query)).toBe(
      false,
    );

    const store = Store.open(":memory:");
    const visits: string[] = [];
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: null,
      sources: {
        async boards(company) {
          const hits = await fetchOpenBoards(company, fetchOf(HTML, visits), { query });
          return [
            ...hits,
            {
              title: "Markets Internship",
              siteName: "Bloomberg",
              url: "https://bloomberg.avature.net/careers/JobDetail/markets-2019/11",
              snippet: "Internship. London, United Kingdom",
              posted: "2019-03-01",
            },
          ];
        },
        async linkedin() {
          return [];
        },
      },
      query,
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(found.ranked.map((hit) => hit.listing.url)).toEqual([LONDON]);
    expect(found.ranked[0]?.listing.country).toBe("GB");
    expect(found.ranked[0]?.listing.type).toBe("internship");
    expect(visits.some((url) => url.startsWith(BOARD) && url.includes("search=internship"))).toBe(true);
    const report = recentSearches()[0];
    expect(report?.visits.some((visit) => visit.url.includes("/careers/SearchJobs") && visit.source === "avature")).toBe(true);
    expect(report?.drops.location).toBeGreaterThan(0);
    expect(JSON.stringify(report)).not.toMatch(/api[_-]?key|secret|password/i);
    const html = dashboardHtml({
      users: 0,
      messages: 0,
      dms: 0,
      groups: 0,
      community: 0,
      today: emptyCounts(),
      week: emptyCounts(),
      searches: recentSearches(),
    });
    expect(html).toContain("SearchJobs");
    expect(html).toContain("location");
    expect(html).not.toContain("api_key");
    store.close();
  });

  it("uses TinyFish Fetch when the board blocks plain HTTP, and an agent only after that fails", async () => {
    const blocked = fetchOf("captcha just a moment", [], 403);
    let agent = 0;
    const fetched = await fetchAvatureListings({
      searchUrl: BOARD,
      organisation: "Bloomberg",
      query: queryFrom("Bloomberg internships in the UK"),
      fetchImpl: blocked,
      reader: {
        async fetchPage() {
          return HTML;
        },
        async scrapeListings() {
          agent += 1;
          return "";
        },
      },
    });
    expect(fetched.map((hit) => hit.url)).toContain(LONDON);
    expect(agent).toBe(0);

    let fetchedPages = 0;
    const agentOnly = await fetchAvatureListings({
      searchUrl: BOARD,
      organisation: "Bloomberg",
      query: queryFrom("Bloomberg internships in the UK"),
      fetchImpl: blocked,
      reader: {
        async fetchPage() {
          fetchedPages += 1;
          throw new Error("blocked");
        },
        async scrapeListings() {
          return `[Summer Analyst](${LONDON})`;
        },
      },
    });
    expect(fetchedPages).toBeGreaterThan(0);
    expect(agentOnly.map((hit) => hit.url)).toContain(LONDON);
  });

  it("retries a 406 with a browser Accept and User-Agent", async () => {
    const seen: Array<{ accept: string; ua: string }> = [];
    let calls = 0;
    const hits = await fetchAvatureListings({
      searchUrl: BOARD,
      organisation: "Bloomberg",
      query: queryFrom("Bloomberg internships in London"),
      fetchImpl: async (_url, init) => {
        calls += 1;
        const headers = new Headers(init?.headers);
        seen.push({ accept: headers.get("accept") ?? "", ua: headers.get("user-agent") ?? "" });
        if (calls === 1) return new Response("not acceptable", { status: 406 });
        return new Response(HTML, { status: 200, headers: { "content-type": "text/html" } });
      },
    });
    expect(calls).toBe(2);
    expect(seen.every((item) => item.accept.startsWith("text/html,application/xhtml+xml"))).toBe(true);
    expect(seen.every((item) => item.ua.includes("Chrome/") && !item.ua.includes("kngfshr"))).toBe(true);
    expect(hits.map((hit) => hit.url)).toContain(LONDON);
  });

  it("never uses an all-digit job id as the title", async () => {
    const job = "https://bloomberg.avature.net/careers/JobDetail/Markets-Analyst/21620";
    expect(isReadableTitle("21620")).toBe(false);
    const card = `
      <article class="article article--result">
        <a class="link" href="${job}">21620</a>
        <h3 class="article__header__text__title">2027 Markets Analyst</h3>
        <span class="list-item-location">London, United Kingdom</span>
      </article>`;
    expect(parseAvatureListings(card, BOARD).map((item) => item.title)).toEqual(["2027 Markets Analyst"]);
    const markdown = `[21620](${job})\n2027 Markets Analyst\nLondon, United Kingdom`;
    expect(parseAvatureListings(markdown, BOARD).map((item) => item.title)).toEqual(["2027 Markets Analyst"]);

    const idOnly = `
      <article class="article article--result">
        <a class="link" href="${job}">21620</a>
        <span class="list-item-location">London, United Kingdom</span>
      </article>`;
    const page = "<html><h1>Bloomberg</h1><h1>Markets Analyst Programme</h1><p>Join the team in London this summer and apply.</p></html>";
    expect(avatureJobHeading(page)).toBe("Markets Analyst Programme");
    const urls: string[] = [];
    const hits = await fetchAvatureListings({
      searchUrl: BOARD,
      organisation: "Bloomberg",
      fetchImpl: async (url) => {
        const target = String(url);
        urls.push(target);
        if (target.includes("/JobDetail/")) return new Response(page, { status: 200, headers: { "content-type": "text/html" } });
        return new Response(idOnly, { status: 200, headers: { "content-type": "text/html" } });
      },
    });
    expect(hits.map((hit) => hit.title)).toEqual(["Markets Analyst Programme"]);
    expect(hits.some((hit) => /^\d+$/.test(hit.title))).toBe(false);
    expect(urls.some((url) => url.includes("/JobDetail/Markets-Analyst/21620"))).toBe(true);
  });

  it("accepts an Avature JobDetail link", async () => {
    const listings = parseAvatureListings(HTML, BOARD);
    expect(listings.map((item) => item.url)).toEqual([LONDON, SYDNEY, SENIOR]);
    const probe = await probeApplyLink(LONDON, async () => new Response("<html>Apply now</html>", { status: 200, headers: { "content-type": "text/html" } }));
    expect(probe.ok).toBe(true);
    expect(probe.url).toBe(LONDON);
  });

  it("does not repeat the same bot sentence", () => {
    const line = "I couldn't find open Bloomberg internships in the UK right now.";
    const again = avoidRepeat(line, line);
    expect(again).not.toBe(line);
    expect(again).toContain(line);
    expect(avoidRepeat(line, "A different list")).toBe("A different list");
  });
});

function queryFrom(text: string) {
  const parsed = parseSearchText(text);
  return {
    role: parsed.role,
    location: parsed.location,
    type: parsed.type,
    country: parsed.country,
    level: parsed.level,
    remoteOnly: parsed.remoteOnly,
    company: parsed.company,
    programme: parsed.programme,
    industry: parsed.industry,
  };
}

function fetchOf(body: string, visits: string[] = [], status = 200): typeof fetch {
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("avature.net")) {
      visits.push(url);
      return new Response(body, { status, headers: { "content-type": "text/html" } });
    }
    return new Response("no", { status: 404, headers: { "content-type": "application/json" } });
  };
}
