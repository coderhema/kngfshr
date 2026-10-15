import { describe, expect, it } from "vitest";

import { parseCommand } from "../commands/parse.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { signalsFromProfile } from "../opportunities/student.js";
import { RuleRanker } from "../rank/rule-ranker.js";
import { posting } from "../sources/posting.js";
import { Store } from "../store.js";
import type { SearchHit } from "../types.js";
import type { TinyFish } from "../tinyfish/client.js";
import { parseSearchText } from "./constraints.js";
import { findRankedListings } from "./find.js";
import { buildStudentSearch } from "./search.js";

const NOW = Date.UTC(2026, 9, 14);

function row(input: Parameters<typeof posting>[0]) {
  return toCatalogListing(
    posting({
      description: "Entry-level. Bachelor degree.",
      ...input,
    }),
    NOW,
  );
}

function catalog() {
  return [
    row({
      sourceId: "ashby:paystack",
      externalId: "fe-intern",
      title: "Frontend Intern",
      organisation: "Paystack",
      url: "https://jobs.ashbyhq.com/paystack/frontend-intern",
      locationText: "Lagos, Nigeria",
      description: "Internship. Frontend React. Bachelor degree.",
    }),
    row({
      sourceId: "greenhouse:acme",
      externalId: "react-job",
      title: "React developer",
      organisation: "Acme",
      url: "https://boards.greenhouse.io/acme/jobs/react",
      locationText: "Lagos, Nigeria",
      description: "Frontend role for a software engineer. Bachelor degree.",
    }),
    row({
      sourceId: "workable:kuda",
      externalId: "nurse",
      title: "Ward nurse",
      organisation: "Kuda",
      url: "https://apply.workable.com/j/nurse",
      locationText: "Lagos, Nigeria",
      description: "Entry-level ward nurse. Bachelor degree.",
    }),
    row({
      sourceId: "ashby:notion",
      externalId: "analyst",
      title: "Data Analyst",
      organisation: "Notion",
      url: "https://jobs.ashbyhq.com/notion/data-analyst",
      locationText: "Remote",
      workplace: "remote",
      description: "Data analyst. Remote. Bachelor degree.",
    }),
    row({
      sourceId: "ashby:notion",
      externalId: "engineer",
      title: "Data Engineer",
      organisation: "Notion",
      url: "https://jobs.ashbyhq.com/notion/data-engineer",
      locationText: "Remote",
      workplace: "remote",
      description: "Data engineer. Remote pipelines. Bachelor degree.",
    }),
    row({
      sourceId: "workable:kuda",
      externalId: "biz",
      title: "Business Analyst",
      organisation: "Kuda",
      url: "https://apply.workable.com/j/biz",
      locationText: "Lagos, Nigeria",
      description: "Business analyst for operations. Bachelor degree.",
    }),
    row({
      sourceId: "ashby:paystack",
      externalId: "backend",
      title: "Backend Engineer",
      organisation: "Paystack",
      url: "https://jobs.ashbyhq.com/paystack/backend",
      locationText: "Lagos, Nigeria",
      description: "Backend Node role. Bachelor degree.",
    }),
    row({
      sourceId: "ashby:paystack",
      externalId: "product-intern",
      title: "Product Intern",
      organisation: "Paystack",
      url: "https://jobs.ashbyhq.com/paystack/product-intern",
      locationText: "Lagos, Nigeria",
      description: "Internship on the product team. Bachelor degree.",
    }),
    row({
      sourceId: "ashby:monzo",
      externalId: "remote-fe",
      title: "Frontend Intern",
      organisation: "Monzo",
      url: "https://jobs.ashbyhq.com/monzo/frontend-intern",
      locationText: "Remote",
      workplace: "remote",
      description: "Remote frontend internship. Bachelor degree.",
    }),
    row({
      sourceId: "greenhouse:flutterwave",
      externalId: "marketing",
      title: "Marketing associate",
      organisation: "Flutterwave",
      url: "https://boards.greenhouse.io/flutterwave/jobs/marketing",
      locationText: "Lagos, Nigeria",
      description: "Marketing in Lagos. Bachelor degree.",
    }),
  ];
}

async function search(text: string, hits: SearchHit[] = []) {
  const store = Store.open(":memory:");
  store.upsertCatalog(catalog());
  const searches: string[] = [];
  const tinyfish: TinyFish = {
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
    async inspectJob() {
      return { title: "", company: "", location: "", remote: "", deadline: "", requirements: "", eligibility: "", salary: "", applyUrl: "", pageUrl: "" };
    },
    async inspectApplication() {
      return {
        title: "",
        company: "",
        location: "",
        remote: "",
        deadline: "",
        requirements: "",
        eligibility: "",
        salary: "",
        applyUrl: "",
        pageUrl: "",
        blocker: "none",
        blockerNote: "",
        fields: [],
      };
    },
    async startApplication() {
      return { runId: "run" };
    },
    async getRun() {
      return { runId: "run", status: "RUNNING" };
    },
    async cancelRun() {},
  };
  const command = parseCommand(`jobs ${text}`);
  if (command.type !== "jobs") throw new Error(text);
  const found = await findRankedListings({
    store,
    ranker: new RuleRanker(),
    tinyfish: hits.length > 0 ? tinyfish : null,
    query: {
      role: command.role,
      location: command.location,
      type: command.opportunityType,
      country: command.country,
      level: command.level,
      remoteOnly: command.remoteOnly,
      company: command.company,
      programme: command.programme,
    },
    student: signalsFromProfile(null),
    now: NOW,
  });
  store.close();
  return { found, searches, command };
}

describe("precise search", () => {
  it("parses a role, a type, a city, and a company out of a short ask", () => {
    expect(parseSearchText("frontend internship Lagos")).toMatchObject({
      role: "frontend",
      type: "internship",
      location: "Lagos",
      country: "NG",
    });
    expect(parseSearchText("data analyst remote")).toMatchObject({
      role: "data analyst",
      location: "remote",
      remoteOnly: true,
    });
    expect(parseSearchText("Paystack jobs")).toMatchObject({
      company: "Paystack",
      type: "job",
      role: "",
    });
  });

  it("keeps a Lagos frontend internship and drops other roles, cities, and job types", async () => {
    const { found } = await search("frontend internship Lagos");
    expect(found.ranked.map((hit) => hit.listing.title)).toEqual(["Frontend Intern"]);
    expect(found.ranked[0]?.listing.organisation).toBe("Paystack");
    expect(found.miss).toBeNull();
  });

  it("keeps a remote data analyst and drops engineers and onsite analysts", async () => {
    const { found } = await search("data analyst remote");
    expect(found.ranked.map((hit) => hit.listing.title)).toEqual(["Data Analyst"]);
    expect(found.ranked.every((hit) => hit.listing.remote === "remote")).toBe(true);
  });

  it("keeps Paystack jobs and drops other companies and Paystack internships", async () => {
    const { found } = await search("Paystack jobs");
    expect(found.ranked.map((hit) => hit.listing.organisation)).toEqual(["Paystack"]);
    expect(found.ranked.map((hit) => hit.listing.title)).toEqual(["Backend Engineer"]);
    expect(found.ranked.some((hit) => hit.listing.type === "internship")).toBe(false);
  });

  it("ranks an exact title ahead of a looser title and drops a description-only mention", () => {
    const ranker = new RuleRanker();
    const hits = ranker.rank({
      student: signalsFromProfile(null),
      now: NOW,
      limit: 10,
      query: {
        role: "data analyst",
        location: "",
        type: null,
        country: null,
        level: null,
        remoteOnly: false,
        company: "",
        programme: null,
      },
      listings: [
        row({
          sourceId: "ashby:notion",
          externalId: "ops",
          title: "Operations associate",
          organisation: "Notion",
          url: "https://jobs.ashbyhq.com/notion/ops",
          locationText: "Remote",
          workplace: "remote",
          description: "The team once hired a data analyst. Bachelor degree.",
        }),
        row({
          sourceId: "ashby:notion",
          externalId: "senior",
          title: "Junior Data Analyst",
          organisation: "Notion",
          url: "https://jobs.ashbyhq.com/notion/junior-analyst",
          locationText: "Remote",
          workplace: "remote",
          description: "Junior data analyst. Bachelor degree.",
        }),
        row({
          sourceId: "ashby:notion",
          externalId: "exact",
          title: "Data Analyst",
          organisation: "Notion",
          url: "https://jobs.ashbyhq.com/notion/exact-analyst",
          locationText: "Remote",
          workplace: "remote",
          description: "Data analyst. Bachelor degree.",
        }),
      ],
    });
    expect(hits.map((hit) => hit.listing.title)).toEqual(["Data Analyst", "Junior Data Analyst"]);
    expect(hits[0]?.score).toBeGreaterThan(hits[1]?.score ?? 0);
  });

  it("asks TinyFish for the same terms and drops live hits that miss the role or the city", async () => {
    const { found, searches } = await search("frontend internship Lagos", [
      {
        title: "Data Analyst",
        siteName: "Notion",
        url: "https://jobs.ashbyhq.com/notion/live-analyst",
        snippet: "Data analyst in Lagos",
      },
      {
        title: "Ward nurse",
        siteName: "Kuda",
        url: "https://apply.workable.com/j/live-nurse",
        snippet: "Nurse internship in Lagos",
      },
      {
        title: "React intern",
        siteName: "Acme",
        url: "https://boards.greenhouse.io/acme/jobs/live-react",
        snippet: "Frontend internship in London",
      },
      {
        title: "Frontend intern",
        siteName: "Acme",
        url: "https://boards.greenhouse.io/acme/jobs/live-frontend",
        snippet: "Frontend internship in Lagos",
      },
    ]);
    expect(searches).toEqual(["frontend internship Lagos"]);
    expect(buildStudentSearch({
      role: "frontend",
      location: "Lagos",
      type: "internship",
      country: "NG",
      level: null,
      remoteOnly: false,
      company: "",
      programme: null,
    }).query).not.toMatch(/EMEA|OND/);
    const titles = found.ranked.map((hit) => hit.listing.title);
    expect(titles).toContain("Frontend Intern");
    expect(titles).toContain("Frontend intern");
    expect(titles).not.toContain("Data Analyst");
    expect(titles).not.toContain("Ward nurse");
    expect(titles).not.toContain("React intern");
  });

  it("says when a city has no match and offers remote", async () => {
    const { found } = await search("dentist internship Lagos");
    expect(found.ranked).toEqual([]);
    expect(found.miss?.toLowerCase()).toContain("nothing in the catalog");
    expect(found.miss).toContain("Lagos");
    expect(found.miss?.toLowerCase()).toContain("want remote");
  });
});
