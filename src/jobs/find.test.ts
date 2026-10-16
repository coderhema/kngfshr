import { describe, expect, it } from "vitest";

import { toCatalogListing } from "../opportunities/normalize.js";
import { signalsFromProfile } from "../opportunities/student.js";
import type { RankedHit } from "../opportunities/types.js";
import { RuleRanker } from "../rank/rule-ranker.js";
import { posting } from "../sources/posting.js";
import { Store } from "../store.js";
import type { SearchHit } from "../types.js";
import type { FetchedPage, TinyFish } from "../tinyfish/client.js";
import { dedupeRanked, findRankedListings } from "./find.js";

const NOW = 1_700_000_000_000;

function hit(listing: ReturnType<typeof toCatalogListing>, score = 10): RankedHit {
  return { listing, score, eligible: true, reasons: [], band: "ask" };
}

describe("dedupeRanked", () => {
  it("drops the same apply link, the same title at one company, and index pages", () => {
    const kept = toCatalogListing(
      posting({
        sourceId: "workable:kuda",
        externalId: "1",
        title: "Ward nurse",
        organisation: "Kuda",
        url: "https://apply.workable.com/j/nurse",
        locationText: "Lagos, Nigeria",
        description: "Entry-level ward nurse. Bachelor degree.",
      }),
      NOW,
    );
    const tracked = toCatalogListing(
      posting({
        sourceId: "tinyfish:live",
        externalId: "2",
        title: "Ward nurse copy",
        organisation: "Other",
        url: "https://www.apply.workable.com/j/nurse?utm_source=wa#form",
        locationText: "Remote",
        workplace: "remote",
        description: "Entry-level. Open to international applicants.",
      }),
      NOW,
    );
    const sameRole = toCatalogListing(
      posting({
        sourceId: "lever:spotify",
        externalId: "3",
        title: "Ward nurse",
        organisation: "Kuda",
        url: "https://jobs.lever.co/kuda/nurse",
        locationText: "Lagos, Nigeria",
        description: "Entry-level. Bachelor degree.",
      }),
      NOW,
    );
    const homepage = toCatalogListing(
      posting({
        sourceId: "board:jobberman",
        externalId: "4",
        title: "All jobs",
        organisation: "Jobberman",
        url: "https://www.jobberman.com/jobs",
        audienceHint: "nigeria-board",
      }),
      NOW,
    );
    const remote = toCatalogListing(
      posting({
        sourceId: "ashby:notion",
        externalId: "5",
        title: "Data intern",
        organisation: "Notion",
        url: "https://jobs.ashbyhq.com/notion/data-intern",
        locationText: "Remote",
        workplace: "remote",
        description: "Internship. Open to international applicants.",
      }),
      NOW,
    );
    const expired = {
      ...remote,
      id: "expired",
      externalId: "6",
      title: "Closed intern",
      url: "https://jobs.ashbyhq.com/notion/closed",
      deadlineAt: NOW - 86_400_000,
      active: false,
    };
    const ranked = dedupeRanked(
      [hit(tracked, 5), hit(kept, 20), hit(sameRole, 15), hit(homepage, 30), hit(remote, 12), hit(expired, 40)],
      NOW,
    );
    expect(ranked.map((item) => item.listing.url)).toEqual([
      "https://apply.workable.com/j/nurse",
      "https://jobs.ashbyhq.com/notion/data-intern",
    ]);
  });

  it("sorts the newest posting first, then the higher score", () => {
    const older = toCatalogListing(
      posting({
        sourceId: "workable:kuda",
        externalId: "old",
        title: "Data Analyst",
        organisation: "Acme",
        url: "https://apply.workable.com/j/old-analyst",
        locationText: "Lagos, Nigeria",
        postedAt: Date.UTC(2026, 9, 1),
      }),
      NOW,
    );
    const newer = toCatalogListing(
      posting({
        sourceId: "tinyfish:live",
        externalId: "new",
        title: "Data Analyst",
        organisation: "Acme",
        url: "https://boards.greenhouse.io/acme/jobs/new-analyst",
        locationText: "Lagos, Nigeria",
        postedAt: Date.UTC(2026, 9, 12),
      }),
      NOW,
    );
    const undated = toCatalogListing(
      posting({
        sourceId: "ashby:notion",
        externalId: "none",
        title: "Data Analyst",
        organisation: "Notion",
        url: "https://jobs.ashbyhq.com/notion/undated-analyst",
        locationText: "Lagos, Nigeria",
      }),
      NOW,
    );
    expect(dedupeRanked([hit(older, 10), hit(undated, 10), hit(newer, 10)], NOW).map((item) => item.listing.externalId)).toEqual([
      "new",
      "none",
    ]);
    const stronger = toCatalogListing(
      posting({
        sourceId: "workable:kuda",
        externalId: "strong",
        title: "Junior Data Analyst",
        organisation: "Kuda",
        url: "https://apply.workable.com/j/strong-analyst",
        locationText: "Lagos, Nigeria",
        postedAt: Date.UTC(2026, 8, 1),
      }),
      NOW,
    );
    expect(dedupeRanked([hit(newer, 10), hit(stronger, 40)], NOW).map((item) => item.listing.externalId)).toEqual([
      "new",
      "strong",
    ]);
  });

  it("keeps one copy when a board and the ATS use the same title and company", () => {
    const board = toCatalogListing(
      posting({
        sourceId: "board:jobberman",
        externalId: "board",
        title: "Ward  nurse",
        organisation: " Kuda ",
        url: "https://www.jobberman.com/listings/ward-nurse?utm_source=wa",
        locationText: "Lagos, Nigeria",
        description: "Entry-level ward nurse. Bachelor degree.",
      }),
      NOW,
    );
    const ats = toCatalogListing(
      posting({
        sourceId: "greenhouse:kuda",
        externalId: "ats",
        title: "ward nurse",
        organisation: "kuda",
        url: "https://boards.greenhouse.io/kuda/jobs/9",
        locationText: "Lagos, Nigeria",
        description: "Entry-level ward nurse. Bachelor degree.",
      }),
      NOW,
    );
    const ranked = dedupeRanked([hit(board, 10), hit(ats, 12)], NOW);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.listing.url).toBe("https://boards.greenhouse.io/kuda/jobs/9");
  });
});

describe("findRankedListings", () => {
  it("stores a live apply link when the local catalog is empty", async () => {
    const store = Store.open(":memory:");
    const searches: string[] = [];
    const tinyfish = fakeTinyfish(
      [
        {
          title: "Lab analyst",
          siteName: "Greenhouse",
          url: "https://boards.greenhouse.io/acme/jobs/9",
          snippet: "Apply today. Remote role.",
        },
      ],
      searches,
    );
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish,
      query: { role: "analyst", location: "", type: null, country: null, level: null, remoteOnly: true, company: "", programme: null },
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(searches.length).toBeGreaterThan(1);
    expect(found.catalogEmpty).toBe(false);
    expect(found.ranked.map((item) => item.listing.url)).toEqual(["https://boards.greenhouse.io/acme/jobs/9"]);
    expect(found.ranked[0]?.listing.remote).toBe("remote");
    expect(store.listRankableCatalog(NOW)).toHaveLength(1);
    store.close();
  });

  it("keeps the local list when TinyFish search fails", async () => {
    const store = Store.open(":memory:");
    store.upsertCatalog([
      toCatalogListing(
        posting({
          sourceId: "workable:kuda",
          externalId: "nurse-1",
          title: "Ward nurse",
          organisation: "Kuda",
          url: "https://apply.workable.com/j/nurse",
          locationText: "Lagos, Nigeria",
          description: "Entry-level ward nurse. Bachelor degree.",
        }),
        NOW,
      ),
    ]);
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: {
        ...fakeTinyfish([]),
        async search() {
          throw new Error("down");
        },
      },
      query: { role: "nurse", location: "Lagos", type: "job", country: "NG", level: null, remoteOnly: false, company: "", programme: null },
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(found.catalogEmpty).toBe(false);
    expect(found.ranked.map((item) => item.listing.organisation)).toEqual(["Kuda"]);
    store.close();
  });

  it("says the catalog is empty when live search returns nothing usable", async () => {
    const store = Store.open(":memory:");
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: fakeTinyfish([{ title: "Home", siteName: "board", url: "https://example.com/jobs", snippet: "" }]),
      query: { role: "nurse", location: "", type: null, country: null, level: null, remoteOnly: false, company: "", programme: null },
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(found.catalogEmpty).toBe(true);
    expect(found.ranked).toEqual([]);
    store.close();
  });

  it("drops Indeed search pages and stores a live posting when the local list is thin", async () => {
    const store = Store.open(":memory:");
    store.upsertCatalog([
      toCatalogListing(
        posting({
          sourceId: "tinyfish:discovery",
          externalId: "indeed",
          title: "Internships for international students",
          organisation: "Indeed",
          url: "https://www.indeed.com/q-internships-for-international-students-jobs.html",
          locationText: "Remote",
          workplace: "remote",
          description: "Entry-level. Open to international applicants.",
        }),
        NOW,
      ),
    ]);
    const searches: string[] = [];
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: fakeTinyfish(
        [
          {
            title: "Internships for international students",
            siteName: "Indeed",
            url: "https://ng.indeed.com/jobs?q=frontend&l=Lagos",
            snippet: "search results",
          },
          {
            title: "React developer",
            siteName: "Greenhouse",
            url: "https://boards.greenhouse.io/acme/jobs/react",
            snippet: "Frontend React role in Lagos",
          },
        ],
        searches,
      ),
      query: { role: "frontend", location: "Lagos", type: null, country: "NG", level: null, remoteOnly: false, company: "", programme: null },
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(searches.length).toBeGreaterThan(1);
    expect(found.ranked.map((item) => item.listing.url)).toEqual(["https://boards.greenhouse.io/acme/jobs/react"]);
    expect(found.ranked[0]?.listing.city.toLowerCase()).toContain("lagos");
    expect(found.ranked[0]?.listing.remote).not.toBe("remote");
    store.close();
  });

  it("reads a live posting with Fetch and does not start an agent run", async () => {
    const store = Store.open(":memory:");
    const order: string[] = [];
    const linkedIn = "https://www.linkedin.com/jobs/view/react-developer-123?utm_source=wa&fbclid=abc";
    const tinyfish = fakeTinyfish([
      {
        title: "React developer",
        siteName: "Acme",
        url: linkedIn,
        snippet: "Frontend React role in Lagos",
      },
    ]);
    tinyfish.readPosting = async (url) => {
      order.push(`fetch:${url}`);
      return fetchedLive(url);
    };
    const inspect = tinyfish.inspectJob.bind(tinyfish);
    tinyfish.inspectJob = async (url) => {
      order.push(`agent:${url}`);
      return inspect(url);
    };
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish,
      query: { role: "frontend", location: "Lagos", type: null, country: "NG", level: null, remoteOnly: false, company: "", programme: null },
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(order).toEqual([`fetch:${linkedIn}`]);
    expect(found.ranked.map((item) => item.listing.url)).toEqual(["https://boards.greenhouse.io/acme/jobs/react"]);
    store.close();
  });

  it("still fetches a LinkedIn posting when the site name is LinkedIn", async () => {
    const store = Store.open(":memory:");
    const linkedIn = "https://www.linkedin.com/jobs/view/react-developer-123";
    const reads: string[] = [];
    const tinyfish = fakeTinyfish([
      {
        title: "React developer",
        siteName: "LinkedIn",
        url: linkedIn,
        snippet: "Frontend React role in Lagos",
      },
    ]);
    tinyfish.readPosting = async (url) => {
      reads.push(url);
      return fetchedLive(url);
    };
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish,
      query: { role: "frontend", location: "Lagos", type: null, country: "NG", level: null, remoteOnly: false, company: "", programme: null },
      student: signalsFromProfile(null),
      now: NOW,
    });
    expect(reads).toEqual([linkedIn]);
    expect(found.ranked.map((item) => item.listing.url)).toEqual(["https://boards.greenhouse.io/acme/jobs/react"]);
    store.close();
  });
});

function fetchedLive(url: string): FetchedPage {
  return {
    url,
    finalUrl: url,
    title: "React developer",
    description: "Frontend React role in Lagos for students.",
    text: "# React developer\n\nFrontend React role in Lagos. Open to students who know JavaScript.",
    publishedDate: "",
    links: ["https://boards.greenhouse.io/acme/jobs/react"],
    iframeLinks: [],
  };
}

function fakeTinyfish(hits: SearchHit[], searches: string[] = []): TinyFish {
  return {
    async search(request) {
      searches.push(request.query);
      return hits;
    },
    async fetchPage() {
      return "";
    },
    async scrapeListings() {
      return "";
    },
    async inspectJob(url) {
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
    },
    async inspectApplication(url) {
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
        blocker: "none",
        blockerNote: "",
        fields: [],
      };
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
