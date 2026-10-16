import { assertNever } from "../assert-never.js";

/** Title, company, and location copied off a public job page. */
export interface PublicBoardFacts {
  title: string;
  company: string;
  location: string;
}

interface BoardOpening {
  title: string;
  location: string;
  url: string;
}

type BoardKind = "greenhouse" | "lever" | "ashby";

const KINDS: readonly BoardKind[] = ["greenhouse", "lever", "ashby"];
const SKIPPED = new Set(["inc", "llc", "ltd", "limited", "plc", "corp", "corporation", "company", "co", "the"]);

/**
 * The employer's own apply form when one public board posting has this title and city.
 * Greenhouse, Lever, then Ashby. Empty when the board is missing or two postings still match.
 */
export async function publicBoardApplyUrl(facts: PublicBoardFacts, fetchImpl: typeof fetch = fetch): Promise<string> {
  const title = fold(facts.title);
  const company = facts.company.trim();
  if (title.length < 3 || company.length < 2) return "";
  for (const slug of boardSlugs(company)) {
    for (const kind of KINDS) {
      const openings = await listOpenings(kind, slug, fetchImpl);
      const url = chooseBoardOpening(facts, openings);
      if (url) return url;
    }
  }
  return "";
}

/** One URL when a single opening has the same title, and the same city when the posting names one. */
export function chooseBoardOpening(facts: PublicBoardFacts, openings: readonly BoardOpening[]): string {
  const title = fold(facts.title);
  if (title.length < 3) return "";
  const titled = openings.filter((opening) => fold(opening.title) === title && opening.url);
  const city = cityToken(facts.location);
  const matched = city ? titled.filter((opening) => hasWord(opening.location, city)) : titled;
  const urls = [...new Set(matched.map((opening) => opening.url))];
  return urls.length === 1 ? urls[0] ?? "" : "";
}

function boardSlugs(company: string): string[] {
  const raw = company.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const words = raw.filter((word) => !SKIPPED.has(word));
  const slugs = [words.join(""), words.join("-"), raw.join(""), raw[0] ?? ""].filter((slug) => /^[a-z0-9-]{2,40}$/.test(slug));
  return [...new Set(slugs)].slice(0, 4);
}

async function listOpenings(kind: BoardKind, slug: string, fetchImpl: typeof fetch): Promise<BoardOpening[]> {
  switch (kind) {
    case "greenhouse":
      return greenhouseOpenings(slug, await readJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`, fetchImpl));
    case "lever":
      return leverOpenings(slug, await readJson(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`, fetchImpl));
    case "ashby":
      return ashbyOpenings(await readJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`, fetchImpl));
    default:
      return assertNever(kind);
  }
}

function greenhouseOpenings(slug: string, body: unknown): BoardOpening[] {
  const jobs = asRecord(body)?.jobs;
  if (!Array.isArray(jobs)) return [];
  const openings: BoardOpening[] = [];
  for (const job of jobs) {
    const record = asRecord(job);
    if (!record) continue;
    const id = stringOf(record.id);
    const title = stringOf(record.title);
    const absolute = stringOf(record.absolute_url);
    const location = stringOf(asRecord(record.location)?.name);
    if (!/^\d+$/.test(id) || !title) continue;
    const hosted = /greenhouse\.io/i.test(absolute) && /\/jobs\/\d+/.test(absolute);
    const url = hosted ? absolute : `https://job-boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(slug)}&token=${encodeURIComponent(id)}`;
    openings.push({ title, location, url });
  }
  return openings;
}

function leverOpenings(slug: string, body: unknown): BoardOpening[] {
  if (!Array.isArray(body)) return [];
  const openings: BoardOpening[] = [];
  for (const job of body) {
    const record = asRecord(job);
    if (!record) continue;
    const id = stringOf(record.id);
    const title = stringOf(record.text);
    const location = stringOf(asRecord(record.categories)?.location);
    const apply = stringOf(record.applyUrl);
    if (!id || !title) continue;
    const url = apply || `https://jobs.lever.co/${encodeURIComponent(slug)}/${encodeURIComponent(id)}/apply`;
    openings.push({ title, location, url });
  }
  return openings;
}

function ashbyOpenings(body: unknown): BoardOpening[] {
  const jobs = asRecord(body)?.jobs;
  if (!Array.isArray(jobs)) return [];
  const openings: BoardOpening[] = [];
  for (const job of jobs) {
    const record = asRecord(job);
    if (!record) continue;
    const title = stringOf(record.title);
    const location = stringOf(record.location);
    const url = stringOf(record.applyUrl) || stringOf(record.jobUrl);
    if (!title || !url) continue;
    openings.push({ title, location, url });
  }
  return openings;
}

async function readJson(url: string, fetchImpl: typeof fetch): Promise<unknown | null> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function cityToken(location: string): string {
  const first = fold(location.split(",")[0] ?? "").split(" ")[0] ?? "";
  return first.length >= 3 ? first : "";
}

function hasWord(haystack: string, word: string): boolean {
  return new RegExp(`\\b${word}\\b`, "i").test(haystack);
}

function fold(value: string): string {
  return value.toLowerCase().replace(/&amp;/gi, "and").replace(/[^a-z0-9]+/g, " ").trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function stringOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}
