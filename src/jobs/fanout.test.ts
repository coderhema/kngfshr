import { describe, expect, it } from "vitest";

import { configForTests } from "../config.js";
import { COUNTRY_WIDENED, STILL_CHECKING_SOURCES } from "../messages.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { signalsFromProfile } from "../opportunities/student.js";
import type { OpportunityQuery } from "../opportunities/types.js";
import { RateLimiter } from "../rate-limit.js";
import { RuleRanker } from "../rank/rule-ranker.js";
import { posting } from "../sources/posting.js";
import { Store } from "../store.js";
import type { Profile, SearchHit } from "../types.js";
import type { TinyFish } from "../tinyfish/client.js";
import { liveSearchRequests } from "./careers.js";
import { mergeSearchQuery } from "./constraints.js";
import { SEARCH_CONCURRENCY, dedupeRanked, findRankedListings, type PublicJobSources } from "./find.js";
import { advanceSearch, commandFromDraft, emptyDraft } from "./search-draft.js";
import { runStudentSearch } from "./student-search.js";

const NOW = Date.UTC(2026, 9, 20);
const USER = "student@s.whatsapp.net";

const QUERY: OpportunityQuery = {
  role: "software engineer",
  location: "",
  type: null,
  country: null,
  level: null,
  remoteOnly: false,
  company: "",
  programme: null,
};

function liveSearch(search: TinyFish["search"]): TinyFish {
  return {
    search,
    fetchPage: async () => "",
    scrapeListings: async () => "",
    inspectJob: async () => {
      throw new Error("not used");
    },
    inspectApplication: async () => {
      throw new Error("not used");
    },
    startApplication: async () => ({ runId: "run" }),
    getRun: async () => ({ runId: "run", status: "COMPLETED" }),
    cancelRun: async () => {},
  };
}

function row(input: { id: string; title: string; organisation: string; url: string; place: string }) {
  return toCatalogListing(
    posting({
      sourceId: "greenhouse:board",
      externalId: input.id,
      title: input.title,
      organisation: input.organisation,
      url: input.url,
      locationText: input.place,
      description: "Bachelor degree. Open to students.",
      postedAt: Date.UTC(2026, 8, 1),
    }),
    NOW,
  );
}

function profile(basedCountry: string): Profile {
  return {
    userJid: USER,
    name: "Ada",
    email: "ada@university.edu",
    phone: "+2348012345678",
    cvUrl: "",
    skills: "",
    education: "bsc",
    studyYear: null,
    field: "software",
    basedCountry,
    nationality: "",
    workAuth: "unknown",
    wantsRemote: null,
    experience: "",
    cvToken: "",
    cvFileName: "",
    cvMime: "",
    updatedAt: NOW,
  };
}

const fetchOk: typeof fetch = async () => new Response("Software engineer. Open to students.", { status: 200 });

describe("fan-out search", () => {
  it("starts on the company host and also asks the aggregators", () => {
    const requests = liveSearchRequests({ ...QUERY, company: "Bloomberg", location: "UK", country: "GB" });
    expect(requests[0]?.includeDomains).toContain("bloomberg.avature.net");
    expect(requests.some((request) => request.includeDomains?.includes("indeed.com"))).toBe(true);
    expect(requests.some((request) => request.includeDomains?.includes("glassdoor.com"))).toBe(true);
    expect(requests.some((request) => request.includeDomains?.includes("wellfound.com"))).toBe(true);
    expect(requests.some((request) => request.includeDomains?.includes("linkedin.com"))).toBe(true);
    expect(requests.some((request) => request.purpose.includes("Google Jobs"))).toBe(true);
    expect(requests.at(-1)?.query.toLowerCase()).toContain("bloomberg");
  });

  it("keeps only the named company across aggregator and board hits", async () => {
    const store = Store.open(":memory:");
    const sources: PublicJobSources = {
      async boards() {
        return [
          {
            title: "Software Engineer",
            siteName: "Google",
            url: "https://boards.greenhouse.io/google/jobs/555111",
            snippet: "London, United Kingdom",
            posted: "2026-09-01",
          },
        ];
      },
      async linkedin() {
        return [
          {
            title: "Software Engineer",
            siteName: "Google",
            url: "https://www.linkedin.com/jobs/view/software-engineer-999",
            snippet: "London, United Kingdom",
            posted: "2026-09-02",
          },
        ];
      },
    };
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: liveSearch(async () => [
        {
          title: "Software Engineer",
          siteName: "Meta",
          url: "https://meta.com/careers/jobs/482910",
          snippet: "London, United Kingdom",
          posted: "2026-09-12",
        },
        {
          title: "Software Engineer",
          siteName: "Stripe",
          url: "https://boards.greenhouse.io/stripe/jobs/777111",
          snippet: "London, United Kingdom",
          posted: "2026-09-03",
        },
      ]),
      sources,
      query: { ...QUERY, company: "Meta" },
      student: { ...signalsFromProfile(null), basedCountry: "NG" },
      now: NOW,
    });
    expect(found.widened).toBe(false);
    expect(found.ranked.map((hit) => hit.listing.url)).toEqual(["https://meta.com/careers/jobs/482910"]);
    expect(found.ranked.every((hit) => hit.listing.organisation.toLowerCase().includes("meta"))).toBe(true);
    store.close();
  });

  it("keeps the company link when the title, city, and requisition match", () => {
    const company = row({
      id: "meta",
      title: "Software Engineer",
      organisation: "Meta",
      url: "https://meta.com/careers/jobs/482910",
      place: "London, United Kingdom",
    });
    const indeed = row({
      id: "indeed",
      title: "Software Engineer",
      organisation: "Indeed",
      url: "https://www.indeed.com/viewjob?jk=482910",
      place: "London",
    });
    const otherCity = row({
      id: "ny",
      title: "Software Engineer",
      organisation: "Meta",
      url: "https://meta.com/careers/jobs/482911",
      place: "New York, United States",
    });
    const ranked = dedupeRanked(
      [indeed, company, otherCity].map((listing) => ({ listing, score: 10, eligible: true, reasons: [], band: "ask" as const })),
      NOW,
      "Meta",
    );
    expect(ranked.map((hit) => hit.listing.url)).toEqual([
      "https://meta.com/careers/jobs/482910",
      "https://meta.com/careers/jobs/482911",
    ]);
  });

  it("scopes an unnamed place to the student's country, then widens and says so", async () => {
    const store = Store.open(":memory:");
    store.saveProfile(profile("NG"));
    store.upsertCatalog([
      row({
        id: "ng",
        title: "Software Engineer",
        organisation: "Kuda",
        url: "https://boards.greenhouse.io/kuda/jobs/100011",
        place: "Lagos, Nigeria",
      }),
      row({
        id: "us",
        title: "Software Engineer",
        organisation: "Stripe",
        url: "https://boards.greenhouse.io/stripe/jobs/100012",
        place: "New York, United States",
      }),
    ]);
    const outcome = await runStudentSearch({
      store,
      ranker: new RuleRanker(),
      tinyfish: null,
      limiter: new RateLimiter(),
      config: configForTests(),
      userJid: USER,
      draft: { ...emptyDraft(NOW), role: "software engineer" },
      now: NOW,
      fetchImpl: fetchOk,
    });
    expect(outcome.kind).toBe("found");
    if (outcome.kind !== "found") throw new Error("expected a list");
    const page = outcome.pages.join("\n");
    expect(page).toContain(COUNTRY_WIDENED);
    expect(page).toContain("Lagos");
    expect(page).toContain("New York");
    expect(page).toContain("worldwide");
    store.close();
  });

  it("keeps a named place and leaves an empty country worldwide", async () => {
    const store = Store.open(":memory:");
    store.saveProfile(profile("NG"));
    store.upsertCatalog([
      row({
        id: "ng",
        title: "Software Engineer",
        organisation: "Kuda",
        url: "https://boards.greenhouse.io/kuda/jobs/200011",
        place: "Lagos, Nigeria",
      }),
      row({
        id: "us",
        title: "Software Engineer",
        organisation: "Stripe",
        url: "https://boards.greenhouse.io/stripe/jobs/200012",
        place: "New York, United States",
      }),
    ]);
    const named = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: null,
      sources: null,
      query: { ...QUERY, location: "New York", country: "US" },
      student: signalsFromProfile(profile("NG")),
      now: NOW,
    });
    expect(named.widened).toBe(false);
    expect(named.ranked.map((hit) => hit.listing.organisation)).toEqual(["Stripe"]);

    const open = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: null,
      sources: null,
      query: QUERY,
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(open.widened).toBe(false);
    expect(open.asked.location).toBe("");
    expect(open.ranked.map((hit) => hit.listing.country).sort()).toEqual(["NG", "US"]);
    store.close();
  });

  it("says still checking only when a cut source left a list", async () => {
    const store = Store.open(":memory:");
    store.upsertCatalog([
      row({
        id: "kept",
        title: "Software Engineer",
        organisation: "Kuda",
        url: "https://boards.greenhouse.io/kuda/jobs/300011",
        place: "London, United Kingdom",
      }),
    ]);
    const hanging = new Promise<SearchHit[]>(() => {});
    const slow = await runStudentSearch({
      store,
      ranker: new RuleRanker(),
      tinyfish: liveSearch(async () => hanging),
      limiter: new RateLimiter(),
      config: configForTests(),
      userJid: USER,
      draft: { ...emptyDraft(NOW), role: "software engineer", location: "London", country: "GB" },
      now: NOW,
      liveBudgetMs: 40,
      fetchImpl: fetchOk,
    });
    expect(slow.kind).toBe("found");
    if (slow.kind !== "found") throw new Error("expected a list");
    expect(slow.pages[0]).toContain(STILL_CHECKING_SOURCES);
    expect(slow.pages[0]).toContain("Kuda");

    const done = await runStudentSearch({
      store,
      ranker: new RuleRanker(),
      tinyfish: liveSearch(async () => []),
      limiter: new RateLimiter(),
      config: configForTests(),
      userJid: USER,
      draft: { ...emptyDraft(NOW), role: "software engineer", location: "London", country: "GB" },
      now: NOW,
      liveBudgetMs: 40,
      fetchImpl: fetchOk,
    });
    expect(done.kind).toBe("found");
    if (done.kind !== "found") throw new Error("expected a list");
    expect(done.pages[0]?.includes(STILL_CHECKING_SOURCES)).toBe(false);
    store.close();
  });

  it("runs at most four TinyFish searches at once and still merges the rest", async () => {
    const store = Store.open(":memory:");
    let active = 0;
    let peak = 0;
    let calls = 0;
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: liveSearch(async () => {
        calls += 1;
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 30));
        active -= 1;
        return [];
      }),
      sources: null,
      query: QUERY,
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(peak).toBe(SEARCH_CONCURRENCY);
    expect(calls).toBeGreaterThan(SEARCH_CONCURRENCY);
    expect(found.partial).toBe(false);
    expect(found.ranked).toEqual([]);
    store.close();
  });

  it("keeps a live YC role and drops an Airbnb Greenhouse hit for a startup query", async () => {
    const store = Store.open(":memory:");
    const ycHtml =
      '<div data-page="{&quot;component&quot;:&quot;WaasShowJobsPage&quot;,&quot;props&quot;:{&quot;jobPostings&quot;:[{&quot;title&quot;:&quot;Software Engineer&quot;,&quot;url&quot;:&quot;/companies/raven/jobs/abc123-software-engineer&quot;,&quot;location&quot;:&quot;Bengaluru, India&quot;,&quot;type&quot;:&quot;Full-time&quot;,&quot;companyName&quot;:&quot;Raven&quot;}]}}"></div>';
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: liveSearch(async () => [
        {
          title: "Software Engineer",
          siteName: "Airbnb",
          url: "https://boards.greenhouse.io/airbnb/jobs/555",
          snippet: "San Francisco",
          posted: "2026-09-01",
        },
      ]),
      sources: null,
      fetchImpl: async (url) => {
        const target = String(url);
        if (target.includes("greenhouse.io")) {
          return Response.json({
            jobs: [
              {
                id: 555,
                title: "Software Engineer",
                absolute_url: "https://boards.greenhouse.io/airbnb/jobs/555",
                location: { name: "San Francisco" },
              },
            ],
          });
        }
        if (target.includes("ycombinator.com") || target.includes("workatastartup.com")) return new Response(ycHtml);
        return new Response("", { status: 404 });
      },
      query: { ...QUERY, role: "yc startup software engineer" },
      student: signalsFromProfile(null),
      now: NOW,
    });
    const urls = found.ranked.map((hit) => hit.listing.url);
    expect(urls.some((url) => url.includes("airbnb"))).toBe(false);
    expect(urls.some((url) => url.includes("/companies/raven/jobs/abc123-software-engineer"))).toBe(true);
    store.close();
  });

  it("drops Stripe after advanceSearch strips YC from the role and keeps the live YC posting", async () => {
    const turn = advanceSearch("YC startup software engineer", null, NOW);
    expect(turn.action).toBe("search");
    if (turn.action !== "search") return;
    const query = mergeSearchQuery(commandFromDraft(turn.draft), null);
    expect(query.role).toBe("software engineer");
    expect(query.startupOnly).toBe(true);
    const store = Store.open(":memory:");
    const ycHtml =
      '<div data-page="{&quot;component&quot;:&quot;WaasShowJobsPage&quot;,&quot;props&quot;:{&quot;jobPostings&quot;:[{&quot;title&quot;:&quot;Software Engineer&quot;,&quot;url&quot;:&quot;/companies/infinity/jobs/OFwxm4z-software-engineer-backend&quot;,&quot;location&quot;:&quot;Bengaluru, India&quot;,&quot;type&quot;:&quot;Full-time&quot;,&quot;companyName&quot;:&quot;Infinity&quot;}]}}"></div>';
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: liveSearch(async () => [
        {
          title: "Software Engineer",
          siteName: "Stripe",
          url: "https://stripe.com/jobs/search?gh_jid=8175099",
          snippet: "San Francisco",
          posted: "2026-09-01",
        },
      ]),
      sources: null,
      fetchImpl: async (url) => {
        const target = String(url);
        if (target.includes("greenhouse.io") || target.includes("stripe.com")) {
          return Response.json({
            jobs: [
              {
                id: 8175099,
                title: "Software Engineer",
                absolute_url: "https://boards.greenhouse.io/stripe/jobs/8175099",
                location: { name: "San Francisco" },
              },
            ],
          });
        }
        if (target.includes("ycombinator.com") || target.includes("workatastartup.com")) return new Response(ycHtml);
        return new Response("", { status: 404 });
      },
      query,
      student: signalsFromProfile(null),
      now: NOW,
    });
    const urls = found.ranked.map((hit) => hit.listing.url);
    expect(urls.some((url) => /stripe|greenhouse/i.test(url))).toBe(false);
    expect(urls.some((url) => url.includes("/companies/infinity/jobs/OFwxm4z-software-engineer-backend"))).toBe(true);
    store.close();
  });
});
