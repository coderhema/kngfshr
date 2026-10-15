import type { OpportunityQuery } from "../opportunities/types.js";
import type { ListingDraft, SearchHit } from "../types.js";

const PLACE_TO_COUNTRY: Record<string, string> = {
  ng: "NG",
  nigeria: "NG",
  lagos: "NG",
  abuja: "NG",
  ibadan: "NG",
  "port harcourt": "NG",
  ke: "KE",
  kenya: "KE",
  nairobi: "KE",
  mombasa: "KE",
  gh: "GH",
  ghana: "GH",
  accra: "GH",
  za: "ZA",
  "south africa": "ZA",
  johannesburg: "ZA",
  "cape town": "ZA",
  gb: "GB",
  uk: "GB",
  "united kingdom": "GB",
  england: "GB",
  london: "GB",
  us: "US",
  usa: "US",
  "united states": "US",
  "new york": "US",
  ca: "CA",
  canada: "CA",
  toronto: "CA",
  in: "IN",
  india: "IN",
  bangalore: "IN",
  bengaluru: "IN",
  de: "DE",
  germany: "DE",
  berlin: "DE",
  fr: "FR",
  france: "FR",
  paris: "FR",
  au: "AU",
  australia: "AU",
  sydney: "AU",
  nl: "NL",
  netherlands: "NL",
  amsterdam: "NL",
  ie: "IE",
  ireland: "IE",
  dublin: "IE",
  ug: "UG",
  uganda: "UG",
  kampala: "UG",
  tz: "TZ",
  tanzania: "TZ",
  "dar es salaam": "TZ",
  rw: "RW",
  rwanda: "RW",
  kigali: "RW",
  eg: "EG",
  egypt: "EG",
  cairo: "EG",
  ae: "AE",
  dubai: "AE",
  uae: "AE",
};

const ATS_HOST_PARTS = [
  "greenhouse.io",
  "lever.co",
  "ashbyhq.com",
  "workable.com",
  "myworkdayjobs.com",
  "smartrecruiters.com",
  "bamboohr.com",
];

const PREFERRED_HOST_PARTS = [
  "linkedin.com",
  "indeed.",
  "glassdoor.",
  "greenhouse.io",
  "lever.co",
  "myworkdayjobs.com",
  "ashbyhq.com",
  "smartrecruiters.com",
  "workable.com",
  "wellfound.com",
  "remoteok.com",
  "weworkremotely.com",
  "jobberman.com",
  "brightermonday.",
  "myjobmag.com",
  "ziprecruiter.",
  "simplyhired.",
  "monster.",
  "dice.com",
  "otta.com",
  "builtin.com",
  "themuse.com",
  "careers.",
  "jobs.",
];

const SKIP_HOST_PARTS = [
  "facebook.com",
  "instagram.com",
  "tiktok.com",
  "pinterest.com",
  "youtube.com",
  "youtu.be",
  "reddit.com",
  "quora.com",
  "twitter.com",
  "x.com",
  "wikipedia.org",
];

export const SEARCH_EXCLUDE_DOMAINS = SKIP_HOST_PARTS.filter((part) => !part.endsWith(".")).join(",");

export interface JobSearchRequest {
  query: string;
  purpose: string;
  countryCode?: string;
}

export function countryCodeFor(location: string): string | undefined {
  const key = location.trim().toLowerCase();
  if (!key || key === "remote" || key === "anywhere" || key === "worldwide") return undefined;
  const direct = PLACE_TO_COUNTRY[key];
  if (direct) return direct;
  for (const part of key.split(",").map((item) => item.trim())) {
    const code = PLACE_TO_COUNTRY[part];
    if (code) return code;
  }
  return undefined;
}

export function buildStudentSearch(query: OpportunityQuery): JobSearchRequest {
  const place = query.remoteOnly ? "remote" : query.location.trim();
  const text = [query.role.trim(), searchKind(query), query.company.trim(), query.level ?? "", place]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .slice(0, 2000);
  const purpose = `Find current openings for "${text || "a student role"}". Only that role and place. Prefer a direct apply URL. Do not include unrelated roles.`.slice(
    0,
    2000,
  );
  const countryCode = query.remoteOnly ? undefined : (query.country ?? (place ? countryCodeFor(place) : undefined));
  return countryCode ? { query: text, purpose, countryCode } : { query: text, purpose };
}

function searchKind(query: OpportunityQuery): string {
  switch (query.programme) {
    case "nysc":
      return "NYSC";
    case "siwes":
      return "SIWES";
    case "it":
      return "industrial training";
    case null:
      break;
    default: {
      const neverProgramme: never = query.programme;
      return neverProgramme;
    }
  }
  switch (query.type) {
    case "internship":
      return "internship";
    case "opportunity":
      return "graduate scheme";
    case "job":
      return "job";
    case null:
      return "";
    default: {
      const neverType: never = query.type;
      return neverType;
    }
  }
}

export function buildJobSearch(role: string, location: string): JobSearchRequest {
  const place = location.trim();
  const query = (place ? `${role} job openings hiring ${place}` : `${role} job openings hiring`).slice(0, 2000);
  const purpose = `Find current job listings a student can apply to for the role "${role}"${
    place ? ` in ${place}` : ""
  }. Prefer pages with an application form.`.slice(0, 2000);
  const countryCode = place ? countryCodeFor(place) : undefined;
  return countryCode ? { query, purpose, countryCode } : { query, purpose };
}

const TRACKING_PARAMS = new Set(["fbclid", "gclid", "mc_cid", "mc_eid"]);

/** Stable apply link: no hash, no campaign params, no www, no trailing slash. */
export function canonicalApplyUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  parsed.hash = "";
  for (const key of [...parsed.searchParams.keys()]) {
    const name = key.toLowerCase();
    if (name.startsWith("utm_") || TRACKING_PARAMS.has(name)) parsed.searchParams.delete(key);
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, "");
  const search = parsed.searchParams.toString();
  return `${parsed.protocol}//${host}${path}${search ? `?${search}` : ""}`;
}

const INDEX_PATH = /^\/(?:jobs|job|careers|career|vacancies|opportunities)?$/i;

/** A link a student can open to one opening, not a board homepage, a search page, or a social post. */
export function isApplyUrl(url: string): boolean {
  if (!canonicalApplyUrl(url)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  if (!host || matchesHost(host, SKIP_HOST_PARTS)) return false;
  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  if (INDEX_PATH.test(path)) return false;
  return !isAggregatorSearch(parsed, host, path);
}

/**
 * Indeed /q- and /jobs searches, LinkedIn search, and Google result pages are not one posting.
 * An Indeed viewjob link, and a board URL such as greenhouse /jobs/9, still counts.
 */
function isAggregatorSearch(parsed: URL, host: string, path: string): boolean {
  const lowerPath = path.toLowerCase();
  if (lowerPath.includes("/q-") && lowerPath.includes("job")) return true;
  if (isIndeedHost(host)) {
    if (host.startsWith("smartapply.")) return false;
    if (lowerPath.includes("/viewjob")) return false;
    if (parsed.searchParams.has("jk") || parsed.searchParams.has("vjk")) return false;
    return true;
  }
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
    return lowerPath.includes("/search") || parsed.searchParams.has("keywords");
  }
  if (isGoogleHost(host)) {
    return lowerPath === "/search" || lowerPath.startsWith("/search/") || lowerPath === "/url" || lowerPath.startsWith("/url/");
  }
  return false;
}

function isIndeedHost(host: string): boolean {
  return host === "indeed.com" || host.endsWith(".indeed.com");
}

function isGoogleHost(host: string): boolean {
  return host === "google.com" || host.startsWith("google.") || /\.google(?:\.[a-z]{2,3})+$/.test(host);
}

/** Case-insensitive title and company, with inner whitespace collapsed. */
export function openingTitleKey(title: string, company: string): string {
  const foldedTitle = foldLabel(title);
  const foldedCompany = foldLabel(company);
  if (!foldedTitle || !foldedCompany) return "";
  return `${foldedTitle}|${foldedCompany}`;
}

/**
 * True when this opening is new. The same apply URL, or the same title at the same company, is one job
 * even when a board and the employer's own site both returned it.
 */
export function takeOpening(
  seenUrl: Set<string>,
  seenTitle: Set<string>,
  title: string,
  company: string,
  url: string,
): boolean {
  const canonical = canonicalApplyUrl(url);
  const titleKey = openingTitleKey(title, company);
  if ((canonical && seenUrl.has(canonical)) || (titleKey && seenTitle.has(titleKey))) return false;
  if (canonical) seenUrl.add(canonical);
  if (titleKey) seenTitle.add(titleKey);
  return true;
}

function sourcePreference(url: string): number {
  const host = hostnameOf(url);
  if (matchesHost(host, ATS_HOST_PARTS)) return 0;
  if (matchesHost(host, PREFERRED_HOST_PARTS)) return 1;
  return 2;
}

function foldLabel(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

export function selectListings(hits: readonly SearchHit[], limit: number): ListingDraft[] {
  const usable = hits.filter((hit) => hit.title && canonicalApplyUrl(hit.url) && isApplyUrl(hit.url));
  const ordered = [...usable].sort((left, right) => sourcePreference(left.url) - sourcePreference(right.url));
  const seenUrl = new Set<string>();
  const seenTitle = new Set<string>();
  const chosen: SearchHit[] = [];
  for (const hit of ordered) {
    if (!takeOpening(seenUrl, seenTitle, hit.title, hit.siteName, hit.url)) continue;
    chosen.push(hit);
    if (chosen.length >= limit) break;
  }
  return chosen.map((hit) => ({
    title: hit.title.replace(/\s+/g, " ").trim(),
    siteName: hit.siteName || hostnameOf(hit.url),
    url: hit.url,
    snippet: hit.snippet.replace(/\s+/g, " ").trim().slice(0, 240),
    ...(hit.posted ? { posted: hit.posted } : {}),
  }));
}

export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function matchesHost(hostname: string, parts: readonly string[]): boolean {
  return parts.some((part) => {
    if (part.endsWith(".")) return hostname.includes(part);
    return hostname === part || hostname.endsWith(`.${part}`);
  });
}
