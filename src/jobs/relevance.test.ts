import { describe, expect, it } from "vitest";

import { toCatalogListing } from "../opportunities/normalize.js";
import { signalsFromProfile } from "../opportunities/student.js";
import type { OpportunityQuery } from "../opportunities/types.js";
import { posting } from "../sources/posting.js";
import { RuleRanker } from "../rank/rule-ranker.js";
import { unaskedTitleIssue } from "./constraints.js";

const NOW = Date.UTC(2026, 9, 15);

describe("title relevance", () => {
  it("ranks a language-specific support role below a title match", () => {
    expect(unaskedTitleIssue("Japanese and Mandarin Customer Support Intern", "")).toBe("language");
    expect(unaskedTitleIssue("Software Engineering Intern", "software engineer")).toBeNull();
    const ranker = new RuleRanker();
    const query: OpportunityQuery = {
      role: "",
      location: "London",
      type: "internship",
      country: "GB",
      level: null,
      remoteOnly: false,
      company: "Bloomberg",
      programme: null,
    };
    const ranked = ranker.rank({
      student: signalsFromProfile(null),
      now: NOW,
      limit: 5,
      query,
      listings: [
        listing("Japanese and Mandarin Customer Support Intern", "desk"),
        listing("Markets Summer Analyst Internship", "markets"),
      ],
    });
    expect(ranked[0]?.listing.externalId).toBe("markets");
    expect(ranked.map((hit) => hit.listing.externalId)).toContain("desk");
  });
});

function listing(title: string, id: string) {
  return toCatalogListing(
    posting({
      sourceId: "greenhouse:bloomberg",
      externalId: id,
      title,
      organisation: "Bloomberg",
      url: `https://boards.greenhouse.io/bloomberg/jobs/${id}`,
      locationText: "London, United Kingdom",
      description: "Internship.",
      postedAt: NOW - 5 * 86_400_000,
    }),
    NOW,
  );
}
