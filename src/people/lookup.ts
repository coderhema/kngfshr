/**
 * "Who's hiring at X" — on-demand people lookups through Context.dev, with Exa people search as the fallback
 * when Context.dev errors (bad key, rate limit, outage, timeout) or finds nobody at the company.
 * Never runs in the background or per search result. Each student gets PEOPLE_DAILY_LIMIT
 * paid lookups a day, and results are cached per company + role + country for 7 days.
 * Only names, titles, companies, places and public profile links are kept. The bot never contacts them.
 */
import { startOfLagosDay } from "../jobs/apply-queue.js";
import type { Store } from "../store.js";
import type { Listing, Profile } from "../types.js";
import { PeopleSearchError, SETUP_ERRORS, describePeopleError, searchPeople, type PeopleErrorCode, type PersonHit } from "./context-dev.js";
import { findPeople, type PeopleExa } from "./exa-people.js";

export const PEOPLE_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
export const PEOPLE_DAILY_LIMIT = 5;
export const PEOPLE_SHOWN = 5;
export const PEOPLE_UNAVAILABLE = "Finding recruiters isn't available yet. I'll tell you when it is.";
export const PEOPLE_HINT_PREFIX = "Reply \"who's hiring";

export { parseNoteAsk, parsePeopleAsk, type PeopleAsk } from "./intent.js";

export interface PeopleTarget {
  company: string;
  /** Two-letter code, or empty to search everywhere. */
  country: string;
  startup: boolean;
  engineering: boolean;
  /** The result the student asked about, when they used a number. */
  listing: Listing | null;
}

const ENGINEERING = /\b(engineer|developer|software|backend|frontend|full[- ]?stack|data|devops|mobile|ml|ai|sre|qa)\b/i;

export function peopleRoles(target: PeopleTarget): string[] {
  const roles = ["recruiters", "talent acquisition", "hiring managers"];
  if (target.engineering) roles.push("engineering managers");
  if (target.startup) roles.push("founders");
  return roles;
}

export function peopleQuery(target: PeopleTarget): string {
  const roles = peopleRoles(target);
  const list = `${roles.slice(0, -1).join(", ")} or ${roles[roles.length - 1]}`;
  return `${list} at ${target.company}`.slice(0, 500);
}

export function isEngineeringRole(title: string): boolean {
  return ENGINEERING.test(title);
}

function normalCompany(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(inc|ltd|limited|plc|llc|gmbh|corp|corporation|co|company|technologies|technology|group|holdings|hq|africa|nigeria)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, "");
}

/** Keeps only people who actually work at the asked company, so a lookup never shows strangers. */
export function worksAt(person: PersonHit, company: string): boolean {
  const want = normalCompany(company);
  if (!want) return false;
  const have = normalCompany(person.company);
  const domain = person.companyDomain.replace(/^www\./, "").split(".")[0] ?? "";
  if (have && (have === want || (want.length >= 4 && have.includes(want)) || (have.length >= 4 && want.includes(have)))) return true;
  return Boolean(domain) && normalCompany(domain) === want;
}

export function peopleCacheKey(target: PeopleTarget): string {
  return [normalCompany(target.company), target.country || "any", target.engineering ? "eng" : "", target.startup ? "founder" : ""].join("|");
}

export type PeopleSource = "context.dev" | "exa" | "cache";

export type PeopleOutcome =
  | { kind: "ok"; people: PersonHit[]; cached: boolean; source: PeopleSource }
  | { kind: "none"; cached: boolean; source: PeopleSource }
  | { kind: "limit" }
  | { kind: "error"; code: string; detail: string };

/**
 * Context.dev first: one page per lookup (10 credits when nonempty), retried once worldwide when a country filter finds nobody.
 * When Context.dev errors or finds nobody at the company, one Exa people search fills in.
 */
export async function lookupPeople(input: {
  store: Store;
  /** Context.dev key. Blank skips straight to Exa. */
  apiKey: string;
  exa?: PeopleExa | null;
  userJid: string;
  target: PeopleTarget;
  now: number;
  fetchImpl?: typeof fetch;
}): Promise<PeopleOutcome> {
  const key = peopleCacheKey(input.target);
  const cached = input.store.peopleCache(key, input.now, PEOPLE_CACHE_MS);
  if (cached !== null) {
    const people = parseCached(cached);
    return people.length > 0 ? { kind: "ok", people, cached: true, source: "cache" } : { kind: "none", cached: true, source: "cache" };
  }
  if (input.store.peopleLookupsSince(input.userJid, startOfLagosDay(input.now)) >= PEOPLE_DAILY_LIMIT) return { kind: "limit" };
  let people: PersonHit[] = [];
  let source: PeopleSource = "context.dev";
  let primaryError: unknown = null;
  if (input.apiKey) {
    const query = peopleQuery(input.target);
    try {
      people = await fetchMatches(input, query, input.target.country ? [input.target.country] : []);
      if (people.length === 0 && input.target.country) people = await fetchMatches(input, query, []);
    } catch (error) {
      primaryError = error;
    }
  } else {
    primaryError = new PeopleSearchError("invalid_key", 0, "", "No API key");
  }
  let fallbackFailed = false;
  if (people.length === 0 && input.exa) {
    try {
      const found = await findPeople({ exa: input.exa, company: input.target.company, roles: peopleRoles(input.target), country: input.target.country });
      people = found.filter((person) => worksAt(person, input.target.company));
      source = "exa";
      primaryError = null;
    } catch (error) {
      fallbackFailed = true;
      if (primaryError) {
        const detail = input.apiKey ? `${describePeopleError(primaryError)}; exa ${describePeopleError(error)}` : describePeopleError(error);
        const code = error instanceof PeopleSearchError && !input.apiKey ? error.code : primaryError instanceof PeopleSearchError ? primaryError.code : "unavailable";
        return { kind: "error", code, detail };
      }
    }
  }
  if (primaryError) {
    // Failed lookups cost nothing and don't count against the student's daily lookups.
    return { kind: "error", code: primaryError instanceof PeopleSearchError ? primaryError.code : "unavailable", detail: describePeopleError(primaryError) };
  }
  input.store.notePeopleLookup(input.userJid, input.now);
  const shown = people.slice(0, PEOPLE_SHOWN);
  // An empty answer is only cached when the fallback had its say too.
  if (shown.length > 0 || !fallbackFailed) input.store.savePeopleCache(key, JSON.stringify(shown), input.now, PEOPLE_CACHE_MS);
  return shown.length > 0 ? { kind: "ok", people: shown, cached: false, source } : { kind: "none", cached: false, source };
}

async function fetchMatches(
  input: { apiKey: string; target: PeopleTarget; fetchImpl?: typeof fetch },
  query: string,
  countries: string[],
): Promise<PersonHit[]> {
  const result = await searchPeople({ apiKey: input.apiKey, query, countries, fetchImpl: input.fetchImpl });
  return result.people.filter((person) => worksAt(person, input.target.company));
}

export function parseCached(payload: string): PersonHit[] {
  try {
    const rows = JSON.parse(payload) as unknown;
    if (!Array.isArray(rows)) return [];
    return rows.filter(
      (row): row is PersonHit => Boolean(row) && typeof row === "object" && typeof (row as PersonHit).name === "string",
    );
  } catch {
    return [];
  }
}

export interface ShownPeople {
  company: string;
  jobTitle: string;
  people: PersonHit[];
}

export function formatPeople(shown: ShownPeople): string {
  const lines = [`People at *${shown.company}* you could reach out to:`, ""];
  shown.people.forEach((person, index) => {
    const where = [person.city, person.countryCode].filter(Boolean).join(", ");
    const work = [person.title, person.company].filter(Boolean).join(", ");
    lines.push(`*${index + 1}. ${person.name}*${work ? ` — ${work}` : ""}${where ? ` (${where})` : ""}`);
    for (const link of person.profiles) lines.push(`  ${link}`);
    if (person.profiles.length === 0) lines.push("  No public profile link listed.");
  });
  lines.push(
    "",
    `Tip: keep it short and polite. Say which role you're interested in${shown.jobTitle ? ` (${shown.jobTitle})` : ""}, give one line on why you fit, and ask one small question. Don't attach your CV unless they ask.`,
    "",
    `Reply "note 1" and I'll draft a short LinkedIn note from your CV for you to send yourself. I never message them.`,
  );
  return lines.join("\n");
}

export function noPeopleText(company: string): string {
  return `I couldn't find recruiters or hiring managers at ${company} with a public profile. Try their careers page, or ask "who's hiring at" another company.`;
}

export function peopleErrorText(code: string): string {
  if (code === "rate_limited") return "Recruiter search is busy right now. Try again in a minute.";
  if (code === "out_of_credits") return "Recruiter search is out of lookups for now. Try again later.";
  if (code === "timeout") return "Recruiter search took too long this time. Try again in a minute.";
  if ((SETUP_ERRORS as readonly string[]).includes(code as PeopleErrorCode)) {
    return "Recruiter search isn't set up correctly on our side yet. Try again later.";
  }
  return "Recruiter search isn't working right now. Try again later.";
}

export function peopleLimitText(): string {
  return `You've used today's ${PEOPLE_DAILY_LIMIT} recruiter lookups. They reset at midnight (Lagos time).`;
}

/** LinkedIn's connection note limit is 300 characters. Built only from the student's own profile. */
export function draftLinkedInNote(input: { person: PersonHit; company: string; jobTitle: string; profile: Profile | null }): string {
  const first = input.person.name.split(/\s+/)[0] ?? input.person.name;
  const profile = input.profile;
  const name = profile?.name?.trim() ?? "";
  const field = profile?.field?.trim() ?? "";
  const school = profile?.school?.trim() ?? "";
  const skills = (profile?.skills ?? "")
    .split(/[,;|]/)
    .map((skill) => skill.trim())
    .filter(Boolean)
    .slice(0, 3);
  const me = [
    name ? `I'm ${name}` : "I'm",
    field ? `a ${field} student` : "a student",
    school ? `at ${school}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const role = input.jobTitle ? `the ${input.jobTitle} role` : "roles";
  const parts = [
    `Hi ${first}, ${me}.`,
    `I'm interested in ${role} at ${input.company}.`,
    skills.length > 0 ? `I've worked with ${joinList(skills)}.` : "",
    "Would you be open to sharing any advice on the process? Thank you!",
  ].filter(Boolean);
  let note = parts.join(" ");
  if (note.length > 300 && skills.length > 0) note = parts.filter((part) => !part.startsWith("I've worked")).join(" ");
  return note.slice(0, 300);
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function peopleHint(rank: number): string {
  return `${PEOPLE_HINT_PREFIX} ${rank}" to find the recruiter.`;
}
