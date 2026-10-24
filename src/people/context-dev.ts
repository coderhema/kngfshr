/**
 * Context.dev people search client (https://docs.context.dev/api-reference/people/search).
 * POST /v1/people/search with a Bearer key. 10 credits per nonempty page; empty pages are free.
 * Only public work info and profile links survive parsing: no emails, no phones, no descriptions.
 */

export const CONTEXT_DEV_PEOPLE_URL = "https://api.context.dev/v1/people/search";
const TIMEOUT_MS = 15_000;

export interface PersonHit {
  name: string;
  title: string;
  company: string;
  companyDomain: string;
  city: string;
  countryCode: string;
  /** Public profile links exactly as the API returned them (LinkedIn, X, GitHub only). */
  profiles: string[];
  isFounder: boolean;
}

export type PeopleErrorCode = "unauthorized" | "out_of_credits" | "rate_limited" | "timeout" | "bad_request" | "unavailable";

export class PeopleSearchError extends Error {
  constructor(
    readonly code: PeopleErrorCode,
    readonly status: number,
    readonly apiCode: string,
  ) {
    super(`Context.dev people search failed: ${code} (HTTP ${status}${apiCode ? ` ${apiCode}` : ""})`);
    this.name = "PeopleSearchError";
  }
}

export interface PeopleSearchInput {
  apiKey: string;
  query: string;
  countries?: readonly string[];
  fetchImpl?: typeof fetch;
}

export interface PeopleSearchResult {
  people: PersonHit[];
  creditsConsumed: number | null;
  creditsRemaining: number | null;
}

export async function searchPeople(input: PeopleSearchInput): Promise<PeopleSearchResult> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const countries = (input.countries ?? []).map((code) => code.toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code));
  const body: Record<string, unknown> = { query: input.query.slice(0, 500) };
  if (countries.length > 0) body.filters = { countries };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(CONTEXT_DEV_PEOPLE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    throw new PeopleSearchError(aborted ? "timeout" : "unavailable", 0, "");
  } finally {
    clearTimeout(timer);
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const apiCode = typeof json?.error_code === "string" ? json.error_code : "";
    throw new PeopleSearchError(errorCode(response.status, apiCode), response.status, apiCode);
  }
  const results = Array.isArray(json?.results) ? json.results : [];
  const meta = (json?.key_metadata ?? {}) as Record<string, unknown>;
  return {
    people: results.map(parsePerson).filter((person): person is PersonHit => person !== null),
    creditsConsumed: typeof meta.credits_consumed === "number" ? meta.credits_consumed : null,
    creditsRemaining: typeof meta.credits_remaining === "number" ? meta.credits_remaining : null,
  };
}

function errorCode(status: number, apiCode: string): PeopleErrorCode {
  if (apiCode === "USAGE_EXCEEDED") return "out_of_credits";
  if (status === 429 || apiCode === "RATE_LIMITED") return "rate_limited";
  if (status === 408 || apiCode === "REQUEST_TIMEOUT") return "timeout";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 400) return "bad_request";
  return "unavailable";
}

function text(value: unknown, max = 120): string {
  if (typeof value !== "string") return "";
  return stripContact(value.replace(/\s+/g, " ").trim()).slice(0, max);
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;

/** Defense in depth: the schema has no contact fields, but nothing that looks like one is ever shown. */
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
  // LinkedIn first: it is the one students will use for a note.
  return kept.sort((a, b) => Number(!/linkedin\.com/i.test(a)) - Number(!/linkedin\.com/i.test(b))).slice(0, 2);
}

function parsePerson(raw: unknown): PersonHit | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const name = text(row.name, 80);
  if (!name) return null;
  const role = (row.role && typeof row.role === "object" ? row.role : {}) as Record<string, unknown>;
  const company = (role.company && typeof role.company === "object" ? role.company : {}) as Record<string, unknown>;
  const location = (row.location && typeof row.location === "object" ? row.location : {}) as Record<string, unknown>;
  const countryCode = text(location.country_code, 2).toUpperCase();
  return {
    name,
    title: text(role.title),
    company: text(company.name, 80),
    companyDomain: text(company.domain, 80).toLowerCase(),
    city: text(location.city, 60),
    countryCode: /^[A-Z]{2}$/.test(countryCode) ? countryCode : "",
    profiles: publicProfiles(row.profiles),
    isFounder: row.is_founder === true,
  };
}
