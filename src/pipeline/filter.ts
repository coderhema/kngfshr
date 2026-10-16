import { assertNever } from "../assert-never.js";
import type { NormalizedSearch } from "./normalize.js";

export type LoosenStep = "none" | "synonyms" | "location" | "seniority";

export interface PostingFacts {
  title: string;
  company: string;
  location: string;
  workMode: "" | "remote" | "hybrid" | "onsite";
  employmentType: string;
  salary: string;
  postedAt: number | null;
  applyUrl: string;
  evidence: string;
  closed: boolean;
}

export interface FilterDrop {
  company: number;
  title: number;
  location: number;
  mode: number;
  stage: number;
  keyword: number;
  recency: number;
  closed: number;
  link: number;
}

const STOP = new Set(["and", "the", "for", "with", "role", "job"]);

const SYNONYMS: Record<string, readonly string[]> = {
  "software engineer": ["software developer", "backend engineer", "frontend engineer", "full stack engineer"],
  "software development engineer": ["software engineer", "software developer"],
  "data scientist": ["machine learning engineer", "data analyst"],
  "machine learning engineer": ["data scientist", "ml engineer"],
  "product manager": ["product owner"],
  "business analyst": ["business analysis"],
  "qa engineer": ["quality assurance engineer", "sdet"],
};

const COUNTRY_WORDS: Record<string, readonly string[]> = {
  gb: ["united kingdom", "uk", "england", "scotland", "wales", "manchester", "birmingham"],
  "gb-london": ["united kingdom", "uk", "england", "london"],
  "us-bay": ["united states", "california", "san francisco", "bay area"],
  "us-nyc": ["united states", "new york"],
  us: ["united states", "usa"],
  ng: ["nigeria"],
  "ng-lagos": ["nigeria", "lagos"],
  de: ["germany"],
  "de-berlin": ["germany", "berlin"],
  emea: ["emea", "europe"],
};

export function emptyDrops(): FilterDrop {
  return { company: 0, title: 0, location: 0, mode: 0, stage: 0, keyword: 0, recency: 0, closed: 0, link: 0 };
}

/** Company is always enforced. One loosen step may relax title, place, or seniority. */
export function hardFilter(
  postings: readonly PostingFacts[],
  spec: NormalizedSearch,
  loosen: LoosenStep,
  now: number,
): { kept: PostingFacts[]; drops: FilterDrop } {
  const drops = emptyDrops();
  const kept: PostingFacts[] = [];
  for (const posting of postings) {
    const reason = reject(posting, spec, loosen, now);
    if (!reason) {
      kept.push(posting);
      continue;
    }
    drops[reason] += 1;
  }
  return { kept, drops };
}

function reject(posting: PostingFacts, spec: NormalizedSearch, loosen: LoosenStep, now: number): keyof FilterDrop | null {
  if (posting.closed || closedText(`${posting.title} ${posting.evidence}`)) return "closed";
  if (!/^https?:\/\//i.test(posting.applyUrl)) return "link";
  if (spec.company && !namesCompany(posting, spec.company)) return "company";
  if (!titleOk(posting.title, spec, loosen === "synonyms")) return "title";
  if (!locationOk(posting, spec, loosen === "location")) return "location";
  if (!modeOk(posting, spec)) return "mode";
  if (loosen !== "seniority" && !stageOk(posting, spec)) return "stage";
  if (excluded(posting, spec)) return "keyword";
  if (stale(posting, spec, now)) return "recency";
  return null;
}

export function loosenLine(step: LoosenStep): string {
  switch (step) {
    case "none":
      return "";
    case "synonyms":
      return "I also included close role titles.";
    case "location":
      return "I widened the location to the country.";
    case "seniority":
      return "I dropped the seniority filter.";
    default:
      return assertNever(step);
  }
}

function titleOk(title: string, spec: NormalizedSearch, synonyms: boolean): boolean {
  if (spec.titles.length === 0) return true;
  if (spec.titles.some((wanted) => tokenOverlap(title, wanted) >= 0.5)) return true;
  if (!synonyms) return false;
  return spec.titles.some((wanted) => (SYNONYMS[wanted.toLowerCase()] ?? []).some((alt) => tokenOverlap(title, alt) >= 0.5));
}

function locationOk(posting: PostingFacts, spec: NormalizedSearch, widen: boolean): boolean {
  if (spec.locations.length === 0) return true;
  if (spec.workMode === "remote" && posting.workMode === "remote") return true;
  const text = posting.location.toLowerCase();
  if (!text) return widen;
  if (spec.locations.some((label) => text.includes(label.toLowerCase()))) return true;
  if (!widen) return false;
  return spec.locationKeys.some((keys) => keys.some((key) => (COUNTRY_WORDS[key] ?? []).some((word) => text.includes(word))));
}

function modeOk(posting: PostingFacts, spec: NormalizedSearch): boolean {
  if (!spec.workMode || !posting.workMode) return true;
  return posting.workMode === spec.workMode;
}

function stageOk(posting: PostingFacts, spec: NormalizedSearch): boolean {
  const text = `${posting.employmentType} ${posting.title} ${posting.evidence}`.toLowerCase();
  if (spec.stage && spec.stage !== "any") {
    if (spec.stage === "internship" || spec.stage === "placement") {
      if (!/intern|placement/.test(text)) return false;
    } else if (spec.stage === "full_time" && !/full/.test(text) && posting.employmentType !== "full_time") return false;
  }
  if (spec.seniority === "intern" && !/intern/.test(text)) return false;
  if (spec.seniority === "senior" && !/senior|staff|lead/.test(text)) return false;
  return true;
}

function excluded(posting: PostingFacts, spec: NormalizedSearch): boolean {
  const text = `${posting.title} ${posting.evidence}`.toLowerCase();
  return spec.exclude.some((word) => word.trim() && text.includes(word.toLowerCase()));
}

function stale(posting: PostingFacts, spec: NormalizedSearch, now: number): boolean {
  if (!spec.postedWithinDays || posting.postedAt === null) return false;
  return now - posting.postedAt > spec.postedWithinDays * 86_400_000;
}

function closedText(value: string): boolean {
  return /\b(closed|expired|no longer accepting|position has been filled)\b/i.test(value);
}

function namesCompany(posting: PostingFacts, company: string): boolean {
  return [posting.company, posting.title, posting.evidence].some((value) => value.toLowerCase().includes(company.toLowerCase()));
}

function tokenOverlap(title: string, wanted: string): number {
  const need = tokens(wanted);
  if (need.length === 0) return 0;
  const got = new Set(tokens(title));
  const hit = need.filter((token) => got.has(token)).length;
  return hit / need.length;
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part.length > 1 && !STOP.has(part));
}
