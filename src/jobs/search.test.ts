import { describe, expect, it } from "vitest";

import { buildJobSearch, buildStudentSearch, canonicalApplyUrl, countryCodeFor, isApplyUrl, selectListings } from "./search.js";

describe("buildJobSearch", () => {
  it("puts a known city in the query and sends its country code separately", () => {
    expect(buildJobSearch("nurse", "Lagos")).toMatchObject({
      query: "nurse job openings hiring Lagos",
      countryCode: "NG",
    });
    expect(buildJobSearch("nurse", "Lagos").purpose).toContain("nurse");
    expect(countryCodeFor("remote")).toBeUndefined();
    expect(countryCodeFor("Berlin")).toBe("DE");
    expect(buildJobSearch("analyst", "remote").countryCode).toBeUndefined();
  });
});

describe("selectListings", () => {
  it("prefers job boards, drops social hosts, and keeps rank order", () => {
    const selected = selectListings(
      [
        { title: "Thread", siteName: "reddit", url: "https://reddit.com/r/jobs/1", snippet: "talk" },
        { title: "Campus blog", siteName: "example.com", url: "https://example.com/nurse", snippet: "a post" },
        { title: "Ward nurse", siteName: "greenhouse", url: "https://boards.greenhouse.io/acme/jobs/9", snippet: "Apply now" },
        { title: "Ward nurse", siteName: "greenhouse", url: "https://boards.greenhouse.io/acme/jobs/9", snippet: "dup" },
      ],
      5,
    );
    expect(selected.map((item) => item.url)).toEqual([
      "https://boards.greenhouse.io/acme/jobs/9",
      "https://example.com/nurse",
    ]);
    expect(canonicalApplyUrl("https://www.example.com/nurse/?utm_source=wa#apply")).toBe("https://example.com/nurse");
    expect(isApplyUrl("https://example.com/jobs")).toBe(false);
    expect(isApplyUrl("https://facebook.com/jobs/1")).toBe(false);
    expect(isApplyUrl("https://boards.greenhouse.io/acme/jobs/9")).toBe(true);
    expect(isApplyUrl("https://www.indeed.com/q-internships-for-international-students-jobs.html")).toBe(false);
    expect(isApplyUrl("https://ng.indeed.com/jobs?q=frontend&l=Lagos")).toBe(false);
    expect(isApplyUrl("https://www.indeed.com/viewjob?jk=abc123")).toBe(true);
    expect(isApplyUrl("https://www.linkedin.com/jobs/search/?keywords=frontend")).toBe(false);
    expect(isApplyUrl("https://www.linkedin.com/jobs/view/react-developer-123")).toBe(true);
    expect(isApplyUrl("https://www.google.com/search?q=frontend+jobs+lagos")).toBe(false);
    expect(isApplyUrl("https://www.google.com/url?q=https://boards.greenhouse.io/acme/jobs/9")).toBe(false);
    expect(isApplyUrl("https://www.jobberman.com/listings/ward-nurse")).toBe(true);
  });

  it("drops the board copy when the ATS already has the same title and company", () => {
    const selected = selectListings(
      [
        {
          title: "Ward  nurse",
          siteName: " Kuda ",
          url: "https://www.jobberman.com/listings/ward-nurse",
          snippet: "board copy",
        },
        {
          title: "ward nurse",
          siteName: "kuda",
          url: "https://boards.greenhouse.io/kuda/jobs/9",
          snippet: "ats copy",
        },
      ],
      5,
    );
    expect(selected.map((item) => item.url)).toEqual(["https://boards.greenhouse.io/kuda/jobs/9"]);
  });
});

describe("buildStudentSearch", () => {
  it("asks for a direct apply link an OND to BSc student in EMEA can open", () => {
    const request = buildStudentSearch({
      role: "nurse",
      location: "Lagos",
      type: "internship",
      country: "NG",
      level: "bsc",
      remoteOnly: false,
      company: "",
      programme: null,
    });
    expect(request.query).toBe("nurse internship bsc Lagos");
    expect(request.query).not.toMatch(/EMEA|OND HND/);
    expect(request.countryCode).toBe("NG");
    expect(request.purpose.toLowerCase()).toContain("apply");
    expect(request.purpose.toLowerCase()).toContain("unrelated");
  });
});
