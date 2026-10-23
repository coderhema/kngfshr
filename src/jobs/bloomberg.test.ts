import { describe, expect, it } from "vitest";

import { signalsFromProfile } from "../opportunities/student.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { RuleRanker } from "../rank/rule-ranker.js";
import { posting } from "../sources/posting.js";
import { DEFAULT_SOURCE_SPECS } from "../sources/registry.js";
import { Store } from "../store.js";
import type { SearchHit } from "../types.js";
import type { TinyFish } from "../tinyfish/client.js";
import { companyMatches, parseSearchText } from "./constraints.js";
import { findRankedListings, type PublicJobSources } from "./find.js";
import { publicSourcesForRuntime } from "./public.js";

const QUERY = "Look for Bloomberg Internships for EMEA students in the UK";
const NOW = Date.UTC(2026, 9, 20);

const JUNK: SearchHit[] = [
  {
    title: "15000+ International Internship jobs",
    siteName: "LinkedIn",
    url: "https://www.linkedin.com/jobs/international-internship-jobs",
    snippet: "Remote. Internship.",
  },
  {
    title: "Early Careers",
    siteName: "Avery Dennison",
    url: "https://www.averydennison.com/en/home/careers/early-careers",
    snippet: "Remote early careers landing page.",
  },
  {
    title: "Early Careers",
    siteName: "Cisco",
    url: "https://careers.cisco.com/global/en/early-careers",
    snippet: "Remote university programmes.",
  },
  {
    title: "Software Engineering Intern",
    siteName: "Monzo",
    url: "https://boards.greenhouse.io/monzo/jobs/4412001",
    snippet: "Internship in London, United Kingdom.",
    posted: "2026-08-01",
  },
  {
    title: "AfDB internship roundup",
    siteName: "Opportunities for Youth",
    url: "https://opportunitiesforyouth.org/2025/08/afdb-internship/",
    snippet: "London United Kingdom internship.",
    posted: "2026-08-02",
  },
  {
    title: "Forward Deployed Engineer",
    siteName: "Palantir",
    url: "https://jobs.lever.co/palantir/2019-london",
    snippet: "London, United Kingdom.",
    posted: "2019-04-01",
  },
  {
    title: "Software Engineer Intern",
    siteName: "Palantir",
    url: "https://jobs.lever.co/palantir/2021-london",
    snippet: "London, United Kingdom.",
    posted: "2021-06-01",
  },
  {
    title: "Deployment Strategist Intern",
    siteName: "Palantir",
    url: "https://jobs.lever.co/palantir/2025-london",
    snippet: "London, United Kingdom.",
    posted: "2025-11-01",
  },
];

const LONDON: SearchHit = {
  title: "Summer Analyst Internship",
  siteName: "Bloomberg L.P.",
  url: "https://bloomberg.avature.net/careers/JobDetail/summer-analyst/482910",
  snippet: "Internship. London, United Kingdom.",
  posted: "2026-09-15",
};

const NEW_YORK: SearchHit = {
  title: "Engineering Internship",
  siteName: "Bloomberg LP",
  url: "https://bloomberg.avature.net/careers/JobDetail/engineering/482911",
  snippet: "Internship. New York, United States.",
  posted: "2026-08-01",
};

const STALE: SearchHit = {
  title: "Markets Internship 2019",
  siteName: "Bloomberg L.P.",
  url: "https://jobs.lever.co/bloomberg/markets-2019",
  snippet: "Internship. London, United Kingdom.",
  posted: "2019-03-01",
};

const UPDATED: SearchHit = {
  title: "Markets Internship",
  siteName: "Bloomberg L.P.",
  url: "https://jobs.lever.co/bloomberg/markets-open",
  snippet: "Internship. London, United Kingdom.",
  posted: "2019-03-01",
  atsOpen: true,
  atsUpdated: "2026-02-01",
};

describe("Bloomberg UK internships", () => {
  it("reads the company and the UK, and treats EMEA students as the audience", () => {
    expect(parseSearchText(QUERY)).toMatchObject({
      company: "Bloomberg",
      location: "UK",
      country: "GB",
      type: "internship",
      role: "",
      remoteOnly: false,
    });
    expect(companyMatches("Bloomberg LP", "Summer Analyst", "Bloomberg")).toBe(true);
    expect(companyMatches("Bloomberg L.P.", "Summer Analyst", "Bloomberg")).toBe(true);
    expect(companyMatches("Monzo", "Software Engineering Intern", "Bloomberg")).toBe(false);
    expect(
      companyMatches("Careers", "Summer Analyst", "Bloomberg", "https://bloomberg.avature.net/careers/JobDetail/summer-analyst/1"),
    ).toBe(true);
  });

  it("keeps only open Bloomberg UK roles from the junk the live search returned", async () => {
    const store = Store.open(":memory:");
    const searches: string[] = [];
    const seen: OpportunityProbe[] = [];
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: fakeTinyfish([LONDON, NEW_YORK, STALE, UPDATED, ...JUNK], searches),
      sources: sources(seen, [
        {
          title: "Summer Analyst Internship",
          siteName: "Bloomberg L.P.",
          url: "https://www.linkedin.com/jobs/view/382910",
          snippet: "London, United Kingdom. Internship.",
          posted: "2026-09-15",
        },
      ]),
      query: queryFrom(QUERY),
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(seen.map((item) => item.kind)).toEqual(["boards", "linkedin"]);
    expect(seen[0]).toMatchObject({ company: "Bloomberg" });
    expect(seen[1]).toMatchObject({ location: "UK", company: "Bloomberg" });
    expect(searches[0]).toMatch(/include:bloomberg\.avature\.net/);
    expect(searches[0]).not.toContain("site:");
    expect(searches[0]?.toLowerCase()).not.toMatch(/nigeria|emea/);
    expect(found.ranked.map((hit) => hit.listing.url)).toEqual([
      "https://bloomberg.avature.net/careers/JobDetail/summer-analyst/482910",
      "https://jobs.lever.co/bloomberg/markets-open",
    ]);
    expect(found.ranked.every((hit) => hit.listing.organisation.toLowerCase().includes("bloomberg"))).toBe(true);
    expect(found.ranked.every((hit) => hit.listing.country === "GB")).toBe(true);
    expect(found.ranked.every((hit) => hit.listing.remote !== "remote")).toBe(true);
    // The ATS still lists the Lever role, but it keeps its real 2019 posted date; an "updated" date is never shown as posted.
    expect(found.ranked.map((hit) => hit.listing.postedAt)).toEqual([expect.any(Number), Date.UTC(2019, 2, 1)]);
    expect(found.ranked[0]?.listing.postedAt ?? 0).toBeGreaterThanOrEqual(Date.UTC(2026, 0, 1));
    const body = found.ranked.map((hit) => `${hit.listing.title} ${hit.listing.url}`).join("\n");
    expect(body).not.toMatch(/linkedin\.com\/jobs\/(?!view)|averydennison|cisco|monzo|opportunitiesforyouth|palantir|15000/i);
    store.close();
  });

  it("says when no Bloomberg UK internship is open", async () => {
    const store = Store.open(":memory:");
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: fakeTinyfish(JUNK),
      sources: sources([], []),
      query: queryFrom(QUERY),
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(found.ranked).toEqual([]);
    expect(found.miss?.startsWith("I couldn't find open Bloomberg internships in the UK right now")).toBe(true);
    expect(found.miss).toMatch(/other UK finance and tech firms/);
    expect(found.miss).toMatch(/other countries/);
    expect(found.miss).toMatch(/watch for new ones/);
    store.close();
  });
});

describe("worldwide search", () => {
  it("does not assume Nigeria or EMEA, and a named place stays required", async () => {
    expect(publicSourcesForRuntime()).toBeNull();
    expect(signalsFromProfile(null)).toMatchObject({ basedCountry: "", nationality: "" });
    expect(parseSearchText("software internships")).toMatchObject({
      role: "software",
      location: "",
      country: null,
      remoteOnly: false,
    });
    expect(parseSearchText("software internships in New York")).toMatchObject({
      location: "New York",
      country: "US",
    });

    const general = DEFAULT_SOURCE_SPECS.find((item) => item.id === "tinyfish:discovery");
    expect(general?.country).toBe("");
    expect(general?.query.toLowerCase()).not.toMatch(/nigeria|emea/);
    const queries = DEFAULT_SOURCE_SPECS.filter((item) => item.adapter === "discovery").map((item) => item.query);
    expect(queries.some((query) => /united states/i.test(query))).toBe(true);
    expect(queries.some((query) => /singapore/i.test(query))).toBe(true);
    expect(queries.some((query) => /mexico city/i.test(query))).toBe(true);

    const store = Store.open(":memory:");
    store.upsertCatalog([
      intern({
        sourceId: "greenhouse:stripe",
        externalId: "us",
        title: "Software Engineering Intern",
        organisation: "Stripe",
        url: "https://boards.greenhouse.io/stripe/jobs/us-intern",
        locationText: "New York, United States",
      }),
      intern({
        sourceId: "greenhouse:bloomberg",
        externalId: "uk",
        title: "Software Engineering Intern",
        organisation: "Bloomberg",
        url: "https://boards.greenhouse.io/bloomberg/jobs/uk-intern",
        locationText: "London, United Kingdom",
      }),
    ]);
    const open = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: null,
      sources: null,
      query: queryFrom("software internships"),
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(open.ranked.map((hit) => hit.listing.country).sort()).toEqual(["GB", "US"]);

    const unitedStates = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: null,
      sources: null,
      query: queryFrom("software internships in New York"),
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(unitedStates.ranked.map((hit) => hit.listing.country)).toEqual(["US"]);

    const uk = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: null,
      sources: null,
      query: queryFrom("software internships in the UK"),
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(uk.ranked.map((hit) => hit.listing.country)).toEqual(["GB"]);
    store.close();
  });
});

function intern(input: Parameters<typeof posting>[0]) {
  return toCatalogListing(
    posting({
      description: "Internship. Bachelor degree.",
      postedAt: Date.UTC(2026, 5, 1),
      ...input,
    }),
    NOW,
  );
}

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
  };
}

interface OpportunityProbe {
  kind: "boards" | "linkedin";
  company?: string;
  location?: string;
}

function sources(seen: OpportunityProbe[], linkedinHits: SearchHit[]): PublicJobSources {
  return {
    async boards(company) {
      seen.push({ kind: "boards", company });
      return [];
    },
    async linkedin(query) {
      seen.push({ kind: "linkedin", company: query.company, location: query.location });
      return linkedinHits;
    },
  };
}

function fakeTinyfish(hits: SearchHit[], searches: string[] = []): TinyFish {
  return {
    async search(request) {
      searches.push([request.query, ...(request.includeDomains ?? []).map((host) => `include:${host}`)].join(" "));
      return hits;
    },
    async fetchPage() {
      return "";
    },
    async scrapeListings() {
      return "";
    },
    async inspectJob(url) {
      return emptyPage(url);
    },
    async inspectApplication(url) {
      return { ...emptyPage(url), blocker: "none", blockerNote: "", fields: [] };
    },
    async startApplication() {
      return { runId: "run" };
    },
    async getRun() {
      return { runId: "run", status: "COMPLETED" };
    },
    async cancelRun() {},
  };
}

function emptyPage(url: string) {
  return {
    title: "",
    company: "",
    location: "",
    remote: "",
    deadline: "",
    requirements: "",
    eligibility: "",
    salary: "",
    applyUrl: url,
    pageUrl: url,
  };
}
