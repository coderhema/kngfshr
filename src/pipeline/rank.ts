import type { NormalizedSearch } from "./normalize.js";
import type { PostingFacts } from "./filter.js";

const EMPLOYER_HOST =
  /greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|avature\.net|smartrecruiters\.com|workable\.com|bamboohr\.com/i;
const AGGREGATOR_HOST = /linkedin\.com|indeed\.|glassdoor\./i;

export interface RankedPosting {
  posting: PostingFacts;
  score: number;
  why: string;
}

/** Employer links win over the same opening on an aggregator. */
export function dedupePostings(postings: readonly PostingFacts[]): PostingFacts[] {
  const byKey = new Map<string, PostingFacts>();
  for (const posting of postings) {
    const key = dedupeKey(posting);
    const current = byKey.get(key);
    if (!current || employerScore(posting.applyUrl) > employerScore(current.applyUrl)) byKey.set(key, posting);
  }
  return [...byKey.values()];
}

export function rankPostings(postings: readonly PostingFacts[], spec: NormalizedSearch, now: number): RankedPosting[] {
  return dedupePostings(postings)
    .map((posting) => scorePosting(posting, spec, now))
    .sort((left, right) => right.score - left.score)
    .slice(0, 20);
}

function scorePosting(posting: PostingFacts, spec: NormalizedSearch, now: number): RankedPosting {
  const title = spec.titles.length === 0 ? 1 : Math.max(...spec.titles.map((item) => overlap(posting.title, item)));
  const keyword = keywordOverlap(posting, spec);
  const recent = recency(posting.postedAt, now);
  const employer = employerScore(posting.applyUrl);
  const score = title * 0.5 + keyword * 0.2 + recent * 0.2 + employer * 0.1;
  return { posting, score, why: whyMatched(posting, spec, title, keyword, recent) };
}

function whyMatched(posting: PostingFacts, spec: NormalizedSearch, title: number, keyword: number, recent: number): string {
  const bits: string[] = [];
  if (spec.titles[0] && title > 0) bits.push(`title matches ${spec.titles[0]}`);
  if (spec.company && posting.company.toLowerCase().includes(spec.company.toLowerCase())) bits.push(spec.company);
  const word = spec.mustHave.find((item) => `${posting.title} ${posting.evidence}`.toLowerCase().includes(item.toLowerCase()));
  if (word && keyword > 0) bits.push(`mentions ${word}`);
  if (recent >= 0.8) bits.push("posted recently");
  if (bits.length === 0) bits.push("open role");
  return `Why this matched: ${bits.join(", ")}.`;
}

function dedupeKey(posting: PostingFacts): string {
  const title = posting.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const company = posting.company.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (title && company) return `role:${company}|${title}`;
  return `url:${canonical(posting.applyUrl)}`;
}

function canonical(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|gh_src|lever-|source|trk)/i.test(key)) url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return "";
  }
}

function employerScore(url: string): number {
  if (EMPLOYER_HOST.test(url)) return 1;
  if (AGGREGATOR_HOST.test(url)) return 0.2;
  return 0.6;
}

function overlap(title: string, wanted: string): number {
  const need = tokens(wanted);
  if (need.length === 0) return 0;
  const got = new Set(tokens(title));
  return need.filter((token) => got.has(token)).length / need.length;
}

function keywordOverlap(posting: PostingFacts, spec: NormalizedSearch): number {
  if (spec.mustHave.length === 0) return 0.5;
  const text = `${posting.title} ${posting.evidence}`.toLowerCase();
  const hit = spec.mustHave.filter((word) => text.includes(word.toLowerCase())).length;
  return hit / spec.mustHave.length;
}

function recency(postedAt: number | null, now: number): number {
  if (postedAt === null) return 0.4;
  const days = (now - postedAt) / 86_400_000;
  if (days <= 7) return 1;
  if (days <= 30) return 0.7;
  return 0.2;
}

function tokens(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter((part) => part.length > 1);
}
