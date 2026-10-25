import { describe, expect, it } from "vitest";

import { toCatalogListing } from "../opportunities/normalize.js";
import { signalsFromProfile } from "../opportunities/student.js";
import type { OpportunityQuery, StudentSignals } from "../opportunities/types.js";
import { posting } from "../sources/posting.js";
import type { Profile } from "../types.js";
import { RuleRanker } from "./rule-ranker.js";

const NOW = Date.UTC(2026, 9, 13);
const ranker = new RuleRanker();

function listing(input: Parameters<typeof posting>[0]) {
  return toCatalogListing(posting(input), NOW);
}

function student(overrides: Partial<Profile> = {}): StudentSignals {
  return signalsFromProfile({
    userJid: "15550002222@s.whatsapp.net",
    name: "Ada Lovelace",
    email: "ada@university.edu",
    phone: "+2348012345678",
    cvUrl: "https://example.com/ada.pdf",
    skills: "python",
    education: "bsc",
    studyYear: null,
    field: "software",
    basedCountry: "NG",
    nationality: "NG",
    workAuth: "unknown",
    wantsRemote: null,
    experience: "",
    cvToken: "",
    cvFileName: "",
    cvMime: "",
    updatedAt: NOW,
    ...overrides,
  });
}

function query(overrides: Partial<OpportunityQuery> = {}): OpportunityQuery {
  return {
    role: "",
    location: "",
    type: null,
    country: null,
    level: null,
    remoteOnly: false,
    company: "",
    programme: null,
    ...overrides,
  };
}

describe("RuleRanker", () => {
  it("scores overlapping skills and field above an unrelated local role", () => {
    const hits = ranker.rank({
      student: student(),
      now: NOW,
      limit: 5,
      query: query({ role: "python" }),
      listings: [
        listing({
          sourceId: "workable:kuda",
          externalId: "desk",
          title: "Reception",
          organisation: "Kuda",
          url: "https://apply.workable.com/j/desk",
          locationText: "Lagos, Nigeria",
        }),
        listing({
          sourceId: "greenhouse:gitlab",
          externalId: "py",
          title: "Python intern",
          organisation: "GitLab",
          url: "https://boards.greenhouse.io/gitlab/jobs/py",
          locationText: "Lagos, Nigeria",
          department: "Engineering",
          description: "Python and sql. Internship for undergraduates.",
        }),
      ],
    });
    expect(hits.map((hit) => hit.listing.title)).toEqual(["Python intern"]);
    expect(hits[0]?.score).toBeGreaterThan(0);
    const reasonText = hits.flatMap((hit) => hit.reasons).join(" ");
    expect(reasonText).not.toContain("ada@university.edu");
    expect(reasonText).not.toContain("needs_sponsorship");
  });

  it("drops an onsite role that explicitly will not sponsor", () => {
    const blocked = listing({
      sourceId: "lever:spotify",
      externalId: "london",
      title: "Analyst",
      organisation: "Spotify",
      url: "https://jobs.lever.co/spotify/london",
      locationText: "London",
      description: "Citizens only. No sponsorship.",
    });
    const open = listing({
      sourceId: "lever:spotify",
      externalId: "open",
      title: "Analyst",
      organisation: "Spotify",
      url: "https://jobs.lever.co/spotify/open",
      locationText: "London",
      description: "Visa sponsorship is available.",
    });
    const hits = ranker.rank({
      student: student({ workAuth: "needs_sponsorship" }),
      now: NOW,
      limit: 5,
      query: query({ role: "analyst" }),
      listings: [blocked, open],
    });
    expect(hits.map((hit) => hit.listing.externalId)).toEqual(["open"]);
    expect(hits[0]?.reasons).toContain("Visa sponsorship");
  });

  it("applies type, level, country, and year filters", () => {
    const ond = listing({
      sourceId: "board:jobberman",
      externalId: "ond",
      title: "Technician",
      organisation: "Jobberman",
      url: "https://www.jobberman.com/jobs/ond",
      locationText: "Lagos",
      educationText: "OND",
      audienceHint: "nigeria-board",
    });
    const intern = listing({
      sourceId: "greenhouse:gitlab",
      externalId: "intern",
      title: "Software intern",
      organisation: "GitLab",
      url: "https://boards.greenhouse.io/gitlab/jobs/intern",
      locationText: "Lagos",
      description: "Internship.",
    });
    const finalYear = listing({
      sourceId: "board:jobberman",
      externalId: "final",
      title: "Summer analyst",
      organisation: "Jobberman",
      url: "https://www.jobberman.com/jobs/final",
      locationText: "Lagos",
      description: "Final-year students.",
      audienceHint: "nigeria-board",
    });
    const remoteUs = listing({
      sourceId: "ashby:notion",
      externalId: "us",
      title: "Support associate",
      organisation: "Notion",
      url: "https://jobs.ashbyhq.com/notion/us",
      locationText: "Remote, New York",
    });

    expect(
      ranker.rank({
        student: student(),
        now: NOW,
        limit: 5,
        query: query({ level: "bsc" }),
        listings: [ond],
      }),
    ).toEqual([]);

    expect(
      ranker.rank({
        student: student(),
        now: NOW,
        limit: 5,
        query: query({ type: "job" }),
        listings: [intern],
      }),
    ).toEqual([]);

    const remoteOnly = ranker.rank({
      student: student(),
      now: NOW,
      limit: 5,
      query: query({ country: "NG" }),
      listings: [intern, remoteUs],
    });
    expect(remoteOnly.map((hit) => hit.listing.externalId)).toEqual(["intern"]);

    const remoteAnywhere = listing({
      sourceId: "ashby:notion",
      externalId: "anywhere",
      title: "Support intern",
      organisation: "Notion",
      url: "https://jobs.ashbyhq.com/notion/anywhere",
      locationText: "Remote",
      workplace: "remote",
      description: "Internship.",
    });
    expect(
      ranker.rank({
        student: student(),
        now: NOW,
        limit: 5,
        query: query({ country: "NG" }),
        listings: [remoteAnywhere],
      }),
    ).toEqual([]);

    expect(
      ranker.rank({
        student: student({ studyYear: 1 }),
        now: NOW,
        limit: 5,
        query: query(),
        listings: [finalYear],
      }),
    ).toEqual([]);
    expect(
      ranker.rank({
        student: student({ education: "fresh_grad", studyYear: 1 }),
        now: NOW,
        limit: 5,
        query: query(),
        listings: [finalYear],
      }),
    ).toHaveLength(1);
  });

  it("raises the score when experience mentions the role and skills do not", () => {
    const role = listing({
      sourceId: "greenhouse:gitlab",
      externalId: "py",
      title: "Python intern",
      organisation: "GitLab",
      url: "https://boards.greenhouse.io/gitlab/jobs/py",
      locationText: "Lagos, Nigeria",
      description: "Internship for undergraduates.",
    });
    const empty = ranker.rank({
      student: student({ skills: "", field: "", experience: "" }),
      now: NOW,
      limit: 1,
      query: query({ role: "intern" }),
      listings: [role],
    });
    const withExperience = ranker.rank({
      student: student({ skills: "", field: "", experience: "python" }),
      now: NOW,
      limit: 1,
      query: query({ role: "intern" }),
      listings: [role],
    });
    expect(withExperience[0]?.score).toBeGreaterThan(empty[0]?.score ?? 0);
  });

  it("keeps a Lagos frontend role and drops a remote search-style internships page", () => {
    const react = listing({
      sourceId: "greenhouse:acme",
      externalId: "react",
      title: "React developer",
      organisation: "Acme",
      url: "https://boards.greenhouse.io/acme/jobs/react",
      locationText: "Lagos, Nigeria",
      description: "Frontend role. Entry-level. Bachelor degree.",
    });
    const nurse = listing({
      sourceId: "workable:kuda",
      externalId: "nurse",
      title: "Ward nurse",
      organisation: "Kuda",
      url: "https://apply.workable.com/j/nurse",
      locationText: "Lagos, Nigeria",
      description: "Entry-level ward nurse. Bachelor degree.",
    });
    const remotePage = listing({
      sourceId: "tinyfish:discovery",
      externalId: "indeed",
      title: "Internships for international students",
      organisation: "Indeed",
      url: "https://www.indeed.com/q-internships-for-international-students-jobs.html",
      locationText: "Remote",
      workplace: "remote",
      description: "Entry-level. Open to international applicants.",
    });
    const remoteReact = listing({
      sourceId: "ashby:notion",
      externalId: "remote-react",
      title: "React developer",
      organisation: "Notion",
      url: "https://jobs.ashbyhq.com/notion/react",
      locationText: "Remote",
      workplace: "remote",
      description: "Frontend. Open to international applicants.",
    });
    const hits = ranker.rank({
      student: student(),
      now: NOW,
      limit: 5,
      query: query({ role: "Opportunities for frontend", location: "Lagos", country: "NG" }),
      listings: [remotePage, nurse, remoteReact, react],
    });
    expect(hits.map((hit) => hit.listing.externalId)).toEqual(["react"]);
  });

  it("puts a fresher posting first only when the relevance score is tied", () => {
    const shared = {
      title: "Data Analyst",
      locationText: "Lagos, Nigeria",
      description: "Data analyst. Bachelor degree.",
    };
    const hits = ranker.rank({
      student: student({ field: "data" }),
      now: NOW,
      limit: 10,
      query: query({ role: "data analyst" }),
      listings: [
        listing({
          ...shared,
          sourceId: "workable:kuda",
          externalId: "old",
          organisation: "Kuda",
          url: "https://apply.workable.com/j/old",
          postedAt: Date.UTC(2026, 9, 1),
        }),
        listing({
          ...shared,
          sourceId: "ashby:acme",
          externalId: "fresh",
          organisation: "Acme",
          url: "https://jobs.ashbyhq.com/acme/fresh",
          postedAt: Date.UTC(2026, 9, 12),
        }),
        listing({
          ...shared,
          sourceId: "greenhouse:notion",
          externalId: "undated",
          organisation: "Notion",
          url: "https://boards.greenhouse.io/notion/jobs/undated",
          postedAt: null,
        }),
        listing({
          sourceId: "lever:spotify",
          externalId: "junior",
          title: "Junior Data Analyst",
          organisation: "Spotify",
          url: "https://jobs.lever.co/spotify/junior",
          locationText: "Lagos, Nigeria",
          description: "Junior data analyst. Bachelor degree.",
          postedAt: Date.UTC(2026, 9, 13),
        }),
        listing({
          sourceId: "workable:kuda",
          externalId: "padding",
          title: "Finance associate",
          organisation: "Kuda",
          url: "https://apply.workable.com/j/padding",
          locationText: "Lagos, Nigeria",
          description: "The team sits near a data analyst. Bachelor degree.",
          postedAt: Date.UTC(2026, 9, 13),
        }),
      ],
    });
    expect(hits.map((hit) => hit.listing.externalId)).toEqual(["fresh", "old", "undated", "junior"]);
  });

  it("keeps same-country listings with no city for a city search, and puts fillable boards over account walls", () => {
    const hits = ranker.rank({
      student: student(),
      now: NOW,
      limit: 5,
      query: query({ role: "analyst", location: "Lagos" }),
      listings: [
        listing({
          sourceId: "workday:acme",
          externalId: "wd",
          title: "Data analyst intern",
          organisation: "Acme",
          url: "https://acme.wd3.myworkdayjobs.com/careers/job/1",
          locationText: "Lagos, Nigeria",
          description: "Internship for undergraduates. Excel and sql.",
        }),
        listing({
          sourceId: "greenhouse:kuda",
          externalId: "gh",
          title: "Data analyst intern",
          organisation: "Kuda",
          url: "https://boards.greenhouse.io/kuda/jobs/1",
          locationText: "Lagos, Nigeria",
          description: "Internship for undergraduates. Excel and sql.",
        }),
        listing({
          sourceId: "board:jobberman",
          externalId: "jb",
          title: "Data analyst intern",
          organisation: "Jobberman",
          url: "https://www.jobberman.com/listings/data-analyst-intern-x",
          locationText: "Nigeria",
          description: "Internship for undergraduates. Excel and sql.",
        }),
        listing({
          sourceId: "lever:far",
          externalId: "far",
          title: "Data analyst intern",
          organisation: "Far",
          url: "https://jobs.lever.co/far/1",
          locationText: "Nairobi, Kenya",
          description: "Internship for undergraduates. Excel and sql.",
        }),
      ],
    });
    const orgs = hits.map((hit) => hit.listing.organisation);
    expect(orgs).toContain("Jobberman");
    expect(orgs).not.toContain("Far");
    expect(orgs.indexOf("Kuda")).toBeLessThan(orgs.indexOf("Acme"));
  });
});
