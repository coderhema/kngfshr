import { describe, expect, it } from "vitest";

import { parseSearchText, roleRelevance, textMatchesPlace } from "./constraints.js";
import { parsePayAsk, payFit, applyPayAsk } from "./pay.js";
import { buildStudentSearch } from "./search.js";
import { extractSlots, type Slots } from "./slots.js";

type Expected = Partial<Pick<Slots, "role" | "company" | "location" | "country" | "workplace" | "stage" | "anyPlace" | "anyStage" | "anyRole">>;

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
  );
}

describe("extractSlots", () => {
  it("reads the spec example in every word order", () => {
    const parts = ["a SWE role", "in UK", "from KPMG", "for internship"];
    const orders = permutations(parts);
    expect(orders).toHaveLength(24);
    for (const order of orders) {
      const slots = extractSlots(`I want ${order.join(" ")}`);
      expect(slots, order.join(" ")).toMatchObject({
        role: "software engineer",
        location: "UK",
        country: "GB",
        company: "KPMG",
        stage: "internship",
      });
    }
  });

  it("reads bare slots in every order without connecting words", () => {
    for (const order of permutations(["SWE", "UK", "KPMG", "internship", "remote"])) {
      const slots = extractSlots(order.join(" "));
      expect(slots, order.join(" ")).toMatchObject({
        role: "software engineer",
        country: "GB",
        company: "KPMG",
        stage: "internship",
        workplace: "remote",
      });
    }
  });

  const cases: ReadonlyArray<readonly [string, Expected]> = [
    ["SWE", { role: "software engineer", company: "", stage: null }],
    ["SWE job", { role: "software engineer", company: "", stage: "job" }],
    ["SDE intern", { role: "software engineer", stage: "internship" }],
    ["PM internship London", { role: "product manager", location: "London", country: "GB", stage: "internship" }],
    ["DS roles in Berlin", { role: "data scientist", country: "DE" }],
    ["ML engineer remote", { role: "machine learning engineer", workplace: "remote" }],
    ["AI/ML internships", { role: "machine learning engineer", stage: "internship" }],
    ["UX/design jobs in Lagos", { role: "ux designer", country: "NG", stage: "job" }],
    ["ui/ux designer, hybrid", { role: "ux designer", workplace: "hybrid" }],
    ["software developer full-time", { role: "software engineer", stage: "full_time" }],
    ["frontend developer part time Accra", { role: "frontend developer", stage: "part_time", country: "GH" }],
    ["contract data analyst", { role: "data analyst", stage: "contract" }],
    ["open source contributor python", { role: "python", stage: "open_source" }],
    ["graduate scheme at Goldman Sachs", { company: "Goldman Sachs", stage: "graduate" }],
    ["apprenticeship in Manchester", { stage: "apprenticeship", country: "GB" }],
    ["internships at Acme", { company: "Acme", stage: "internship" }],
    ["jobs @stripe", { company: "Stripe", stage: "job" }],
    ["Deloitte audit grad role", { company: "Deloitte" }],
    ["I want a role in The UK", { role: "", location: "UK", country: "GB", company: "" }],
    ["world-wide", { anyPlace: true, location: "" }],
    ["anywhere is fine", { anyPlace: true }],
    ["in any", { anyPlace: true, location: "" }],
    ["location any", { anyPlace: true, location: "" }],
    ["Both", { anyStage: true, stage: null }],
    ["jobs and internships", { anyStage: true, stage: null }],
    ["any role", { anyRole: true }],
    ["onsite in Nairobi", { workplace: "onsite", country: "KE" }],
    ["Hello", { role: "", company: "", location: "", stage: null }],
    ["Still waiting?", { role: "", company: "", location: "", stage: null }],
    ["engineer in training in Lagos", { role: "engineer in training", country: "NG" }],
    ["work from home customer support", { role: "customer support", workplace: "remote" }],
    ["at least £40k software engineer", { role: "software engineer" }],
    ["help us find nurse jobs", { role: "nurse", country: null }],
    ["from scratch backend", { role: "backend", company: "" }],
    ["FDE", { role: "forward deployed engineer" }],
    ["FDE in the bay area", { role: "forward deployed engineer", location: "San Francisco Bay Area", country: "US" }],
    ["software engineer or data scientist", { role: "software engineer or data scientist" }],
    ["SWE or DS", { role: "software engineer or data scientist" }],
    ["SWE at night", { role: "software engineer", company: "" }],
    ["KPMG's graduate programme", { company: "KPMG", stage: "graduate" }],
  ];

  it.each(cases)("%s", (text, expected) => {
    expect(extractSlots(text)).toMatchObject(expected);
  });

  const multilingual: ReadonlyArray<readonly [string, Expected]> = [
    ["je cherche un stage de développeur à Paris", { role: "developer", stage: "internship", country: "FR" }],
    ["stage chez KPMG à Londres", { company: "KPMG", stage: "internship", country: "GB" }],
    ["busco prácticas de ingeniero de software en Madrid", { role: "software engineer", stage: "internship", country: "ES" }],
    ["trabajo remoto de analista de datos", { role: "data analyst", workplace: "remote", stage: "job" }],
    ["ich suche ein Praktikum als Softwareentwickler in Berlin", { role: "software engineer", stage: "internship", country: "DE" }],
    ["Werkstudent Teilzeit bei Siemens", { company: "Siemens", stage: "part_time" }],
    ["procuro estágio de enfermeira em Lisboa", { role: "nurse", stage: "internship", country: "PT" }],
    ["vaga híbrida para desenvolvedor", { role: "developer", workplace: "hybrid", stage: "job" }],
    ["abeg I wan find SWE work for Lagos", { role: "software engineer", country: "NG" }],
    ["emploi temps plein infirmière Nigéria", { role: "nurse", stage: "full_time", country: "NG" }],
    ["überall, Vollzeit Data Scientist", { anyPlace: true, stage: "full_time", role: "data scientist" }],
  ];

  it.each(multilingual)("%s", (text, expected) => {
    expect(extractSlots(text)).toMatchObject(expected);
  });

  it("searches both sides of an or role and treats the bay area as one place", () => {
    const parsed = parseSearchText("SWE or DS in the bay area");
    expect(parsed.role).toBe("software engineer or data scientist");
    expect(parsed.location).toBe("San Francisco Bay Area");
    expect(parsed.country).toBe("US");
    const request = buildStudentSearch(parsed);
    expect(request.query).toContain("software engineer");
    expect(request.query).toContain("data scientist");
    expect(request.query).toContain("San Francisco Bay Area");
    expect(roleRelevance("Software Engineer", "", parsed.role)).toBeGreaterThan(0);
    expect(roleRelevance("Data Scientist", "", parsed.role)).toBeGreaterThan(0);
    expect(roleRelevance("Nurse", "", parsed.role)).toBe(0);
    expect(roleRelevance("Forward Deployed Engineer", "", "forward deployed engineer")).toBeGreaterThan(0);
    expect(roleRelevance("FDE", "", "forward deployed engineer")).toBeGreaterThan(0);
    expect(textMatchesPlace("Oakland, CA", "San Francisco Bay Area")).toBe(true);
    expect(textMatchesPlace("San Francisco", "San Francisco Bay Area")).toBe(true);
    expect(textMatchesPlace("Lagos", "San Francisco Bay Area")).toBe(false);
  });
});

describe("pay", () => {
  const asks: ReadonlyArray<readonly [string, { amount: number; currency: string; period: string | null; strict: boolean }]> = [
    ["SWE £40k", { amount: 40_000, currency: "GBP", period: null, strict: false }],
    ["$5000/month remote", { amount: 5_000, currency: "USD", period: "month", strict: false }],
    ["₦500k a month in Lagos", { amount: 500_000, currency: "NGN", period: "month", strict: false }],
    ["at least 30,000 GBP per year", { amount: 30_000, currency: "GBP", period: "year", strict: false }],
    ["only jobs paying €45k", { amount: 45_000, currency: "EUR", period: null, strict: true }],
    ["mindestens 3000€ pro Monat", { amount: 3_000, currency: "EUR", period: "month", strict: false }],
  ];

  it.each(asks)("%s", (text, expected) => {
    expect(parsePayAsk(text)?.pay).toEqual(expected);
  });

  it("drops stated pay below the ask, keeps unstated pay unless they insist, and ranks stated pay first", () => {
    const ask = { amount: 40_000, currency: "GBP" as const, period: "year" as const, strict: false };
    expect(payFit("Salary £45,000 per year", ask)).toBe("meets");
    expect(payFit("£3,000 a month", ask)).toBe("below");
    expect(payFit("Competitive salary", ask)).toBe("unstated");
    expect(payFit("$80k", ask)).toBe("other_currency");
    const postings = ["Competitive salary", "£30k a year", "£50k a year"];
    expect(applyPayAsk(postings, ask, (text) => text)).toEqual(["£50k a year", "Competitive salary"]);
    expect(applyPayAsk(postings, { ...ask, strict: true }, (text) => text)).toEqual(["£50k a year"]);
  });
});
