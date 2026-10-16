import { describe, expect, it } from "vitest";

import { buildStudentSearch, canonicalApplyUrl, countryCodeFor, isApplyUrl, isJobPosting, isListingLink, selectListings } from "./search.js";

describe("countryCodeFor", () => {
  it("reads a city's country and leaves remote unplaced", () => {
    expect(countryCodeFor("Lagos")).toBe("NG");
    expect(countryCodeFor("Berlin")).toBe("DE");
    expect(countryCodeFor("remote")).toBeUndefined();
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
    expect(selected.map((item) => item.url)).toEqual(["https://boards.greenhouse.io/acme/jobs/9"]);
    expect(isJobPosting({ url: "https://example.com/nurse", title: "Campus blog", snippet: "a post" })).toBe(false);
    expect(isJobPosting({ url: "https://ring.com/all-locations", title: "All Locations Dashboard", snippet: "Apply now" })).toBe(
      false,
    );
    expect(isJobPosting({ url: "https://georgiawildlife.com/licenses", title: "Licenses", snippet: "apply for a license" })).toBe(
      false,
    );
    expect(isJobPosting({ url: "https://pilotflyingj.com/locations", title: "Locations", snippet: "store locator" })).toBe(false);
    expect(
      isJobPosting({
        url: "https://higher.gs.com/roles/data-analytics-intern",
        title: "Data Analytics Intern",
        snippet: "Internship. Apply now.",
      }),
    ).toBe(true);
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
    expect(
      isJobPosting({
        url: "https://bloomberg.avature.net/careers/JobDetail/2027-Bloomberg-Customer-Support-Language-Speakers/45256",
        title: "2027 Bloomberg Customer Support - Language Speakers",
        snippet: "London, United Kingdom",
      }),
    ).toBe(true);
    expect(
      isListingLink("https://bloomberg.avature.net/careers/JobDetail/2027-Bloomberg-Customer-Support-Language-Speakers/45256"),
    ).toBe(true);
    expect(isApplyUrl("https://bloomberg.avature.net/careers/SearchJobs?search=internship")).toBe(false);
    expect(isApplyUrl("https://www.google.com/url?q=https://boards.greenhouse.io/acme/jobs/9")).toBe(false);
    expect(isApplyUrl("https://www.jobberman.com/listings/ward-nurse")).toBe(true);
    expect(
      isJobPosting({
        url: "https://stripe.com/careers/listing/software-engineer-early-career-immediate-start/8212508",
        title: "Software Engineer, Early Career — Immediate Start",
      }),
    ).toBe(true);
    expect(isJobPosting({ url: "https://careers.cisco.com/global/en/early-careers", title: "Early Careers" })).toBe(false);
    expect(
      isJobPosting({
        url: "https://www.metacareers.com/profile/job_details/1981788412485869",
        title: "Software Engineer, Product",
      }),
    ).toBe(true);
    expect(isJobPosting({ url: "https://www.metacareers.com/jobs", title: "Jobs" })).toBe(false);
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

  it("prefers Goldman Sachs' own careers site over another copy of the same opening", () => {
    const selected = selectListings(
      [
        {
          title: "Data Analytics Intern",
          siteName: "Goldman Sachs",
          url: "https://boards.greenhouse.io/gs/jobs/data",
          snippet: "Internship. Apply now.",
        },
        {
          title: "Data Analytics Intern",
          siteName: "Goldman Sachs",
          url: "https://higher.gs.com/roles/data-analytics-intern",
          snippet: "Internship. Apply now.",
        },
      ],
      5,
      "Goldman Sachs",
    );
    expect(selected.map((item) => item.url)).toEqual(["https://higher.gs.com/roles/data-analytics-intern"]);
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
