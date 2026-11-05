/**
 * Context.dev people search client (https://docs.context.dev/api-reference/people/search).
 * POST /v1/people/search with a Bearer key. 10 credits per nonempty page; empty pages are free.
 * Only public work info and profile links survive parsing: no emails, no phones, no descriptions.
 */

export const CONTEXT_DEV_PEOPLE_URL = "https://api.context.dev/v1/people/search";
/** The official SDKs wait 60 s per attempt; natural-language people search can take a while. */
const TIMEOUT_MS = 45_000;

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
  /** One short line from the public profile (Exa fallback only). */
  summary?: string;
}

export type PeopleErrorCode =
  | "invalid_key"
  | "key_permissions"
  | "plan_required"
  | "out_of_credits"
  | "rate_limited"
  | "timeout"
  | "bad_request"
  | "endpoint_not_found"
  | "bad_response"
  | "unavailable";

/** Codes that mean our setup is wrong (key, plan, request), not a passing outage. */
export const SETUP_ERRORS: readonly PeopleErrorCode[] = ["invalid_key", "key_permissions", "plan_required", "bad_request", "endpoint_not_found"];

export class PeopleSearchError extends Error {
  constructor(
    readonly code: PeopleErrorCode,
    readonly status: number,
    readonly apiCode: string,
    /** Short message from the API body. Never contains the key. */
    readonly apiMessage = "",
  ) {
    super(`Context.dev people search failed: ${code} (HTTP ${status}${apiCode ? ` ${apiCode}` : ""})`);
    this.name = "PeopleSearchError";
  }
}

/** One log line, safe to print: status, codes, and the API's own short message. No key, no student data. */
export function describePeopleError(error: unknown): string {
  if (!(error instanceof PeopleSearchError)) return `code=unavailable error=${error instanceof Error ? error.name : "unknown"}`;
  const message = error.apiMessage ? ` message="${error.apiMessage}"` : "";
  return `code=${error.code} status=${error.status}${error.apiCode ? ` api_code=${error.apiCode}` : ""}${message}`;
}

/**
 * Keys pasted into a dashboard often carry quotes, a "Bearer " prefix, or stray whitespace.
 * Context.dev keys never contain those, so they are safe to drop.
 */
export function cleanApiKey(raw: string): string {
  return raw
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim()
    .replace(/^bearer\s+/i, "")
    .replace(/\s+/g, "");
}

/** Shape checks only. Reports nothing about the key's characters beyond the documented prefix. */
export function keyHint(raw: string): Record<string, boolean> {
  const clean = cleanApiKey(raw);
  return {
    keyPresent: clean.length > 0,
    hasDocumentedPrefix: /^ctxt_/.test(clean),
    hadQuotes: /^\s*["'`]|["'`]\s*$/.test(raw),
    hadBearerPrefix: /^\s*["'`]?\s*bearer\s+/i.test(raw),
    hadInnerWhitespace: /\S\s+\S/.test(raw.trim().replace(/^["'`]?\s*bearer\s+/i, "")),
  };
}

export interface PeopleSearchInput {
  apiKey: string;
  query: string;
  countries?: readonly string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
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
  const apiKey = cleanApiKey(input.apiKey);
  if (!apiKey) throw new PeopleSearchError("invalid_key", 0, "", "No API key");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? TIMEOUT_MS);
  let response: Response;
  let raw = "";
  try {
    response = await fetchImpl(CONTEXT_DEV_PEOPLE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    raw = await response.text();
  } catch (error) {
    const aborted = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
    throw new PeopleSearchError(aborted ? "timeout" : "unavailable", 0, "", error instanceof Error ? safeMessage(error.message, apiKey) : "");
  } finally {
    clearTimeout(timer);
  }
  let json: Record<string, unknown> | null = null;
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    json = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    json = null;
  }
  if (!response.ok) {
    const apiCode = typeof json?.error_code === "string" ? json.error_code.slice(0, 40) : "";
    const apiMessage = safeMessage(typeof json?.message === "string" ? json.message : typeof json?.error === "string" ? json.error : "", apiKey);
    throw new PeopleSearchError(errorCode(response.status, apiCode), response.status, apiCode, apiMessage);
  }
  if (!json) throw new PeopleSearchError("bad_response", response.status, "", "Response was not JSON");
  const results = resultRows(json);
  if (results === null) throw new PeopleSearchError("bad_response", response.status, "", `No results list (keys: ${Object.keys(json).slice(0, 6).join(",")})`);
  const meta = (json.key_metadata ?? {}) as Record<string, unknown>;
  return {
    people: results.map(parsePerson).filter((person): person is PersonHit => person !== null),
    creditsConsumed: typeof meta.credits_consumed === "number" ? meta.credits_consumed : null,
    creditsRemaining: typeof meta.credits_remaining === "number" ? meta.credits_remaining : null,
  };
}

/** results (documented), or the same list under data/people/items, possibly nested one level. */
function resultRows(json: Record<string, unknown>): unknown[] | null {
  for (const key of ["results", "people", "data", "items"]) {
    const value = json[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") {
      for (const inner of ["results", "people", "items", "data"]) {
        const nested = (value as Record<string, unknown>)[inner];
        if (Array.isArray(nested)) return nested;
      }
    }
  }
  return null;
}

function safeMessage(message: string, apiKey: string): string {
  let clean = message.replace(/\s+/g, " ").trim();
  if (apiKey) clean = clean.split(apiKey).join("***");
  return stripContact(clean.replace(/ctxt_[A-Za-z0-9_-]+/g, "***")).slice(0, 160);
}

function errorCode(status: number, apiCode: string): PeopleErrorCode {
  if (status === 402 || apiCode === "USAGE_EXCEEDED") return "out_of_credits";
  if (status === 429 || apiCode === "RATE_LIMITED") return "rate_limited";
  if (status === 408 || apiCode === "REQUEST_TIMEOUT") return "timeout";
  if (apiCode === "PAID_PLAN_REQUIRED" || apiCode === "DISABLED") return "plan_required";
  if (apiCode === "INSUFFICIENT_PERMISSIONS" || apiCode === "FORBIDDEN" || status === 403) return "key_permissions";
  // An unknown key comes back as 401 with error_code NOT_FOUND, so check the status first.
  if (status === 401 || apiCode === "UNAUTHORIZED") return "invalid_key";
  if (status === 404 || apiCode === "ENDPOINT_NOT_FOUND") return "endpoint_not_found";
  if (status === 400 || status === 422 || apiCode === "INPUT_VALIDATION_ERROR") return "bad_request";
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

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function first(...values: unknown[]): unknown {
  return values.find((value) => typeof value === "string" && value.trim().length > 0) ?? "";
}

function parsePerson(raw: unknown): PersonHit | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const joined = [row.first_name, row.last_name].filter((part) => typeof part === "string" && part.trim()).join(" ");
  const name = text(first(row.name, row.full_name, joined), 80);
  if (!name) return null;
  const role = obj(row.role ?? row.current_role ?? row.position);
  const rawCompany = role.company ?? row.company ?? row.current_company ?? row.employer;
  const company = typeof rawCompany === "string" ? { name: rawCompany } : obj(rawCompany);
  const location = obj(row.location);
  const countryCode = text(first(location.country_code, row.country_code, location.country), 2).toUpperCase();
  const links = [
    ...(Array.isArray(row.profiles) ? row.profiles : []),
    ...(Array.isArray(row.profile_urls) ? row.profile_urls : []),
    ...(Array.isArray(row.links) ? row.links : []),
    row.linkedin_url,
    row.linkedin,
  ];
  return {
    name,
    title: text(first(role.title, row.title, row.job_title, row.headline)),
    company: text(first(company.name), 80),
    companyDomain: text(first(company.domain, company.website, row.company_domain), 80)
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, ""),
    city: text(first(location.city, row.city), 60),
    countryCode: /^[A-Z]{2}$/.test(countryCode) ? countryCode : "",
    profiles: publicProfiles(links),
    isFounder: row.is_founder === true,
  };
}

/** GET /admin/diag/context-dev: one real search, reported without the key or any person's details. */
export async function diagnosePeopleSearch(input: { apiKey: string; fetchImpl?: typeof fetch; now?: () => number }): Promise<Record<string, unknown>> {
  const now = input.now ?? Date.now;
  const hint = keyHint(input.apiKey);
  const base = { ...hint, endpoint: CONTEXT_DEV_PEOPLE_URL, query: "recruiters at Paystack", countries: ["NG"], note: "Costs 10 credits only if people are found." };
  if (!hint.keyPresent) return { ...base, ok: false, error: "CONTEXT_DEV_API_KEY is not set on this server" };
  const started = now();
  try {
    const result = await searchPeople({ apiKey: input.apiKey, query: "recruiters at Paystack", countries: ["NG"], fetchImpl: input.fetchImpl });
    return {
      ...base,
      ok: true,
      httpStatus: 200,
      people: result.people.length,
      creditsConsumed: result.creditsConsumed,
      creditsRemaining: result.creditsRemaining,
      elapsedMs: now() - started,
    };
  } catch (error) {
    const known = error instanceof PeopleSearchError ? error : null;
    return {
      ...base,
      ok: false,
      httpStatus: known?.status ?? 0,
      errorCode: known?.code ?? "unavailable",
      apiErrorCode: known?.apiCode ?? "",
      apiMessage: known?.apiMessage ?? "",
      people: 0,
      elapsedMs: now() - started,
    };
  }
}
