import type { OpportunityQuery } from "../opportunities/types.js";
import type { ListingDraft, SearchHit } from "../types.js";
import { isEmployerHost, isKnownEmployerHost, isOfficialCareersPage } from "./employers.js";
import { stageLabel } from "./slots.js";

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
  "avature.net",
  "oraclecloud.com",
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
  // Re-posting aggregators: scraped copies that send students through redirects instead of the real posting.
  "jooble.",
  "careerjet.",
  "jobrapido.",
  "talent.com",
  "jobsora.",
  "whatjobs.",
  "jobleads.",
  "learn4good.com",
  "neuvoo.",
  "jobtome.",
  "trovit.",
  "jobisjob.",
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
  /** Restrict results to these hosts. Sent as include_domains, which replaces the deprecated site: operator. */
  includeDomains?: string[];
  /** "Posted today" or "this week" asks. Exa sends it as startPublishedDate; other readers ignore it. */
  postedWithinHours?: number;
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
  const role = query.role.trim();
  const company = query.company.trim();
  const industry = query.industry?.trim() ?? "";
  const kind = searchKind(query);
  const workplace = query.workplace && query.workplace !== "remote" ? query.workplace : "";
  const text = [role, industry, kind, company, query.level ?? "", workplace, place].filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 2000);
  const required = [
    role ? `role ${role}` : "",
    company ? `company ${company}` : "",
    kind ? `type ${kind}` : "",
    place ? `place ${place}` : "",
  ].filter(Boolean);
  const held = required.length > 0 ? `Keep ${required.join(", ")}. An open slot can vary. ` : "";
  const purpose = `Find current openings for "${text || "a student role"}". ${held}Prefer a direct apply URL. Do not include unrelated openings.`.slice(
    0,
    2000,
  );
  const countryCode = query.remoteOnly ? undefined : (query.country ?? (place ? countryCodeFor(place) : undefined));
  const request: JobSearchRequest = countryCode ? { query: text, purpose, countryCode } : { query: text, purpose };
  if (query.posted && query.posted.hours > 0) request.postedWithinHours = query.posted.hours;
  return request;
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
  if (query.stage) return stageLabel(query.stage);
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

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "twclid",
  "ttclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "_hsenc",
  "_hsmi",
  "mkt_tok",
]);

/** Stable apply link: no hash, no campaign params, no www, no trailing slash. */
export function canonicalApplyUrl(url: string): string {
  return normalizeApplyUrl(url, false);
}

/** The URL that returned HTTP 200. Tracking is removed. www stays, because stripping it can 301 forever. */
export function settledApplyUrl(url: string): string {
  return normalizeApplyUrl(url, true);
}

function normalizeApplyUrl(url: string, keepWww: boolean): string {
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
  const host = (keepWww ? parsed.hostname : parsed.hostname.replace(/^www\./, "")).toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, "");
  const search = parsed.searchParams.toString();
  return `${parsed.protocol}//${host}${path}${search ? `?${search}` : ""}`;
}

const INDEX_PATH = /^\/(?:jobs|job|careers|career|vacancies|opportunities|home|index(?:\.html?)?)?$/i;
const BARE_LAST = /^(?:careers?|jobs?|job|vacancies|opportunities|openings|positions|roles|search|home|index(?:\.html?)?)$/i;

/** A direct posting link with campaign parameters removed. Empty when the URL is not one opening. */
export function cleanApplyUrl(url: string): string {
  const clean = canonicalApplyUrl(url);
  return clean && isListingLink(clean) ? clean : "";
}

/**
 * One opening a student can open. A board homepage, a careers index, and a search page are not.
 * An ATS path such as /jobs/9 still counts: the last segment is the role, not the word jobs.
 */
/** One Avature posting: /careers/JobDetail/<slug>/<id>. A SearchJobs page is not one. */
export function isAvatureJobDetail(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  if (host !== "avature.net" && !host.endsWith(".avature.net")) return false;
  return /\/jobdetail\/[^/]+\/\d+\/?$/i.test(parsed.pathname);
}

function isAvatureSearchPage(parsed: URL): boolean {
  return /\/searchjobs(?:\/|$)/i.test(parsed.pathname) && !/\/jobdetail\//i.test(parsed.pathname);
}

export function isListingLink(url: string): boolean {
  if (!isApplyUrl(url)) return false;
  if (isAvatureJobDetail(url)) return true;
  let parsed: URL;
  try {
    parsed = new URL(canonicalApplyUrl(url) || url);
  } catch {
    return false;
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length === 0) return false;
  const last = parts[parts.length - 1] ?? "";
  if (BARE_LAST.test(last) && !parts.some((part) => /^\d{5,}$/.test(part))) return false;
  return true;
}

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
  if (isAvatureSearchPage(parsed)) return false;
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
    return !/^\/jobs\/view\/[^/]+/.test(lowerPath);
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

/** Case-insensitive title and company. A city keeps two offices of the same role apart. */
function openingTitleKey(title: string, company: string, location = ""): string {
  const foldedTitle = foldLabel(title);
  const foldedCompany = foldLabel(company);
  if (!foldedTitle || !foldedCompany) return "";
  const place = locationKey(location);
  return place ? `${foldedTitle}|${foldedCompany}|${place}` : `${foldedTitle}|${foldedCompany}`;
}

/**
 * True when this opening is new. The same apply URL, the same title at the same company and city,
 * or the same title, city, and requisition id, is one job.
 */
export function takeOpening(
  seenUrl: Set<string>,
  seenTitle: Set<string>,
  title: string,
  company: string,
  url: string,
  location = "",
  seenReq?: Set<string>,
): boolean {
  const canonical = canonicalApplyUrl(url);
  const titleKey = openingTitleKey(title, company, location);
  const reqKey = openingReqKey(title, location, url);
  const reqs = seenReq ?? new Set<string>();
  if ((canonical && seenUrl.has(canonical)) || (titleKey && seenTitle.has(titleKey)) || (reqKey && reqs.has(reqKey))) return false;
  if (canonical) seenUrl.add(canonical);
  if (titleKey) seenTitle.add(titleKey);
  if (reqKey) reqs.add(reqKey);
  return true;
}

/** Digits or a board id shared by the same opening on the company site and an aggregator. */
export function requisitionId(url: string): string {
  const query = /[?&](?:gh_jid|jk|vjk|jobid|job_id|requisitionid|reqid|req|rid)=([a-z0-9_-]{3,})/i.exec(url);
  if (query?.[1]) return query[1].toLowerCase();
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url;
  }
  const jobs = /\/jobs\/(\d{3,})(?:\/|$)/i.exec(path);
  if (jobs?.[1]) return jobs[1];
  const detail = /\/jobdetail\/[^/]+\/(\d{3,})(?:\/|$)/i.exec(path);
  return detail?.[1]?.toLowerCase() ?? "";
}

function openingReqKey(title: string, location: string, url: string): string {
  const id = requisitionId(url);
  const name = foldLabel(title);
  const place = locationKey(location);
  if (!id || !name || !place) return "";
  return `${name}|${place}|${id}`;
}

const COUNTRY_PHRASES = new Set([
  "nigeria",
  "kenya",
  "ghana",
  "south africa",
  "united kingdom",
  "england",
  "united states",
  "canada",
  "india",
  "germany",
  "france",
  "australia",
  "netherlands",
  "ireland",
  "uganda",
  "tanzania",
  "rwanda",
  "egypt",
  "uae",
]);

const CITY_PHRASES = Object.keys(PLACE_TO_COUNTRY)
  .filter((key) => key.length > 2 && !COUNTRY_PHRASES.has(key))
  .sort((left, right) => right.length - left.length);

function locationKey(value: string): string {
  const folded = foldLabel(value);
  if (!folded) return "";
  for (const phrase of CITY_PHRASES) {
    if (hasPhrase(folded, phrase)) return phrase;
  }
  return "";
}

function hasPhrase(hay: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(hay);
}

const BOARD_HOST_PARTS = [
  "indeed.",
  "glassdoor.",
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
];

/**
 * Which copy of one opening to keep. The company's own careers page, then its ATS board,
 * then a job board, then any other page, and a LinkedIn post last.
 * A board host is never the employer's careers site, even when the site name is "LinkedIn".
 */
export function linkPreference(url: string, company = ""): number {
  const host = hostnameOf(url).replace(/^www\./, "");
  if (matchesHost(host, ["linkedin.com"])) return 4;
  if (matchesHost(host, ATS_HOST_PARTS)) return 1;
  if (matchesHost(host, BOARD_HOST_PARTS)) return 2;
  if (company ? isEmployerHost(host, company) : isKnownEmployerHost(host)) return 0;
  if (matchesHost(host, PREFERRED_HOST_PARTS)) return 2;
  return 3;
}

/** A LinkedIn /jobs/view posting. Applying needs the student's LinkedIn login. */
export function isLinkedInJobUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  return (host === "linkedin.com" || host.endsWith(".linkedin.com")) && parsed.pathname.toLowerCase().includes("/jobs/view");
}

/**
 * Keep one copy of each opening: the same apply URL, or the same title at the same company.
 * Items are tried in link preference order, then the tie order, so the kept copy is the company's own.
 */
export function dedupeOpenings<T>(
  items: readonly T[],
  read: (item: T) => { title: string; company: string; url: string; location?: string },
  company = "",
  tie: (left: T, right: T) => number = () => 0,
): T[] {
  const ordered = [...items].sort(
    (left, right) => linkPreference(read(left).url, company) - linkPreference(read(right).url, company) || tie(left, right),
  );
  const seenUrl = new Set<string>();
  const seenTitle = new Set<string>();
  const seenReq = new Set<string>();
  return ordered.filter((item) => {
    const fields = read(item);
    return takeOpening(seenUrl, seenTitle, fields.title, fields.company, fields.url, fields.location ?? "", seenReq);
  });
}

const JUNK_TEXT = /\b(?:store\s*locators?|all\s+locations|locations?\s+dashboard|site\s*maps?|help\s*cent(?:er|re)|contact\s+us)\b/i;
const JUNK_PATH = /\/(?:support|help|maps?|store-locator|stores|locations|contact|login|signin|sign-in|dashboard)(?:\/|$)/i;
const CAREERS_PATH = /\/(?:careers?|jobs?|job|vacancies|openings|positions|roles)(?:\/|$)/i;
const APPLY_SIGNAL = /\b(?:apply now|apply today|job application|we(?:'re| are) hiring|job posting|job opening|open role|vacancy|vacancies)\b/i;
const BLOG_HOSTS = [
  "opportunitiesforyouth.org",
  "opportunitydesk.org",
  "opportunitiesforafricans.com",
  "afterschoolafrica.com",
  "medium.com",
  "substack.com",
];
const LANDING_SEGMENT = /^(?:careers?|jobs?|early-?careers?|university|students?|campus|graduates?|internships?|programmes?|programs?|search|locations?)$/i;
const AGGREGATOR_TITLE = /\b\d[\d,]*\+?\s+(?:\S+\s+){0,6}jobs\b|^(?:careers?|internships?|jobs?|early careers?|university (?:programmes?|programs?|careers))$/i;

/** A real posting: an ATS, careers page, job board, or a page that reads like an application. */
export function isJobPosting(hit: { url: string; title?: string; snippet?: string }): boolean {
  if (!isApplyUrl(hit.url)) return false;
  if (isAvatureJobDetail(hit.url)) return true;
  let parsed: URL;
  try {
    parsed = new URL(hit.url);
  } catch {
    return false;
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  const readable = `${hit.title ?? ""} ${hit.snippet ?? ""} ${path.replace(/[-_]+/g, " ")}`;
  if (JUNK_TEXT.test(readable) || JUNK_PATH.test(path)) return false;
  if (AGGREGATOR_TITLE.test(hit.title ?? "")) return false;
  if (host === "metacareers.com" && /\/job_details\/\d+/.test(path)) return true;
  if (matchesHost(host, BLOG_HOSTS)) return false;
  if (isYcCatalogRole(parsed, hit.title ?? "")) return true;
  if (isGreenhouseJobLink(parsed, hit.title ?? "")) return true;
  if (isGenericLanding(path)) return false;
  if (matchesHost(host, ATS_HOST_PARTS)) return isSpecificRolePath(path);
  if (isOfficialCareersPage(host, CAREERS_PATH.test(`${path}/`))) return true;
  if (CAREERS_PATH.test(`${path}/`)) return true;
  if (isJobBoardPosting(host, path, parsed)) return true;
  return APPLY_SIGNAL.test(`${hit.title ?? ""} ${hit.snippet ?? ""}`);
}

/**
 * Stripe's public board links each opening as /jobs/search?gh_jid=id.
 * That path looks like a search page, but the id is one Greenhouse job.
 */
function isGreenhouseJobLink(parsed: URL, title: string): boolean {
  const id = parsed.searchParams.get("gh_jid") ?? "";
  return /^\d{3,}$/.test(id) && title.trim().length > 1;
}

/** A catalog role on a YC company jobs page. The role query keeps each title as its own posting. */
function isYcCatalogRole(parsed: URL, title: string): boolean {
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  if (host !== "ycombinator.com") return false;
  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  if (!/^\/companies\/[^/]+\/jobs$/.test(path)) return false;
  return parsed.searchParams.has("role") && title.trim().length > 0;
}

function isGenericLanding(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return true;
  const last = parts[parts.length - 1] ?? "";
  if (!LANDING_SEGMENT.test(last)) return false;
  return !parts.some((part) => /^\d{5,}$/.test(part));
}

function isSpecificRolePath(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  if (parts.length < 2) return false;
  const last = parts[parts.length - 1] ?? "";
  if (LANDING_SEGMENT.test(last)) return false;
  return last.length >= 1;
}

function isJobBoardPosting(host: string, path: string, parsed: URL): boolean {
  const lowerPath = path.toLowerCase();
  if (host === "jobberman.com" || host.endsWith(".jobberman.com")) return lowerPath.includes("/listings/");
  if (isIndeedHost(host)) return lowerPath.includes("/viewjob") || parsed.searchParams.has("jk") || parsed.searchParams.has("vjk");
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return lowerPath.includes("/jobs/view");
  if (host === "remotive.com" || host.endsWith(".remotive.com")) return /\/remote-jobs\/[^/]+\/[^/]+/.test(lowerPath);
  if (host === "remoteok.com") return /\/remote-jobs\/[^/]+/.test(lowerPath);
  if (host.startsWith("jobs.") || host.startsWith("careers.") || host.startsWith("apply.")) return path.length > 1;
  return false;
}

function foldLabel(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

export function selectListings(hits: readonly SearchHit[], limit: number, company = ""): ListingDraft[] {
  const usable = hits.filter((hit) => hit.title && canonicalApplyUrl(hit.url) && isJobPosting(hit));
  const chosen = dedupeOpenings(
    usable,
    (hit) => ({ title: hit.title, company: hit.siteName, url: hit.url, location: hit.snippet }),
    company,
  ).slice(0, Math.max(0, limit));
  return chosen.map((hit) => ({
    title: hit.title.replace(/\s+/g, " ").trim(),
    siteName: hit.siteName || hostnameOf(hit.url),
    url: hit.url,
    snippet: hit.snippet.replace(/\s+/g, " ").trim().slice(0, 240),
    ...(hit.posted ? { posted: hit.posted } : {}),
    ...(hit.atsOpen ? { atsOpen: true } : {}),
    ...(hit.atsUpdated ? { atsUpdated: hit.atsUpdated } : {}),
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
