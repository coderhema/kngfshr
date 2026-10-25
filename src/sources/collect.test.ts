import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DecisionError } from "../decision/parse.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { Store } from "../store.js";
import { listingsToMarkdown } from "../tinyfish/client.js";
import { silentLogger, type Logger } from "../types.js";
import { posting } from "./posting.js";
import {
  bamboohrSource,
  jsonFeedSource,
  postingsFromAshby,
  postingsFromBamboo,
  postingsFromGreenhouse,
  postingsFromJsonFeed,
  postingsFromLever,
  postingsFromSmartRecruiters,
  postingsFromWorkable,
  greenhouseSource,
  leverSource,
} from "./ats.js";
import { discoverySource } from "./discovery.js";
import { extractPostings, pageSource } from "./page.js";
import { CatalogRefresher } from "./refresh.js";
import { DEFAULT_SOURCE_SPECS, loadSourceSpecs } from "./registry.js";
import type { Source, SourceClient, SourceSpec } from "./types.js";

const spec = (overrides: Partial<SourceSpec> = {}): SourceSpec => ({
  id: "greenhouse:gitlab",
  adapter: "greenhouse",
  organisation: "GitLab",
  board: "gitlab",
  url: "",
  audienceHint: "general",
  query: "",
  country: "",
  ...overrides,
});

const client: SourceClient = {
  async getJson() {
    return {};
  },
  async fetchPage() {
    return "";
  },
  async searchWeb() {
    return [];
  },
};

describe("source adapters", () => {
  it("reads public ATS payloads", () => {
    const greenhouse = postingsFromGreenhouse(spec(), {
      jobs: [{ id: 9, title: "Support engineer", absolute_url: "https://boards.greenhouse.io/gitlab/jobs/9", location: { name: "Remote, France" } }],
    });
    expect(greenhouse?.[0]).toMatchObject({
      externalId: "9",
      locationText: "Remote, France",
      organisation: "GitLab",
      postedAt: null,
    });

    const lever = postingsFromLever(spec({ id: "lever:spotify", adapter: "lever", organisation: "Spotify", board: "spotify" }), [
      {
        id: "abc",
        text: "Data engineer",
        hostedUrl: "https://jobs.lever.co/spotify/abc",
        descriptionPlain: "Python. Open to international applicants.",
        workplaceType: "hybrid",
        categories: { location: "London", commitment: "Full-time", department: "Engineering" },
      },
    ]);
    expect(lever?.[0]).toMatchObject({ workplace: "hybrid", locationText: "London" });

    const brussels = postingsFromLever(spec({ id: "lever:spotify", adapter: "lever", organisation: "Spotify", board: "spotify" }), [
      {
        id: "be1",
        text: "Marketing intern",
        hostedUrl: "https://jobs.lever.co/spotify/be1",
        country: "BE",
        workplaceType: "hybrid",
        categories: { location: "Brussels", commitment: "Intern", department: "Marketing" },
      },
    ]);
    const brusselsListing = brussels?.[0] ? toCatalogListing(brussels[0], Date.UTC(2026, 9, 13)) : null;
    expect(brusselsListing).toMatchObject({ country: "BE", city: "Brussels", studentEligible: true });

    const ashby = postingsFromAshby(spec({ id: "ashby:notion", adapter: "ashby", organisation: "Notion" }), {
      jobs: [{ id: "n1", title: "Intern", jobUrl: "https://jobs.ashbyhq.com/notion/n1", isRemote: true, location: "Paris" }],
    });
    expect(ashby?.[0]).toMatchObject({ workplace: "remote", locationText: "Paris" });

    const workable = postingsFromWorkable(spec({ id: "workable:kuda", adapter: "workable", organisation: "Kuda" }), {
      name: "Kuda",
      jobs: [{ title: "Data Analyst", shortcode: "ABC", url: "https://apply.workable.com/j/ABC", city: "Lagos", country: "Nigeria", experience: "Mid-Senior level", telecommuting: false }],
    });
    expect(workable?.[0]).toMatchObject({ externalId: "ABC", locationText: "Lagos, Nigeria", experienceText: "Mid-Senior level" });

    const leverApply = postingsFromLever(spec({ id: "lever:spotify", adapter: "lever", organisation: "Spotify" }), [
      {
        id: "apply",
        text: "Intern",
        hostedUrl: "https://jobs.lever.co/spotify/apply",
        applyUrl: "https://jobs.lever.co/spotify/apply/apply",
      },
    ]);
    expect(leverApply?.[0]?.url).toBe("https://jobs.lever.co/spotify/apply/apply");

    const ashbyApply = postingsFromAshby(spec({ id: "ashby:notion", adapter: "ashby", organisation: "Notion" }), {
      jobs: [{
        id: "n2",
        title: "Intern",
        jobUrl: "https://jobs.ashbyhq.com/notion/n2",
        applyUrl: "https://jobs.ashbyhq.com/notion/n2/application",
      }],
    });
    expect(ashbyApply?.[0]?.url).toBe("https://jobs.ashbyhq.com/notion/n2/application");

    const workableApply = postingsFromWorkable(spec({ id: "workable:kuda", adapter: "workable", organisation: "Kuda" }), {
      jobs: [{ title: "Intern", shortcode: "APP", url: "https://apply.workable.com/j/APP", application_url: "https://apply.workable.com/j/APP/apply" }],
    });
    expect(workableApply?.[0]?.url).toBe("https://apply.workable.com/j/APP/apply");

    const smart = postingsFromSmartRecruiters(spec({ id: "smart:bosch", adapter: "smartrecruiters", organisation: "Bosch", board: "BoschGroup" }), {
      content: [{ id: "sr1", name: "Intern", location: { city: "Paris", country: "France", remote: false }, company: { identifier: "BoschGroup" } }],
    });
    expect(smart?.[0]?.url).toContain("smartrecruiters.com");
    expect(postingsFromGreenhouse(spec(), { ok: true })).toBeNull();
  });

  it("stores a posted date from the ATS field and leaves it empty when the payload has none", () => {
    const posted = Date.UTC(2026, 9, 11);
    const greenhouse = postingsFromGreenhouse(spec(), {
      jobs: [{
        id: 9,
        title: "Support engineer",
        absolute_url: "https://boards.greenhouse.io/gitlab/jobs/9",
        location: { name: "Remote" },
        updated_at: "2026-10-20T08:00:00.000Z",
        first_published: "2026-10-11T08:00:00.000Z",
      }],
    });
    // first_published is the posted date; updated_at moves on every edit.
    expect(greenhouse?.[0]?.postedAt).toBe(Date.parse("2026-10-11T08:00:00.000Z"));

    const lever = postingsFromLever(spec({ id: "lever:spotify", adapter: "lever", organisation: "Spotify" }), [
      { id: "abc", text: "Intern", hostedUrl: "https://jobs.lever.co/spotify/abc", createdAt: posted },
    ]);
    expect(lever?.[0]?.postedAt).toBe(posted);
    const undated = postingsFromLever(spec({ id: "lever:spotify", adapter: "lever", organisation: "Spotify" }), [
      { id: "none", text: "Intern", hostedUrl: "https://jobs.lever.co/spotify/none" },
    ]);
    expect(undated?.[0]?.postedAt).toBeNull();

    const ashby = postingsFromAshby(spec({ id: "ashby:notion", adapter: "ashby", organisation: "Notion" }), {
      jobs: [{ id: "n1", title: "Intern", jobUrl: "https://jobs.ashbyhq.com/notion/n1", publishedDate: "2026-10-11" }],
    });
    expect(ashby?.[0]?.postedAt).toBe(posted);

    const workable = postingsFromWorkable(spec({ id: "workable:kuda", adapter: "workable", organisation: "Kuda" }), {
      jobs: [{ title: "Intern", shortcode: "ABC", url: "https://apply.workable.com/j/ABC", published_on: "2026-10-11" }],
    });
    expect(workable?.[0]?.postedAt).toBe(posted);

    const smart = postingsFromSmartRecruiters(spec({ id: "smart:bosch", adapter: "smartrecruiters", organisation: "Bosch", board: "Bosch" }), {
      content: [{ id: "sr1", name: "Intern", releasedDate: "2026-10-11T00:00:00.000Z", company: { identifier: "Bosch" } }],
    });
    expect(smart?.[0]?.postedAt).toBe(posted);
  });

  it("tries the EU Lever host when the global Spotify board is missing", async () => {
    const urls: string[] = [];
    const source = leverSource(spec({ id: "lever:spotify", adapter: "lever", organisation: "Spotify", board: "spotify" }));
    const result = await source.collect({
      ...client,
      async getJson(url: string) {
        urls.push(url);
        if (url.startsWith("https://api.lever.co/")) return { ok: false, error: "Document not found" };
        return [
          {
            id: "eu1",
            text: "Data intern",
            hostedUrl: "https://jobs.eu.lever.co/spotify/eu1",
            country: "SE",
            categories: { location: "Stockholm" },
          },
        ];
      },
    });
    expect(urls).toEqual([
      "https://api.lever.co/v0/postings/spotify?mode=json",
      "https://api.eu.lever.co/v0/postings/spotify?mode=json",
    ]);
    expect(result.complete).toBe(true);
    expect(result.postings[0]).toMatchObject({ externalId: "eu1", countryCode: "SE", locationText: "Stockholm" });

    const missing = await source.collect({
      ...client,
      async getJson() {
        throw new Error("Source HTTP 404");
      },
    });
    expect(missing).toEqual({ complete: false, postings: [] });
  });

  it("reads Andela from Ashby, Flutterwave from BambooHR, and Paystack from a JSON feed", async () => {
    const ashby = postingsFromAshby(
      spec({ id: "ashby:andela", adapter: "ashby", board: "andela", organisation: "Andela" }),
      {
        jobs: [
          {
            id: "9829c4f1-548f-4ef9-b4a2-c0ba2e11b90c",
            title: "Staff Fullstack Engineer",
            applyUrl: "https://jobs.ashbyhq.com/andela/9829c4f1-548f-4ef9-b4a2-c0ba2e11b90c/application",
            location: "North America",
            publishedAt: "2026-03-04",
          },
        ],
      },
    );
    expect(ashby?.[0]).toMatchObject({
      sourceId: "ashby:andela",
      title: "Staff Fullstack Engineer",
      postedAt: Date.UTC(2026, 2, 4),
    });

    const bamboo = postingsFromBamboo(
      spec({ id: "bamboohr:flutterwave", adapter: "bamboohr", board: "flutterwavego", organisation: "Flutterwave" }),
      {
        result: [
          {
            id: "1256",
            jobOpeningName: "Senior Manager, Financial Reporting",
            departmentLabel: "Finance",
            employmentStatusLabel: "Full-Time",
            location: { city: "Lekki", state: "Lagos" },
          },
        ],
      },
    );
    expect(bamboo?.[0]).toMatchObject({
      externalId: "1256",
      url: "https://flutterwavego.bamboohr.com/careers/1256",
      locationText: "Lekki, Lagos",
      department: "Finance",
    });
    const flutterwave = bamboohrSource(spec({ id: "bamboohr:flutterwave", adapter: "bamboohr", board: "flutterwavego", organisation: "Flutterwave" }));
    const fetched = await flutterwave.collect({
      ...client,
      async getJson(url) {
        expect(url).toBe("https://flutterwavego.bamboohr.com/careers/list");
        return { result: [] };
      },
    });
    expect(fetched).toEqual({ complete: true, postings: [] });

    const paystack = postingsFromJsonFeed(
      spec({ id: "jsonfeed:paystack", adapter: "jsonfeed", organisation: "Paystack", url: "https://careers.paystack.com/jobs.json" }),
      {
        items: [
          {
            id: "5cfe5788-a95c-49e3-8f5d-ed7b79519b62",
            title: "Senior Accounting Analyst",
            url: "https://careers.paystack.com/jobs/8510180-senior-accounting-analyst",
            date_published: "2026-10-07T09:44:01+01:00",
            _jobposting: {
              jobLocation: [{ address: { addressLocality: "Lagos", addressCountry: "NG" } }],
            },
          },
        ],
      },
    );
    expect(paystack?.[0]).toMatchObject({
      title: "Senior Accounting Analyst",
      locationText: "Lagos, NG",
      countryCode: "NG",
    });
    const feed = jsonFeedSource(spec({ id: "jsonfeed:paystack", adapter: "jsonfeed", organisation: "Paystack", url: "https://careers.paystack.com/jobs.json" }));
    const listed = await feed.collect({
      ...client,
      async getJson(url) {
        expect(url).toBe("https://careers.paystack.com/jobs.json");
        return { items: [] };
      },
    });
    expect(listed).toEqual({ complete: true, postings: [] });
  });

  it("treats an empty ATS board as a complete fetch", async () => {
    const source = greenhouseSource(spec());
    const result = await source.collect({
      ...client,
      async getJson() {
        return { jobs: [] };
      },
    });
    expect(result).toEqual({ complete: true, postings: [] });
  });

  it("keeps opportunity links from a fetched page and ignores site chrome", () => {
    const postings = extractPostings({
      sourceId: "board:jobberman",
      organisation: "Jobberman",
      pageUrl: "https://www.jobberman.com/jobs",
      audienceHint: "nigeria-board",
      text: [
        "[Privacy policy](https://www.jobberman.com/privacy)",
        "[Graduate intern — Lagos](https://www.jobberman.com/listings/graduate-intern)",
        '<a href="/listings/nurse-job">Nurse vacancy</a>',
      ].join("\n"),
    });
    expect(postings.map((item) => item.title)).toEqual(["Graduate intern — Lagos", "Nurse vacancy"]);
    expect(postings.every((item) => item.postedAt === null)).toBe(true);
    expect(postings[1]?.url).toBe("https://www.jobberman.com/listings/nurse-job");
    expect(postings[0]?.audienceHint).toBe("nigeria-board");
  });

  it("reads datePosted from JSON-LD and a nearby posted age, and does not copy one date onto the next listing", () => {
    const now = Date.UTC(2026, 9, 14);
    const page = {
      sourceId: "board:jobberman",
      organisation: "Jobberman",
      pageUrl: "https://www.jobberman.com/jobs",
      audienceHint: "nigeria-board" as const,
      now,
    };
    const jsonLd = extractPostings({
      ...page,
      text: [
        '<script type="application/ld+json">',
        JSON.stringify({
          "@context": "https://schema.org",
          "@type": "JobPosting",
          title: "Frontend Intern",
          datePosted: "2026-10-11",
          description: "Build React features for the checkout team.",
          employmentType: "INTERN",
          jobLocationType: "TELECOMMUTE",
          url: "https://www.jobberman.com/listings/frontend-intern-react-lagos",
        }),
        "</script>",
        "[Frontend Intern](https://www.jobberman.com/listings/frontend-intern-react-lagos)",
      ].join("\n"),
    });
    expect(jsonLd[0]).toMatchObject({
      postedAt: Date.UTC(2026, 9, 11),
      employmentType: "INTERN",
      workplace: "remote",
      description: "Build React features for the checkout team.",
    });

    const relative = extractPostings({
      ...page,
      text: [
        "[Nurse vacancy](https://www.jobberman.com/listings/nurse-job-lagos-ward)",
        "Lagos hospital",
        "[Frontend Intern](https://www.jobberman.com/listings/frontend-intern-react-lagos)",
        "Posted 3 days ago",
      ].join("\n"),
    });
    const nurse = relative.find((item) => item.title === "Nurse vacancy");
    const intern = relative.find((item) => item.title === "Frontend Intern");
    expect(nurse?.postedAt).toBeNull();
    expect(intern?.postedAt).toBe(Date.UTC(2026, 9, 11));

    const extracted = listingsToMarkdown({
      listings: [{
        title: "Frontend Intern",
        url: "https://www.jobberman.com/listings/frontend-intern-react-lagos",
        posted: "2026-10-11",
        commitment: "internship",
        workplace: "on-site",
        summary: "Build React features for the checkout team.",
      }],
    });
    const fromAgent = extractPostings({ ...page, text: extracted });
    expect(fromAgent[0]?.postedAt).toBe(Date.UTC(2026, 9, 11));
    expect(fromAgent[0]?.description).toContain("checkout team");
    expect(fromAgent[0]?.employmentType.toLowerCase()).toContain("intern");
    expect(fromAgent[0]?.workplace).toBe("onsite");
  });

  it("keeps fetched listings and asks the agent only when that page has none", async () => {
    const source = pageSource(spec({
      id: "board:jobberman",
      adapter: "page",
      organisation: "Jobberman",
      url: "https://www.jobberman.com/jobs",
      audienceHint: "nigeria-board",
    }));
    let scraped = 0;
    const ready = await source.collect({
      ...client,
      async fetchPage() {
        return '<a href="https://www.jobberman.com/listings/ward-nurse">Ward nurse</a>';
      },
      async scrapeListings() {
        scraped += 1;
        return "";
      },
    });
    expect(scraped).toBe(0);
    expect(ready.postings.map((item) => item.title)).toEqual(["Ward nurse"]);

    const fallback = await source.collect({
      ...client,
      async fetchPage() {
        throw new Error("timeout");
      },
      async scrapeListings() {
        scraped += 1;
        return "[Lab analyst](https://www.myjobmag.com/job/lab-analyst)";
      },
    });
    expect(scraped).toBe(1);
    expect(fallback.complete).toBe(true);
    expect(fallback.postings[0]?.title).toBe("Lab analyst");
  });

  it("turns a discovery search into postings and skips social hosts", async () => {
    let country: string | undefined = "unset";
    const source = discoverySource(spec({ id: "tinyfish:discovery-eu", adapter: "discovery", organisation: "Discovery Europe" }));
    const extras = Array.from({ length: 30 }, (_item, index) => ({
      title: `Intern ${index}`,
      siteName: "greenhouse",
      url: `https://boards.greenhouse.io/acme/jobs/${index}`,
      snippet: "London",
    }));
    const result = await source.collect({
      ...client,
      async searchWeb(_query: string, code?: string) {
        country = code;
        return [
          { title: "Thread", siteName: "facebook", url: "https://facebook.com/jobs/1", snippet: "no" },
          { title: "Index", siteName: "example", url: "https://example.com/jobs", snippet: "board" },
          { title: "Graduate scheme", siteName: "greenhouse", url: "https://boards.greenhouse.io/acme/jobs/1", snippet: "London internship" },
          ...extras,
        ];
      },
    });
    expect(country).toBeUndefined();
    expect(result.complete).toBe(true);
    expect(result.postings).toHaveLength(24);
    expect(result.postings.some((item) => item.url.includes("facebook") || item.url.endsWith("/jobs"))).toBe(false);
    expect(result.postings[0]?.description).toBe("London internship");
    expect(result.postings[0]?.description).not.toContain("Open to international applicants");
  });

  it("loads the same boards from sources.json as the built-in list", () => {
    const loaded = loadSourceSpecs(JSON.parse(readFileSync(new URL("../../sources.json", import.meta.url), "utf8")));
    expect(loaded).toEqual(DEFAULT_SOURCE_SPECS);
  });

  it("rejects an unknown adapter", () => {
    expect(() => loadSourceSpecs([{ id: "x", adapter: "taleo" }])).toThrow(/unknown adapter/);
  });
});

describe("CatalogRefresher", () => {
  it("deactivates missing rows only when a source fetch is complete", async () => {
    const store = Store.open(":memory:");
    const warnings: string[] = [];
    const log: Logger = {
      info: silentLogger.info,
      error: silentLogger.error,
      warn(message: string) {
        warnings.push(message);
      },
    };
    const kept = posting({
      sourceId: "workable:kuda",
      externalId: "keep",
      title: "Ward nurse",
      organisation: "Kuda",
      url: "https://apply.workable.com/j/keep",
      locationText: "Lagos, Nigeria",
      educationText: "BSc",
    });
    const dropped = posting({
      ...kept,
      externalId: "drop",
      title: "Lab nurse",
      url: "https://apply.workable.com/j/drop",
    });
    const sources: Source[] = [
      {
        id: "broken",
        async collect() {
          throw new Error("down");
        },
      },
      {
        id: "workable:kuda",
        async collect() {
          return { complete: false, postings: [kept] };
        },
      },
    ];
    const refresher = new CatalogRefresher({
      store,
      client,
      sources,
      log,
      clock: { now: () => Date.UTC(2026, 9, 13) },
    });
    store.upsertCatalog([
      toCatalogListing(posting(kept), 1),
      toCatalogListing(posting(dropped), 1),
      toCatalogListing(
        posting({
          ...kept,
          sourceId: "greenhouse:andela",
          externalId: "old-board",
          title: "Old Andela role",
          url: "https://boards.greenhouse.io/andela/jobs/1",
        }),
        1,
      ),
    ]);
    await refresher.refresh();
    expect(warnings.some((line) => line.includes("broken"))).toBe(true);
    expect(store.listRankableCatalog(Date.UTC(2026, 9, 13)).map((item) => item.externalId).sort()).toEqual(["drop", "keep"]);

    sources[1] = {
      id: "workable:kuda",
      async collect() {
        return { complete: true, postings: [kept] };
      },
    };
    await new CatalogRefresher({
      store,
      client,
      sources,
      log,
      clock: { now: () => Date.UTC(2026, 9, 14) },
    }).refresh();
    expect(store.listRankableCatalog(Date.UTC(2026, 9, 14)).map((item) => item.externalId)).toEqual(["keep"]);
    store.close();
  });

  it("keeps scraped rows when decision auth fails and logs that once upstream", async () => {
    const store = Store.open(":memory:");
    const warnings: string[] = [];
    const log: Logger = {
      info: silentLogger.info,
      error: silentLogger.error,
      warn(message: string) {
        warnings.push(message);
      },
    };
    const row = posting({
      sourceId: "board:jobberman",
      externalId: "nurse",
      title: "Ward nurse",
      organisation: "Jobberman",
      url: "https://www.jobberman.com/listings/ward-nurse",
      audienceHint: "nigeria-board",
    });
    await new CatalogRefresher({
      store,
      client,
      sources: [{ id: "board:jobberman", scraped: true, async collect() { return { complete: true, postings: [row, { ...row, externalId: "analyst", title: "Lab analyst" }] }; } }],
      log,
      clock: { now: () => Date.UTC(2026, 9, 13) },
      classify: async () => {
        throw new DecisionError("The decision API rejected the key (HTTP 401).", "auth");
      },
    }).refresh();
    expect(warnings).toEqual([]);
    expect(store.listRankableCatalog(Date.UTC(2026, 9, 13))).toHaveLength(2);
    store.close();
  });
});
