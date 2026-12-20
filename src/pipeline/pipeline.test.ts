import { describe, expect, it } from "vitest";

import { recentSearches, resetSearches } from "../jobs/diagnostics.js";
import { classifyJobUrl } from "./classify.js";
import { hardFilter } from "./filter.js";
import { createSearchMeter, SEARCH_LIMIT_PER_MINUTE } from "./meter.js";
import { findConflict, normalizeSpec, withDefaultCountry } from "./normalize.js";
import { buildQueries } from "./query.js";
import { rankPostings } from "./rank.js";
import { runJobPipeline } from "./run.js";
import { emptySpec, type SearchSpec } from "./spec.js";
import { followShortLink, linksFromXHit, recentPostUrls } from "./x.js";
import { X_DOMAINS } from "./sources.js";

const NOW = Date.parse("2026-06-01T00:00:00Z");

function spec(partial: Partial<SearchSpec>, text: string) {
  return normalizeSpec({ ...emptySpec(), ...partial }, text);
}

describe("search extraction", () => {
  it("expands abbreviations, UK places, metros, and undergraduate asks", () => {
    const swe = spec({ titles: ["SWE intern"], locations: ["UK"] }, "SWE internships in the UK");
    expect(swe.titles).toEqual(["Software Engineer"]);
    expect(swe.stage).toBe("internship");
    expect(swe.locations).toEqual(["United Kingdom"]);
    expect(spec({ titles: ["SDE"] }, "SDE").titles).toEqual(["Software Development Engineer"]);
    expect(spec({ titles: ["DS"] }, "DS").titles).toEqual(["Data Scientist"]);
    expect(spec({ titles: ["ML"] }, "ML").titles).toEqual(["Machine Learning Engineer"]);
    expect(spec({ titles: ["PM"] }, "PM").titles).toEqual(["Product Manager"]);
    expect(spec({ titles: ["BA"] }, "BA").titles).toEqual(["Business Analyst"]);
    expect(spec({ titles: ["QA"] }, "QA").titles).toEqual(["QA Engineer"]);
    expect(spec({ titles: ["analyst"], locations: ["Bay Area"] }, "undergrad analyst").stage).toBe("internship");
    expect(spec({ locations: ["NYC"] }, "NYC").locations).toEqual(["New York"]);
    expect(spec({ locations: ["Bay Area"] }, "Bay Area").locations).toEqual(["San Francisco Bay Area"]);
    const filled = withDefaultCountry(spec({ titles: ["nurse"] }, "nurse"), "Nigeria");
    expect(filled.locations).toEqual(["Nigeria"]);
  });

  it("asks once when locations or stages do not overlap", () => {
    const places = spec({ titles: ["Software Engineer"], locations: ["EMEA", "Silicon Valley"] }, "EMEA or Silicon Valley");
    const location = findConflict("EMEA or Silicon Valley", places);
    expect(location).toEqual({ kind: "location", question: "EMEA or Silicon Valley?", options: ["EMEA", "Silicon Valley"] });
    const stages = spec({ titles: ["analyst"], locations: ["London"] }, "internship or full-time in London");
    expect(findConflict("internship or full-time in London", stages)?.kind).toBe("stage");
    expect(findConflict("internship in London", stages)).toBeNull();
  });
});

describe("query builder", () => {
  it("searches X through web search include_domains and never uses site:", () => {
    const queries = buildQueries(spec({ titles: ["Software Engineer"], locations: ["London"] }, "Software Engineer in London"));
    const x = queries.filter((query) => query.source === "x");
    expect(x).toHaveLength(1);
    expect(x[0]?.request.includeDomains).toEqual([...X_DOMAINS]);
    expect(x[0]?.request.query).toBe("Software Engineer London hiring apply");
    for (const query of queries) {
      expect(query.request.query).not.toMatch(/site:/);
      expect(query.request.includeDomains?.length).toBeGreaterThan(0);
    }
  });

  it("counts X queries on the same 28-a-minute meter as the other sources", () => {
    expect(SEARCH_LIMIT_PER_MINUTE).toBe(28);
    const meter = createSearchMeter(2);
    expect(meter.take("ats")).toBe(true);
    expect(meter.take("x")).toBe(true);
    expect(meter.take("x")).toBe(false);
    expect(meter.used).toBe(2);
    expect(meter.count("x")).toBe(1);
  });
});

describe("X links", () => {
  it("follows t.co and drops the tweet itself", async () => {
    const fetchImpl = (async (url: string | URL) => {
      if (String(url).includes("t.co")) {
        return new Response(null, { status: 302, headers: { location: "https://boards.greenhouse.io/acme/jobs/9" } });
      }
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const links = await linksFromXHit(
      {
        title: "Software Engineer intern",
        url: "https://x.com/acme/status/1",
        snippet: "London intern hiring https://t.co/abc",
      },
      fetchImpl,
    );
    expect(links).toEqual(["https://boards.greenhouse.io/acme/jobs/9"]);
    expect(classifyJobUrl(links[0] ?? "")).toBe("posting");
    expect(await followShortLink("https://t.co/abc", fetchImpl)).toBe("https://boards.greenhouse.io/acme/jobs/9");
  });

  it("calls the X API only when a token is set and does not return that token", async () => {
    let header = "";
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      header = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify({ data: [{ entities: { urls: [{ expanded_url: "https://jobs.lever.co/acme/abc" }] } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    expect(await recentPostUrls("", "nurse Lagos hiring apply", fetchImpl)).toEqual([]);
    expect(header).toBe("");
    const urls = await recentPostUrls("super-secret-token", "nurse Lagos hiring apply", fetchImpl);
    expect(urls).toEqual(["https://jobs.lever.co/acme/abc"]);
    expect(header).toBe("Bearer super-secret-token");
    expect(JSON.stringify(urls)).not.toContain("super-secret-token");
  });
});

describe("hard filter and rank", () => {
  it("keeps a named company while one other constraint is loosened", () => {
    const wanted = spec(
      { titles: ["Software Engineer"], company: "Bloomberg", locations: ["London"], seniority: "senior" },
      "senior software engineer at Bloomberg in London",
    );
    const open = {
      title: "Software Engineer",
      company: "Bloomberg",
      location: "London",
      workMode: "" as const,
      employmentType: "",
      salary: "",
      postedAt: NOW,
      applyUrl: "https://boards.greenhouse.io/bloomberg/jobs/9",
      evidence: "Software Engineer London",
      closed: false,
    };
    const other = { ...open, company: "Kuda", applyUrl: "https://boards.greenhouse.io/kuda/jobs/3" };
    const strict = hardFilter([open, other], wanted, "none", NOW);
    expect(strict.kept).toHaveLength(0);
    expect(strict.drops.company).toBe(1);
    const loosened = hardFilter([open, other], wanted, "seniority", NOW);
    expect(loosened.kept.map((item) => item.company)).toEqual(["Bloomberg"]);
  });

  it("prefers the employer link and says why it matched", () => {
    const wanted = spec({ titles: ["Software Engineer"], locations: ["London"], must_have_keywords: ["intern"] }, "intern");
    const ranked = rankPostings(
      [
        {
          title: "Software Engineer",
          company: "Acme",
          location: "London",
          workMode: "",
          employmentType: "internship",
          salary: "",
          postedAt: NOW,
          applyUrl: "https://www.linkedin.com/jobs/view/1",
          evidence: "intern",
          closed: false,
        },
        {
          title: "Software Engineer",
          company: "Acme",
          location: "London",
          workMode: "",
          employmentType: "internship",
          salary: "",
          postedAt: NOW,
          applyUrl: "https://boards.greenhouse.io/acme/jobs/9",
          evidence: "intern",
          closed: false,
        },
      ],
      wanted,
      NOW,
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.posting.applyUrl).toContain("greenhouse.io");
    expect(ranked[0]?.why).toMatch(/Why this matched/);
  });
});

describe("pipeline", () => {
  it("keeps an open posting behind a t.co link and counts the X search", async () => {
    resetSearches();
    const calls: { query: string; includeDomains?: string[] }[] = [];
    const result = await runJobPipeline(spec({ titles: ["Software Engineer"], locations: ["London"], stage: "internship" }, "SWE intern London"), {
      now: NOW,
      searchLimit: 1,
      fetchImpl: (async (url: string | URL) => {
        if (String(url).includes("t.co")) {
          return new Response(null, { status: 302, headers: { location: "https://boards.greenhouse.io/acme/jobs/9" } });
        }
        return new Response("", { status: 200 });
      }) as typeof fetch,
      async search(request) {
        calls.push(request);
        return [
          {
            title: "Software Engineer intern",
            siteName: "Acme",
            url: "https://x.com/acme/status/9",
            snippet: "Software Engineer intern in London https://t.co/abc",
          },
        ];
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.includeDomains).toEqual(["x.com", "twitter.com"]);
    expect(result.xSearches).toBe(1);
    expect(result.searches).toBe(1);
    expect(result.listings.map((item) => item.posting.applyUrl)).toEqual(["https://boards.greenhouse.io/acme/jobs/9"]);
    const report = recentSearches()[0];
    expect(report?.stages.map((stage) => stage.stage)).toEqual(["search", "classify", "filter", "rank"]);
    expect(JSON.stringify(report)).not.toMatch(/api[_-]?key|bearer/i);
  });
});
