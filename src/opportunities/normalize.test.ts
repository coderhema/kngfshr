import { describe, expect, it } from "vitest";

import { posting } from "../sources/posting.js";
import { toCatalogListing } from "./normalize.js";

const NOW = Date.UTC(2026, 9, 13);

function listing(input: Parameters<typeof posting>[0]) {
  return toCatalogListing(posting(input), NOW);
}

describe("toCatalogListing", () => {
  it("keeps student roles in Nigeria, Japan, and Australia", () => {
    const lagos = listing({
      sourceId: "workable:kuda",
      externalId: "1",
      title: "Finance intern",
      organisation: "Kuda",
      url: "https://apply.workable.com/j/1",
      locationText: "Lagos, Nigeria",
      employmentType: "Internship",
    });
    expect(lagos.studentEligible).toBe(true);
    expect(lagos.country).toBe("NG");
    expect(lagos.type).toBe("internship");

    const tokyo = listing({
      sourceId: "ashby:notion",
      externalId: "2",
      title: "Support associate",
      organisation: "Notion",
      url: "https://jobs.ashbyhq.com/notion/2",
      locationText: "Tokyo",
      description: "Visa sponsorship is available for this role.",
    });
    expect(tokyo.country).toBe("JP");
    expect(tokyo.visa).toBe("yes");
    expect(tokyo.studentEligible).toBe(true);

    const sydney = listing({
      sourceId: "greenhouse:gitlab",
      externalId: "3",
      title: "Office coordinator",
      organisation: "GitLab",
      url: "https://boards.greenhouse.io/gitlab/jobs/3",
      locationText: "Sydney, Australia",
    });
    expect(sydney.studentEligible).toBe(true);
  });

  it("keeps Nigerian and African board posts even when the city is missing", () => {
    const board = listing({
      sourceId: "board:jobberman",
      externalId: "https://www.jobberman.com/jobs/4",
      title: "Graduate programme",
      organisation: "Jobberman",
      url: "https://www.jobberman.com/jobs/4",
      audienceHint: "nigeria-board",
    });
    expect(board.studentEligible).toBe(true);
    expect(board.type).toBe("opportunity");
  });

  it("hides senior and postgraduate-only roles from the student audience", () => {
    const senior = listing({
      sourceId: "workable:kuda",
      externalId: "5",
      title: "Data Analyst",
      organisation: "Kuda",
      url: "https://apply.workable.com/j/5",
      locationText: "Lagos, Nigeria",
      experienceText: "Mid-Senior level",
    });
    expect(senior.studentEligible).toBe(false);

    const phd = listing({
      sourceId: "lever:spotify",
      externalId: "6",
      title: "Researcher",
      organisation: "Spotify",
      url: "https://jobs.lever.co/spotify/6",
      locationText: "London",
      description: "PhD required.",
    });
    expect(phd.studentEligible).toBe(false);

    const masters = listing({
      sourceId: "ashby:openai",
      externalId: "ms",
      title: "Research intern",
      organisation: "OpenAI",
      url: "https://jobs.ashbyhq.com/openai/ms",
      locationText: "San Francisco",
      description: "Master's degree required.",
    });
    expect(masters.studentEligible).toBe(true);
    expect(masters.educationLevels).toContain("masters");

    const school = listing({
      sourceId: "greenhouse:stripe",
      externalId: "hs",
      title: "Finance intern",
      organisation: "Stripe",
      url: "https://boards.greenhouse.io/stripe/jobs/hs",
      locationText: "Singapore",
      employmentType: "Internship",
    });
    expect(school.educationLevels).toContain("high_school");
    expect(school.educationLevels).toContain("bootcamp");

    const europe = listing({
      sourceId: "board:gradcracker",
      externalId: "eu",
      title: "Software intern",
      organisation: "Gradcracker",
      url: "https://www.gradcracker.com/search/internships/software-intern-london",
      audienceHint: "emea-board",
    });
    expect(europe.studentEligible).toBe(true);
  });

  it("reads a named deadline and marks a past one inactive", () => {
    const open = listing({
      sourceId: "board:ofa",
      externalId: "7",
      title: "Fellowship",
      organisation: "Opportunities for Africans",
      url: "https://www.opportunitiesforafricans.com/7",
      deadlineText: "12 November 2026",
      audienceHint: "africa-opportunity",
    });
    expect(open.deadlineAt).toBe(Date.UTC(2026, 10, 12));
    expect(open.active).toBe(true);
    expect(open.type).toBe("opportunity");

    const closed = listing({
      sourceId: "board:ofa",
      externalId: "8",
      title: "Fellowship",
      organisation: "Opportunities for Africans",
      url: "https://www.opportunitiesforafricans.com/8",
      deadlineText: "2020-01-02",
      audienceHint: "africa-opportunity",
    });
    expect(closed.active).toBe(false);
  });
});
