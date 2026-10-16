import { describe, expect, it } from "vitest";

import type { CatalogListing } from "../opportunities/types.js";
import { roleRelevance } from "./constraints.js";
import { dropSummary, searchQuality, sourceSummary } from "./search-quality.js";

describe("search quality", () => {
  it("prints recent, valid, and relevant shares plus source errors", () => {
    const now = Date.UTC(2026, 9, 15);
    const quality = searchQuality(
      [
        row("Software Engineer", "https://boards.greenhouse.io/stripe/jobs/1", now - 86_400_000),
        row("Account Executive", "https://example.com/about", null),
      ],
      "software engineer",
      now,
    );
    expect(quality.recent).toBe("100%");
    expect(quality.valid).toBe("50%");
    expect(quality.relevant).toBe("50%");
    expect(roleRelevance("2027 Data & AI Program - Summer Internship", "", "data scientist")).toBe(2);
    expect(
      searchQuality(
        [row("2027 Data & AI Program - Summer Internship", "https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/900", now)],
        "data scientist",
        now,
      ).relevant,
    ).toBe("100%");
    expect(searchQuality([], "", now).relevant).toBe("n/a");
    expect(
      sourceSummary([
        { source: "greenhouse", url: "https://boards-api.greenhouse.io/v1/boards/stripe/jobs", status: 200, outcome: "ok", hits: 4 },
        { source: "lever", url: "https://api.lever.co/v0/postings/stripe", status: 404, outcome: "empty", hits: 0 },
      ]),
    ).toBe("sources: greenhouse hits=4 err=0; lever hits=0 err=1 status=404");
    expect(dropSummary({ company: 0, location: 1, stage: 2, relevance: 3, recency: 4, link: 5 })).toContain("relevance=3");
  });
});

function row(title: string, url: string, postedAt: number | null): CatalogListing {
  return {
    id: title,
    sourceId: "greenhouse:stripe",
    externalId: title,
    title,
    organisation: "Stripe",
    url,
    type: "job",
    field: "",
    skills: [],
    country: "",
    city: "",
    remote: "unknown",
    visa: "unknown",
    international: "unknown",
    educationLevels: [],
    finalYearOnly: false,
    studentEligible: true,
    deadlineAt: null,
    postedAt,
    commitment: "",
    summary: "",
    snippet: title,
    active: true,
    fetchedAt: 0,
  };
}
