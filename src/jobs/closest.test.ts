import { describe, expect, it } from "vitest";

import type { OpportunityQuery, RankedHit } from "../opportunities/types.js";
import { cleanRole, liveHitReason, roleRelevance } from "./constraints.js";
import { linkedInSearchUrl } from "./linkedin.js";
import { closestHits, closestQueries } from "./student-search.js";

const BASE: OpportunityQuery = {
  role: "",
  location: "",
  type: null,
  country: null,
  level: null,
  remoteOnly: false,
  company: "",
  programme: null,
};

function hit(title: string): RankedHit {
  return { listing: { title }, reasons: [] } as unknown as RankedHit;
}

describe("common searches that used to come back empty", () => {
  it("reads frontend developer as the same work as frontend engineer and React developer", () => {
    expect(roleRelevance("Frontend Software Engineering Intern 2027", "", "frontend developer")).toBeGreaterThan(0);
    expect(roleRelevance("Frontend Engineer / Intern (React Stack)", "", "frontend developer")).toBeGreaterThan(0);
    expect(roleRelevance("React Developer", "", "frontend developer")).toBeGreaterThan(0);
    expect(roleRelevance("Backend Engineer", "", "frontend developer")).toBe(0);
    expect(roleRelevance("Mobile App Developer", "", "frontend developer")).toBe(0);
  });

  it("drops employment words from the role", () => {
    expect(cleanRole("data analyst full")).toBe("data analyst");
    expect(cleanRole("full-time data analyst")).toBe("data analyst");
    expect(cleanRole("full stack developer")).toBe("full stack developer");
    expect(roleRelevance("Data Analyst Intern", "", "data analyst full")).toBeGreaterThan(0);
  });

  it("asks LinkedIn for remote roles and keeps them as remote", () => {
    expect(linkedInSearchUrl({ keywords: "data analyst internship", location: "", now: 0, internship: true, remote: true })).toContain("f_WT=2");
    expect(linkedInSearchUrl({ keywords: "data analyst", location: "Lagos", now: 0 })).not.toContain("f_WT");
    const remote = { ...BASE, role: "data analyst", type: "internship" as const, remoteOnly: true, location: "remote" };
    expect(liveHitReason({ title: "Data Analyst, Intern", snippet: "New York, NY. Remote", siteName: "Stripe" }, remote)).toBeNull();
  });

  it("offers entry-level roles, clearly labelled, when no internship is open", () => {
    const [closest] = closestQueries({ ...BASE, role: "data analyst", type: "internship", remoteOnly: true, location: "remote" });
    expect(closest?.query.type).toBeNull();
    expect(closest?.query.remoteOnly).toBe(true);
    expect(closest?.note).toContain("No open data analyst internships remote right now");
    expect(closest?.note).toContain("(not internships)");
    expect(closestQueries({ ...BASE, role: "data analyst", location: "Lagos" })).toEqual([]);
    expect(closestQueries({ ...BASE, role: "", type: "internship" })).toEqual([]);
  });

  it("leaves senior titles out of the closest matches and puts junior ones first", () => {
    const titles = closestHits([hit("Senior Data Analyst"), hit("Data Analyst"), hit("Junior Data Analyst"), hit("Staff Data Analyst")], "data analyst").map(
      (item) => item.listing.title,
    );
    expect(titles).toEqual(["Junior Data Analyst", "Data Analyst"]);
    expect(closestHits([hit("Product Manager")], "product manager")).toHaveLength(1);
  });
});
