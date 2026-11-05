/**
 * People lookups through Exa search with category "people" (https://exa.ai/docs/reference/search).
 *
 * POST https://api.exa.ai/search { query, type: "auto", category: "people", numResults, userLocation?,
 * contents: { highlights } }. The people category returns person entities (name, location, workHistory)
 * alongside each profile page. It does not support startPublishedDate/endPublishedDate or excludeDomains,
 * so neither is ever sent. One search per lookup; the caller caches results per company.
 * Only public work info and profile links survive parsing: no emails, no phones.
 */
import { ExaError, type ExaClient, type ExaResult } from "../exa/client.js";

export interface PersonHit {
  name: string;
  title: string;
  company: string;
  companyDomain: string;
  city: string;
  countryCode: string;
  /** Public profile links (LinkedIn, X, GitHub only). */
  profiles: string[];
  isFounder: boolean;
  /** One short line from the public profile, when Exa returned one. */
  summary?: string;
}

export type PeopleErrorCode = "invalid_key" | "out_of_credits" | "rate_limited" | "timeout" | "bad_request" | "unavailable";

/** Codes that mean our setup is wrong (key, request), not a passing outage. */
export const SETUP_ERRORS: readonly PeopleErrorCode[] = ["invalid_key", "bad_request"];

export class PeopleSearchError extends Error {
  constructor(
    readonly code: PeopleErrorCode,
    readonly status: number,
    readonly apiCode: string,
    /** Short message from the API body. Never contains the key. */
    readonly apiMessage = "",
  ) {
    super(`Exa people search failed: ${code} (HTTP ${status}${apiCode ? ` ${apiCode}` : ""})`);
    this.name = "PeopleSearchError";
  }
}

/** One log line, safe to print: status, codes, and the API's own short message. No key, no student data. */
export function describePeopleError(error: unknown): string {
  if (!(error instanceof PeopleSearchError)) return `code=unavailable error=${error instanceof Error ? error.name : "unknown"}`;
  const message = error.apiMessage ? ` message="${error.apiMessage}"` : "";
  return `code=${error.code} status=${error.status}${error.apiCode ? ` api_code=${error.apiCode}` : ""}${message}`;
}

export type PeopleExa = Pick<ExaClient, "search">;

export interface FindPeopleInput {
  exa: PeopleExa | null | undefined;
  company: string;
  /** Company website, when known. Only used to steer the query. */
  domain?: string;
  /** Who to look for, most wanted first, e.g. ["founders", "recruiters"]. */
  roles?: readonly string[];
  /** Two-letter code; localizes results through userLocation. */
  country?: string;
  numResults?: number;
}

const DEFAULT_ROLES = ["founders", "CEO", "CTO", "recruiters", "hiring managers"];

export function peopleSearchQuery(company: string, roles: readonly string[] = DEFAULT_ROLES, domain = ""): string {
  const list = roles.length > 1 ? `${roles.slice(0, -1).join(", ")} or ${roles[roles.length - 1]}` : (roles[0] ?? "people");
  const site = domain ? ` (${domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "")})` : "";
  return `${list} at ${company}${site}`.slice(0, 500);
}

/** One Exa people search. Returns everyone parsed; callers filter to the company with worksAt. */
export async function findPeople(input: FindPeopleInput): Promise<PersonHit[]> {
  if (!input.exa) throw new PeopleSearchError("invalid_key", 0, "MISSING_API_KEY", "EXA_API_KEY is not set");
  const country = (input.country ?? "").toUpperCase();
  let results: ExaResult[];
  try {
    results = await input.exa.search({
      query: peopleSearchQuery(input.company, input.roles ?? DEFAULT_ROLES, input.domain ?? ""),
      type: "auto",
      category: "people",
      numResults: Math.max(1, Math.min(25, input.numResults ?? 10)),
      ...(/^[A-Z]{2}$/.test(country) ? { userLocation: country } : {}),
      contents: { highlights: { maxCharacters: 300 } },
    });
  } catch (error) {
    throw toPeopleError(error);
  }
  const people: PersonHit[] = [];
  for (const result of results) {
    const person = personFromResult(result, input.company);
    if (person && !people.some((seen) => seen.name.toLowerCase() === person.name.toLowerCase())) people.push(person);
  }
  return people;
}

function toPeopleError(error: unknown): PeopleSearchError {
  if (error instanceof PeopleSearchError) return error;
  if (!(error instanceof ExaError)) return new PeopleSearchError("unavailable", 0, "", error instanceof Error ? error.name : "");
  const message = stripContact(error.message).slice(0, 160);
  const { status, tag } = error;
  if (tag === "TIMEOUT") return new PeopleSearchError("timeout", status, tag, message);
  if (status === 402 || tag === "NO_MORE_CREDITS" || tag === "COOLING_DOWN") return new PeopleSearchError("out_of_credits", status, tag, message);
  if (status === 429 || tag === "RATE_LIMIT_EXCEEDED") return new PeopleSearchError("rate_limited", status, tag, message);
  if (status === 401 || status === 403 || tag === "MISSING_API_KEY") return new PeopleSearchError("invalid_key", status, tag, message);
  if (status === 400 || status === 422) return new PeopleSearchError("bad_request", status, tag, message);
  return new PeopleSearchError("unavailable", status, tag, message);
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown, max = 120): string {
  if (typeof value !== "string") return "";
  return stripContact(value.replace(/\s+/g, " ").trim()).slice(0, max);
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;

/** Nothing that looks like an email or phone number is ever kept or shown. */
export function stripContact(value: string): string {
  return value.replace(EMAIL, "").replace(PHONE, "").replace(/\s+/g, " ").trim();
}

const PROFILE_HOSTS = ["linkedin.com", "x.com", "twitter.com", "github.com"];

export function publicProfiles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const kept: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const link = raw.trim();
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (url.username || url.password) continue;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (!PROFILE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) continue;
    if (/[\w.+-]+@[\w-]+\.[\w-]+/.test(link)) continue;
    if (!kept.includes(link)) kept.push(link);
  }
  return kept.sort((a, b) => Number(!/linkedin\.com/i.test(a)) - Number(!/linkedin\.com/i.test(b))).slice(0, 2);
}

function normal(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

interface Role {
  title: string;
  company: string;
  current: boolean;
}

function rolesOf(entity: Record<string, unknown>): Role[] {
  const history = Array.isArray(entity.workHistory) ? entity.workHistory : [];
  return history.map((raw) => {
    const row = obj(raw);
    const dates = obj(row.dates);
    const to = typeof dates.to === "string" ? dates.to.trim() : "";
    return { title: text(row.title), company: text(obj(row.company).name, 80), current: !to || /present|current/i.test(to) };
  });
}

/** "Ada Obi - Talent Partner - Paystack | LinkedIn" or "Ada Obi - Talent Partner at Paystack". */
function fromPageTitle(title: string): { name: string; role: string; company: string } {
  const clean = title.replace(/\s*[|·]\s*(LinkedIn|X|Twitter|GitHub).*$/i, "").trim();
  const parts = clean.split(/\s+[-–—|]\s+/).map((part) => part.trim()).filter(Boolean);
  const name = parts[0] ?? "";
  let role = parts[1] ?? "";
  let company = parts[2] ?? "";
  const at = role.match(/^(.*?)\s+(?:at|@)\s+(.+)$/i);
  if (at && !company) {
    role = at[1] ?? role;
    company = at[2] ?? "";
  }
  return { name, role, company };
}

export function personFromResult(result: ExaResult, wantedCompany: string): PersonHit | null {
  const entity = obj(obj((result.entities ?? []).find((row) => obj(row).type === "person")).properties);
  const page = fromPageTitle(result.title);
  const joined = [entity.firstName, entity.lastName].filter((part) => typeof part === "string" && part.trim()).join(" ");
  const name = text(entity.name || joined || page.name, 80);
  if (!name || /^(jobs?|careers?|people|team)\b/i.test(name)) return null;
  const roles = rolesOf(entity);
  const want = normal(wantedCompany);
  const atCompany = (role: Role) => Boolean(want) && Boolean(normal(role.company)) && (normal(role.company).includes(want) || want.includes(normal(role.company)));
  const role = roles.find((row) => row.current && atCompany(row)) ?? roles.find((row) => row.current) ?? null;
  // Work history with dates beats the page headline; when every listed role has ended, don't guess a current employer.
  const known = roles.length > 0;
  const title = role?.title || (known ? "" : text(page.role));
  const company = role?.company || (known ? "" : text(page.company, 80));
  const location = text(entity.location, 80);
  const [city = "", ...rest] = location.split(",").map((part) => part.trim());
  const last = rest[rest.length - 1] ?? "";
  const summary = text(result.highlights[0] ?? result.summary ?? "", 200);
  return {
    name,
    title,
    company,
    companyDomain: "",
    city,
    countryCode: countryCode(last || city),
    profiles: publicProfiles([result.url]),
    isFounder: /\bfounder\b|\bco-?founder\b/i.test(title),
    ...(summary ? { summary } : {}),
  };
}

const COUNTRIES: Record<string, string> = {
  nigeria: "NG", ghana: "GH", kenya: "KE", "south africa": "ZA", egypt: "EG", rwanda: "RW", uganda: "UG", tanzania: "TZ",
  "united states": "US", usa: "US", "united kingdom": "GB", uk: "GB", england: "GB", canada: "CA", germany: "DE", france: "FR",
  netherlands: "NL", ireland: "IE", india: "IN", "united arab emirates": "AE", uae: "AE", singapore: "SG", australia: "AU",
};

function countryCode(value: string): string {
  const clean = value.trim();
  if (/^[A-Z]{2}$/.test(clean)) return clean;
  return COUNTRIES[clean.toLowerCase()] ?? "";
}

/** GET /admin/diag/people: one real Exa people search, reported without the key and with names and titles only. */
export async function diagnosePeopleSearch(input: { exa: PeopleExa | null; company?: string; now?: () => number }): Promise<Record<string, unknown>> {
  const now = input.now ?? Date.now;
  const company = (input.company ?? "Paystack").slice(0, 80);
  const base = { endpoint: "https://api.exa.ai/search", category: "people", company, note: "One Exa search." };
  if (!input.exa) return { ...base, ok: false, error: "EXA_API_KEY is not set on this server" };
  const started = now();
  try {
    const people = await findPeople({ exa: input.exa, company, country: "NG" });
    return { ...base, ok: true, people: people.slice(0, 10).map((person) => ({ name: person.name, title: person.title, company: person.company })), elapsedMs: now() - started };
  } catch (error) {
    const known = error instanceof PeopleSearchError ? error : null;
    return { ...base, ok: false, httpStatus: known?.status ?? 0, errorCode: known?.code ?? "unavailable", apiErrorCode: known?.apiCode ?? "", apiMessage: known?.apiMessage ?? "", elapsedMs: now() - started };
  }
}
