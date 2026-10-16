import { assertNever } from "../assert-never.js";
import type { IngestedPosting, OpportunityQuery } from "../opportunities/types.js";
import {
  postingsFromAshby,
  postingsFromBamboo,
  postingsFromGreenhouse,
  postingsFromLever,
  postingsFromSmartRecruiters,
} from "../sources/ats.js";
import { asRecord, idField, objectArray, stringField } from "../sources/json.js";
import { parsePostedAt, postedPhrase } from "../sources/posted.js";
import type { SourceSpec } from "../sources/types.js";
import { searchThresholds } from "../harness/runtime-config.js";
import type { SearchHit } from "../types.js";
import { fetchAvatureListings, type AvatureReader } from "./avature.js";
import { jsonBoardRows, type BoardRow } from "./board-catalog.js";
import { looksLikeInternship, rolePhrases, roleRelevance, specificRolePhrase, textMatchesPlace } from "./constraints.js";
import { noteVisit } from "./diagnostics.js";
import { avatureBoard } from "./employers.js";
import { guestJobPostingUrl, linkedInJobId, parseLinkedInApplyTarget } from "./linkedin-apply.js";
import { LINKEDIN_GUEST_HEADERS, linkedInSearchUrl } from "./linkedin.js";
import {
  activeSlowBoardFile,
  freshSlowBoardJobs,
  META_LINKEDIN_COMPANY_ID,
  readSlowBoardJobs,
  type SlowBoardJob,
} from "./slow-board.js";

/** A normal browser UA. Workday and Cloudflare reject an empty or library UA. */
export const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

const FANOUT_LIMIT = 36;
const FANOUT_CONCURRENCY = 8;
const REQUEST_TIMEOUT_MS = 2_500;
const PER_BOARD = 20;
const ORACLE_PAGE = 40;
const GOOGLE_RESULTS = "https://www.google.com/about/careers/applications/jobs/results/";
const META_SEARCH = "https://www.metacareers.com/jobsearch/";
/** CareersJobSearchResultsV2DataQuery from the public Meta job search page. */
const META_DOC_ID = "27129360303422352";
const META_QUERY_NAME = "CareersJobSearchResultsV2DataQuery";

export async function fetchKnownBoard(
  board: BoardRow,
  fetchImpl: typeof fetch,
  query: OpportunityQuery | null,
  reader?: AvatureReader | null,
): Promise<SearchHit[]> {
  const role = query?.role.trim() ?? "";
  const internship = query?.type === "internship" || query?.stage === "internship";
  switch (board.kind) {
    case "greenhouse":
      return readSlug(fetchImpl, board, greenhouseUrl(board.slug), (body) => postingsFromGreenhouse(spec(board), body), role);
    case "lever":
      return readSlug(fetchImpl, board, leverUrl(board.slug), (body) => postingsFromLever(spec(board), body), role);
    case "ashby":
      return readSlug(fetchImpl, board, ashbyUrl(board.slug), (body) => postingsFromAshby(spec(board), body), role);
    case "smartrecruiters":
      return readSlug(
        fetchImpl,
        board,
        smartRecruitersUrl(board.slug),
        (body) => postingsFromSmartRecruiters(spec(board), body),
        role,
      );
    case "workday":
      return fetchWorkday(board, role, fetchImpl);
    case "oracle":
      return fetchOracle(board, role, fetchImpl, { internship });
    case "eightfold":
      return fetchEightfold(board, role, fetchImpl);
    case "avature":
      return fetchAvature(board, query, fetchImpl, reader ?? null);
    case "custom":
      if (isGoogleBoard(board)) return fetchGoogle(board.endpoint || GOOGLE_RESULTS, role, fetchImpl);
      if (isMetaBoard(board)) return fetchMeta(board, query, fetchImpl, reader ?? null);
      if (isBambooBoard(board)) return fetchBamboo(board, role, fetchImpl);
      return [];
    case "icims":
    case "taleo":
    case "successfactors":
    case "phenom":
      return [];
    default:
      return assertNever(board.kind);
  }
}

/** Title-filtered public Greenhouse, Lever, Ashby, and SmartRecruiters boards. */
export async function fetchRoleAcrossBoards(input: { role: string; fetchImpl: typeof fetch }): Promise<SearchHit[]> {
  const boards = jsonBoardRows().slice(0, searchThresholds().fanoutLimit);
  const batches = await mapPool(boards, FANOUT_CONCURRENCY, (board) =>
    fetchKnownBoard(board, input.fetchImpl, roleQuery(input.role), null).catch(() => [] as SearchHit[]),
  );
  const hits: SearchHit[] = [];
  for (const batch of batches) {
    for (const hit of batch) {
      if (!titleMatches(hit.title, input.role)) continue;
      hits.push(hit);
      if (hits.length >= FANOUT_LIMIT * 4) return hits;
    }
  }
  return hits;
}

export function titleMatches(title: string, role: string): boolean {
  if (!specificRolePhrase(role)) return true;
  return roleRelevance(title, "", role) >= searchThresholds().relevanceCutoff;
}

async function fetchAvature(
  board: BoardRow,
  query: OpportunityQuery | null,
  fetchImpl: typeof fetch,
  reader: AvatureReader | null,
): Promise<SearchHit[]> {
  const configured = avatureBoard(board.name);
  const searchUrl = configured?.searchUrl ?? `https://${board.host}/careers/SearchJobs`;
  return fetchAvatureListings({
    searchUrl,
    organisation: board.name,
    query,
    fetchImpl,
    reader,
  });
}

export async function fetchWorkday(board: BoardRow, role: string, fetchImpl: typeof fetch): Promise<SearchHit[]> {
  const site = board.site || board.slug;
  const url = `https://${board.host}/wday/cxs/${encodeURIComponent(board.slug)}/${encodeURIComponent(site)}/jobs`;
  const body = { appliedFacets: {}, limit: PER_BOARD, offset: 0, searchText: role || board.name };
  const payload = await postJson(fetchImpl, url, "workday", body);
  const record = asRecord(payload);
  const jobs = record ? objectArray(record.jobPostings) : null;
  if (!jobs) return [];
  const hits: SearchHit[] = [];
  for (const job of jobs) {
    const title = stringField(job, "title");
    const external = stringField(job, "externalPath");
    if (!title || !external) continue;
    const path = external.startsWith("/") ? external : `/${external}`;
    hits.push(
      openHit({
        title,
        siteName: board.name,
        url: `https://${board.host}/${site}${path}`,
        snippet: stringField(job, "locationsText"),
      }),
    );
  }
  const kept = matchingHits(hits, role);
  noteParsed("workday", url, kept.length);
  return kept;
}

export async function fetchGoogle(endpoint: string, role: string, fetchImpl: typeof fetch): Promise<SearchHit[]> {
  const url = new URL(endpoint || GOOGLE_RESULTS);
  url.searchParams.set("q", role || "jobs");
  if (url.pathname.includes("/jobs/results")) url.searchParams.set("page", "1");
  else url.searchParams.set("page_size", String(PER_BOARD));
  const target = url.toString();
  const text = await getText(fetchImpl, target, "google");
  const kept = matchingHits(parseGoogleBody(text), role);
  if (text) noteParsed("google", target, kept.length);
  return kept;
}

export async function fetchOracle(
  board: BoardRow,
  role: string,
  fetchImpl: typeof fetch,
  options?: { internship?: boolean; offset?: number; paged?: boolean },
): Promise<SearchHit[]> {
  const site = board.site || "CX_1";
  const internship = options?.internship === true;
  const offset = options?.offset ?? 0;
  const keyword = oracleKeyword(role, internship);
  const finder =
    `findReqs;siteNumber=${site},limit=${ORACLE_PAGE}` +
    (offset > 0 ? `,offset=${offset}` : "") +
    `,keyword=${encodeURIComponent(keyword)}`;
  const url =
    `https://${board.host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions` +
    `?onlyData=true&expand=requisitionList.secondaryLocations&finder=${finder}`;
  const payload = await getJson(fetchImpl, url, "oracle");
  const record = asRecord(payload);
  const items = record ? objectArray(record.items) : null;
  const first = items?.[0] ?? null;
  const jobs = first ? objectArray(first.requisitionList) : null;
  if (!jobs || !first) return [];
  const hits: SearchHit[] = [];
  for (const job of jobs) {
    const title = stringField(job, "Title") || stringField(job, "title");
    const id = idField(job, "Id") || idField(job, "id");
    if (!title || !id) continue;
    const snippet = [
      stringField(job, "ShortDescriptionStr"),
      stringField(job, "ExternalResponsibilitiesStr"),
      stringField(job, "StudyLevel"),
      stringField(job, "PrimaryLocation") || stringField(job, "primaryLocation"),
      stringField(job, "JobSchedule"),
      stringField(job, "WorkerType"),
    ]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 360);
    const hit = openHit({
      title,
      siteName: board.name,
      url: `https://${board.host}/hcmUI/CandidateExperience/en/sites/${encodeURIComponent(site)}/job/${encodeURIComponent(id)}`,
      snippet,
    });
    if (!keepOracle(hit, role, internship)) continue;
    hits.push(hit);
    if (hits.length >= PER_BOARD) break;
  }
  const total = countOf(first, "TotalJobsCount");
  if (hits.length === 0 && options?.paged !== true && total > jobs.length) {
    return fetchOracle(board, role, fetchImpl, { internship, offset: offset + jobs.length, paged: true });
  }
  noteParsed("oracle", url, hits.length);
  return hits;
}

async function fetchEightfold(board: BoardRow, role: string, fetchImpl: typeof fetch): Promise<SearchHit[]> {
  const url = `https://${board.host}/api/apply/v2/jobs?query=${encodeURIComponent(role || "jobs")}&num=${PER_BOARD}`;
  const payload = await getJson(fetchImpl, url, "eightfold");
  const record = asRecord(payload);
  const jobs = record ? (objectArray(record.jobs) ?? objectArray(record.positions) ?? objectArray(record.data)) : null;
  if (!jobs) return [];
  const hits: SearchHit[] = [];
  for (const job of jobs) {
    const title = stringField(job, "name") || stringField(job, "title");
    const id = idField(job, "id") || idField(job, "pid");
    const apply = stringField(job, "canonicalPositionUrl") || stringField(job, "url");
    const jobUrl = apply || (id ? `https://${board.host}/careers/job/${encodeURIComponent(id)}` : "");
    if (!title || !jobUrl) continue;
    hits.push(openHit({ title, siteName: board.name, url: jobUrl, snippet: stringField(job, "location") }));
  }
  const kept = matchingHits(hits, role);
  noteParsed("eightfold", url, kept.length);
  return kept;
}

function roleQuery(role: string): OpportunityQuery {
  return {
    role,
    location: "",
    type: null,
    country: null,
    level: null,
    remoteOnly: false,
    company: "",
    programme: null,
  };
}

function spec(board: BoardRow): SourceSpec {
  return {
    id: `boards:${board.slug}`,
    adapter: "greenhouse",
    organisation: board.name,
    board: board.slug,
    url: "",
    audienceHint: "general",
    query: "",
    country: "",
  };
}

function greenhouseUrl(slug: string): string {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`;
}

function leverUrl(slug: string): string {
  return `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
}

function ashbyUrl(slug: string): string {
  return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`;
}

function smartRecruitersUrl(slug: string): string {
  return `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings?limit=100`;
}

async function readSlug(
  fetchImpl: typeof fetch,
  board: BoardRow,
  url: string,
  parse: (body: unknown) => IngestedPosting[] | null,
  role: string,
): Promise<SearchHit[]> {
  const payload = await getJson(fetchImpl, url, board.kind);
  const parsed = payload === null ? [] : (parse(payload) ?? []);
  const kept = cappedMatches(parsed, role);
  if (payload !== null) noteParsed(board.kind, url, kept.length);
  return kept.map(hitFromPosting);
}

/**
 * Title matches, then the per-board cap.
 * The first 20 title matches can all be senior. Those are dropped later, and the
 * internships after them never entered the cap. When the ask is not itself senior,
 * keep the roles student eligibility will accept.
 */
function cappedMatches(postings: readonly IngestedPosting[], role: string): IngestedPosting[] {
  const matched = postings.filter((posting) => titleMatches(posting.title, role));
  if (seniorBoardTitle(role)) return matched.slice(0, PER_BOARD);
  const open = matched.filter((posting) => !seniorBoardTitle(posting.title));
  return (open.length > 0 ? open : matched).slice(0, PER_BOARD);
}

/** Same title rules as student eligibility. A senior title is dropped after the board read. */
function seniorBoardTitle(title: string): boolean {
  const value = title.toLowerCase();
  if (/intern|graduate|junior|entry[- ]level|trainee|nysc|siwes|summer analyst|early professional/.test(value)) return false;
  if (/mid-senior|director|principal|head of|\bvp\b|vice president|staff engineer/.test(value)) return true;
  return /\bsenior\b/.test(value);
}

async function fetchBamboo(board: BoardRow, role: string, fetchImpl: typeof fetch): Promise<SearchHit[]> {
  const endpoint = board.endpoint || `https://${board.slug}.bamboohr.com/careers/list`;
  let company = board.slug;
  try {
    company = new URL(endpoint).hostname.replace(/\.bamboohr\.com$/, "") || board.slug;
  } catch {
    company = board.slug;
  }
  const payload = await getJson(fetchImpl, endpoint, "bamboohr");
  const parsed =
    payload === null
      ? []
      : (postingsFromBamboo(
          {
            id: `bamboohr:${company}`,
            adapter: "bamboohr",
            organisation: board.name,
            board: company,
            url: endpoint,
            audienceHint: "general",
            query: "",
            country: "",
          },
          payload,
        ) ?? []);
  const kept = parsed.filter((posting) => titleMatches(posting.title, role)).slice(0, PER_BOARD);
  if (payload !== null) noteParsed("bamboohr", endpoint, kept.length);
  return kept.map(hitFromPosting);
}

async function fetchMeta(
  board: BoardRow,
  query: OpportunityQuery | null,
  fetchImpl: typeof fetch,
  reader: AvatureReader | null,
): Promise<SearchHit[]> {
  const role = query?.role.trim() ?? "";
  const location = query?.remoteOnly ? "" : (query?.location.trim() ?? "");
  const cacheFile = liveMetaCacheFile();
  if (cacheFile) {
    const cached = metaHitsFromCache(readSlowBoardJobs(cacheFile), role, location, Date.now());
    if (cached.length > 0) {
      noteParsed("meta-cache", cacheFile, cached.length);
      return cached;
    }
    return metaFromLinkedIn(role, location, fetchImpl);
  }
  const page = new URL(board.endpoint.includes("/jobsearch") ? board.endpoint : META_SEARCH);
  if (role) page.searchParams.set("q", role);
  const target = page.toString();
  if (reader) {
    try {
      const rendered = await reader.fetchPage(target);
      const fromPage = await metaFromRendered(rendered, role, reader);
      if (fromPage.length > 0) {
        noteParsed("meta", target, fromPage.length);
        return fromPage;
      }
    } catch {
      // The rendered page missed. The public request is the fallback.
    }
  }
  const loaded = await loadMeta(fetchImpl, target);
  let kept = matchingHits(parseMetaJobs(loaded.text), role);
  if (kept.length === 0) kept = matchingHits(await fetchMetaGraphql(fetchImpl, loaded, role), role);
  if (loaded.text || kept.length > 0) noteParsed("meta", target, kept.length);
  return kept;
}

function noteParsed(source: string, url: string, hits: number): void {
  noteVisit({ source, url, status: 200, outcome: hits > 0 ? "ok" : "empty", hits });
}

function matchingHits(hits: readonly SearchHit[], role: string): SearchHit[] {
  return hits.filter((hit) => titleMatches(hit.title, role)).slice(0, PER_BOARD);
}

function keepOracle(hit: SearchHit, role: string, internship: boolean): boolean {
  if (specificRolePhrase(role) && roleRelevance(hit.title, hit.snippet, role) === 0) return false;
  if (internship && !looksLikeInternship(`${hit.title} ${hit.snippet}`)) return false;
  return true;
}

function oracleKeyword(role: string, internship: boolean): string {
  const phrases = rolePhrases(role);
  const base = (internship ? disciplinePhrase(phrases, role) : phrases[0]) || role || "jobs";
  if (!internship || /\bintern/i.test(base)) return base;
  return `${base} internship`;
}

/**
 * Oracle ranks "data scientist internship" onto full-time Data Scientist reqs.
 * The discipline phrase "data science internship" is the one that returns the summer programs.
 */
function disciplinePhrase(phrases: readonly string[], role: string): string {
  const titleWord = /\b(?:scientist|engineer|analyst|developer|manager|designer)\b/;
  return phrases.find((phrase) => phrase !== role && !titleWord.test(phrase)) || phrases[0] || role;
}

function countOf(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isGoogleBoard(board: BoardRow): boolean {
  return (
    board.host === "careers.google.com" ||
    board.endpoint.includes("careers.google.com") ||
    board.endpoint.includes("/about/careers/applications/jobs")
  );
}

function isMetaBoard(board: BoardRow): boolean {
  return board.host === "metacareers.com" || board.endpoint.includes("metacareers.com");
}

function isBambooBoard(board: BoardRow): boolean {
  return board.endpoint.includes("bamboohr.com") || board.host.endsWith(".bamboohr.com");
}

function parseGoogleBody(text: string): SearchHit[] {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const fromJson = googleHitsFromJson(parsed);
      if (fromJson.length > 0) return fromJson;
    } catch {
      // The results page is HTML.
    }
  }
  return parseGoogleCareersHtml(text);
}

function googleHitsFromJson(payload: unknown): SearchHit[] {
  const record = asRecord(payload);
  const jobs = record ? (objectArray(record.jobs) ?? objectArray(record.results)) : null;
  if (!jobs) return [];
  const hits: SearchHit[] = [];
  for (const job of jobs) {
    const title = stringField(job, "title") || stringField(job, "name");
    const id = idField(job, "id") || idField(job, "job_id");
    const apply = stringField(job, "apply_url") || stringField(job, "url");
    const jobUrl = apply || (id ? `https://www.google.com/about/careers/applications/jobs/results/${encodeURIComponent(id)}` : "");
    if (!title || !jobUrl) continue;
    const posted = googlePosted(job);
    hits.push(openHit({ title, siteName: "Google", url: jobUrl, snippet: locationText(job), ...(posted ? { posted } : {}) }));
  }
  return hits;
}

/** Titles and result links from the public Google careers results page. */
export function parseGoogleCareersHtml(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const pattern = /<h3 class="QJPWVe">([^<]+)<\/h3>([\s\S]{0,12000}?)<a[^>]+href="(jobs\/results\/[^"?]+)/g;
  for (const match of html.matchAll(pattern)) {
    const title = decodeHtml(match[1] ?? "");
    const chunk = match[2] ?? "";
    const path = decodeHtml(match[3] ?? "");
    if (!title || !path || seen.has(path)) continue;
    seen.add(path);
    const location = /class="r0wTof[^"]*">([^<]+)/.exec(chunk)?.[1] ?? "";
    const posted = googlePosted({}, chunk);
    hits.push(
      openHit({
        title,
        siteName: "Google",
        url: `https://www.google.com/about/careers/applications/${path}`,
        snippet: decodeHtml(location),
        ...(posted ? { posted } : {}),
      }),
    );
    if (hits.length >= PER_BOARD) break;
  }
  return hits;
}

interface MetaPage {
  text: string;
  cookie: string;
}

async function loadMeta(fetchImpl: typeof fetch, url: string): Promise<MetaPage> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": BROWSER_UA,
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "none",
        "Upgrade-Insecure-Requests": "1",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const cookie = cookieHeader(response);
    if (!response.ok) {
      noteVisit({ source: "meta", url, status: response.status, outcome: blocked(response.status) ? "blocked" : "empty", hits: 0 });
      return { text: "", cookie };
    }
    return { text: await response.text(), cookie };
  } catch (error) {
    noteVisit({ source: "meta", url, status: null, outcome: timedOut(error) ? "timeout" : "error", hits: 0 });
    return { text: "", cookie: "" };
  }
}

async function fetchMetaGraphql(fetchImpl: typeof fetch, page: MetaPage, role: string): Promise<SearchHit[]> {
  const lsd = /"LSD",\[\],\{"token":"([^"]+)"\}/.exec(page.text)?.[1] ?? "";
  if (!lsd) return [];
  const variables = {
    search_input: {
      q: role || "jobs",
      divisions: [],
      offices: [],
      roles: [],
      leadership_levels: [],
      saved_jobs: [],
      saved_searches: [],
      sub_teams: [],
      teams: [],
      is_leadership: false,
      is_remote_only: false,
      sort_by_new: false,
      results_per_page: null,
    },
    viewasUserID: null,
    isLoggedIn: false,
  };
  const body = new URLSearchParams({
    av: "0",
    __user: "0",
    __a: "1",
    lsd,
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: META_QUERY_NAME,
    variables: JSON.stringify(variables),
    doc_id: META_DOC_ID,
    server_timestamps: "true",
  });
  const payload = await postForm(fetchImpl, "https://www.metacareers.com/graphql", body, {
    cookie: page.cookie,
    lsd,
    referer: META_SEARCH,
  });
  return payload ? metaHitsFromJson(payload) : [];
}

function cookieHeader(response: Response): string {
  const listed = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const joined = listed.length > 0 ? listed : [response.headers.get("set-cookie") ?? ""];
  return joined
    .map((item) => item.split(";")[0]?.trim() ?? "")
    .filter((item) => item.includes("="))
    .join("; ");
}

/** Job links from a Meta careers HTML page or a JSON job list. */
export function parseMetaJobs(body: string): SearchHit[] {
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const fromJson = metaHitsFromJson(parsed);
      if (fromJson.length > 0) return fromJson;
    } catch {
      // Fall through to the HTML link scan.
    }
  }
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const pattern = /<a\b[^>]*href="([^"]*(?:\/profile\/job_details\/|\/jobs\/)(\d+)[^"]*)"[^>]*>([\s\S]{0,800}?)<\/a>/gi;
  for (const match of body.matchAll(pattern)) {
    const href = decodeHtml(match[1] ?? "");
    const id = match[2] ?? "";
    const title = anchorTitle(match[3] ?? "");
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    hits.push(openHit({ title, siteName: "Meta", url: metaJobUrl(href, id), snippet: "" }));
    if (hits.length >= PER_BOARD) return hits;
  }
  const markdown = /\[([^\]]*)\]\(([^)\s]+)\)/g;
  for (const match of body.matchAll(markdown)) {
    const label = decodeHtml(match[1] ?? "").replace(/\s+/g, " ").trim();
    const href = decodeHtml(match[2] ?? "");
    const id = /\/(?:profile\/job_details|jobs)\/(\d+)/i.exec(href)?.[1] ?? "";
    if (!id || seen.has(id)) continue;
    const title = markdownTitle(body, match.index ?? 0, label, id);
    if (!title) continue;
    seen.add(id);
    hits.push(openHit({ title, siteName: "Meta", url: metaJobUrl(href, id), snippet: "" }));
    if (hits.length >= PER_BOARD) break;
  }
  return hits;
}

/**
 * The job card title next to the link. A numeric id, a URL, "Apply now", or a nav label is not the title.
 */
function markdownTitle(body: string, index: number, label: string, id: string): string {
  const previousJob = body.lastIndexOf("job_details/", Math.max(0, index - 1));
  const newline = previousJob >= 0 ? body.indexOf("\n", previousJob) : -1;
  const start = newline >= 0 ? newline + 1 : previousJob >= 0 ? previousJob : Math.max(0, index - 900);
  const before = body.slice(start, index);
  const lines = [...before.split("\n"), ...label.split("\n")].map(cleanLine).filter((line) => line.length > 0 && !line.includes("]("));
  return bestJobTitle(lines, id);
}

const META_NAV =
  /^(?:jobs|teams|career programs|working at meta|blog|podcasts|apply(?: now)?|learn more|see more|save(?: this search)?|share|search|filters?|hide filters|apply filters|clear filters|sort by|relevance|newest|skip to main content|sign in|log in|page \d+ of \d+|\d+\s+items)$/i;
const META_LOCATION =
  /^(?:remote(?:,\s*[a-z. ]+)?|[a-z][a-z .'-]+,\s*[a-z]{2,}(?:\s+[a-z]{2,})?)$/i;
const META_ROLE =
  /\b(?:engineer|designer|manager|intern|scientist|analyst|researcher|recruiter|director|specialist|developer|architect|consultant)\b/i;
const META_SITE_TITLE = /^(?:meta careers|careers at meta|facebook careers|careers|jobs|job search)$/i;
const META_EEO = /equal (?:employment )?opportunity|without regard to|all qualified applicants|applicants are welcome/i;

function bestJobTitle(lines: readonly string[], id: string): string {
  let best = "";
  let bestScore = 0;
  for (const line of lines) {
    const score = jobTitleScore(line, id);
    if (score > bestScore) {
      bestScore = score;
      best = line.slice(0, 160);
    }
  }
  return bestScore >= 4 ? best : "";
}

function jobTitleScore(line: string, id: string): number {
  const text = line.replace(/\s+/g, " ").trim();
  if (!text || text === id || /^\d{5,}$/.test(text)) return -10;
  if (/^https?:\/\//i.test(text) || /job_details\/\d+/i.test(text) || /^[\w.-]+\.[a-z]{2,}\//i.test(text)) return -10;
  if (META_NAV.test(text) || META_SITE_TITLE.test(text) || META_EEO.test(text)) return -10;
  if (text.length > 120) return 0;
  if (META_ROLE.test(text)) return 5;
  if (META_LOCATION.test(text)) return -8;
  return 0;
}

function cleanLine(line: string): string {
  return decodeHtml(line)
    .replace(/^[\s>*#-]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface MetaJobLink {
  id: string;
  url: string;
}

const META_DETAIL_LIMIT = 8;

async function metaFromRendered(rendered: string, role: string, reader: AvatureReader): Promise<SearchHit[]> {
  const parsed = parseMetaJobs(rendered);
  const matched = matchingHits(parsed, role);
  if (matched.length > 0) return matched;
  const known = new Set(parsed.map((hit) => jobIdFromUrl(hit.url)));
  const missing = metaJobLinks(rendered).filter((job) => !known.has(job.id)).slice(0, META_DETAIL_LIMIT);
  if (missing.length === 0) return matched;
  const detailed = await mapPool(missing, 4, async (job) => {
    try {
      const page = await reader.fetchPage(job.url);
      const title = metaPageTitle(page);
      if (!title) return null;
      return openHit({ title, siteName: "Meta", url: job.url, snippet: "" });
    } catch {
      return null;
    }
  });
  return matchingHits(
    detailed.filter((hit): hit is SearchHit => hit !== null),
    role,
  );
}

function metaJobLinks(body: string): MetaJobLink[] {
  const links: MetaJobLink[] = [];
  const seen = new Set<string>();
  const pattern = /(?:https?:\/\/[^)\s"'<>]*?)?\/(?:profile\/job_details|jobs)\/(\d+)/gi;
  for (const match of body.matchAll(pattern)) {
    const id = match[1] ?? "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const raw = match[0] ?? "";
    const href = raw.startsWith("http") ? raw : `/profile/job_details/${id}`;
    links.push({ id, url: metaJobUrl(href, id) });
  }
  return links;
}

function jobIdFromUrl(url: string): string {
  return /\/(?:profile\/job_details|jobs)\/(\d+)/i.exec(url)?.[1] ?? "";
}

function metaPageTitle(body: string): string {
  const fromDocument = metaDocumentTitle(body);
  if (fromDocument) return fromDocument;
  const fromLd = metaJsonLdTitle(body);
  if (fromLd) return fromLd;
  const headings = [...body.matchAll(/<h[1-3][^>]*>([\s\S]{0,200}?)<\/h[1-3]>/gi)].map((match) =>
    cleanLine((match[1] ?? "").replace(/<[^>]+>/g, " ")),
  );
  const fromHeading = bestJobTitle(headings, "");
  if (fromHeading) return fromHeading;
  const lines = body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:div|h[1-6]|p|li|span)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .split("\n")
    .map(cleanLine)
    .filter((line) => line.length > 0)
    .slice(0, 40);
  return bestJobTitle(lines, "");
}

/** The bot sets the path at startup. A search outside the bot, including the eval, uses the same data file. */
function liveMetaCacheFile(): string | null {
  return activeSlowBoardFile();
}

function metaHitsFromCache(jobs: readonly SlowBoardJob[], role: string, location: string, now: number): SearchHit[] {
  const hits = freshSlowBoardJobs(jobs, now).map((job) =>
    openHit({ title: job.title, siteName: "Meta", url: job.url, snippet: job.location }),
  );
  return matchingHits(hits, role).filter((hit) => textMatchesPlace(`${hit.title} ${hit.snippet}`, location));
}

/** Keywords plus LinkedIn's Meta company id. */
function metaLinkedInUrl(role: string, location: string): string {
  return linkedInSearchUrl({
    keywords: role || "jobs",
    location,
    now: Date.now(),
    companyId: META_LINKEDIN_COMPANY_ID,
    internship: /\bintern/i.test(role),
  });
}

/** The company name, for when the company-id filter comes back empty. */
function metaLinkedInNameUrl(role: string, location: string): string {
  const asked = role.trim();
  return linkedInSearchUrl({
    keywords: asked ? `Meta ${asked}` : "Meta",
    location,
    now: Date.now(),
    internship: /\bintern/i.test(role),
  });
}

/** Guest search for Meta. Only metacareers job links are kept. */
async function metaFromLinkedIn(role: string, location: string, fetchImpl: typeof fetch): Promise<SearchHit[]> {
  const byIdUrl = metaLinkedInUrl(role, location);
  const byId = keepMetaGuest(await metaGuestHits(byIdUrl, fetchImpl), role, location);
  noteParsed("meta-linkedin", byIdUrl, byId.length);
  if (byId.length > 0) return byId;
  const byNameUrl = metaLinkedInNameUrl(role, location);
  const byName = keepMetaGuest(await metaGuestHits(byNameUrl, fetchImpl), role, location);
  noteParsed("meta-linkedin", byNameUrl, byName.length);
  return byName;
}

function keepMetaGuest(hits: readonly SearchHit[], role: string, location: string): SearchHit[] {
  return matchingHits(hits, role).filter((hit) => textMatchesPlace(`${hit.title} ${hit.snippet}`, location));
}

async function metaGuestHits(url: string, fetchImpl: typeof fetch): Promise<SearchHit[]> {
  const html = await readGuest(url, fetchImpl);
  if (!html) return [];
  const cards = metaGuestCards(html);
  const hits: SearchHit[] = [];
  const pending: MetaGuestCard[] = [];
  for (const card of cards) {
    if (!/\bmeta\b/i.test(card.company)) continue;
    if (card.careersUrl) {
      hits.push(openHit({ title: card.title, siteName: "Meta", url: card.careersUrl, snippet: card.location }));
      continue;
    }
    pending.push(card);
  }
  const resolved = await mapPool(pending.slice(0, 6), 3, async (card) => {
    const id = linkedInJobId(card.linkedInUrl);
    if (!id) return null;
    const posting = await readGuest(guestJobPostingUrl(id), fetchImpl);
    const target = posting ? parseLinkedInApplyTarget(posting, card.linkedInUrl) : null;
    if (target?.kind !== "external" || !/metacareers\.com\/.*\/job_details\/\d+/i.test(target.url)) return null;
    return openHit({ title: card.title, siteName: "Meta", url: target.url, snippet: card.location });
  });
  for (const hit of resolved) {
    if (hit) hits.push(hit);
  }
  return hits;
}

interface MetaGuestCard {
  title: string;
  company: string;
  location: string;
  careersUrl: string;
  linkedInUrl: string;
}

function metaGuestCards(html: string): MetaGuestCard[] {
  const cards: MetaGuestCard[] = [];
  for (const block of html.split(/<li\b/i).slice(1)) {
    const title = guestText(block.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1] ?? "");
    const company = guestText(block.match(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i)?.[1] ?? "");
    const location = guestText(block.match(/job-search-card__location[^>]*>([\s\S]*?)<\//i)?.[1] ?? "");
    const linkedInUrl = block.match(/href="(https:[^"]*linkedin\.com\/jobs\/view\/[^"?#]+)/i)?.[1] ?? "";
    if (!title) continue;
    cards.push({
      title,
      company,
      location,
      careersUrl: firstMetaCareersUrl(block),
      linkedInUrl: decodeHtml(linkedInUrl),
    });
  }
  return cards;
}

function firstMetaCareersUrl(html: string): string {
  const decoded = decodeHtml(html);
  const direct = /https?:\/\/(?:www\.)?metacareers\.com\/[^\s"'<>]+/i.exec(decoded)?.[0] ?? "";
  if (/\/job_details\/\d+/.test(direct)) return direct;
  for (const match of decoded.matchAll(/href=["']([^"']+)["']/gi)) {
    const href = match[1] ?? "";
    try {
      const parsed = new URL(href, "https://www.linkedin.com");
      const wrapped = parsed.searchParams.get("url") || parsed.searchParams.get("externalApply") || "";
      if (/metacareers\.com/i.test(wrapped) && /\/job_details\/\d+/.test(wrapped)) return wrapped;
    } catch {
      // The next href may still be a careers link.
    }
  }
  return "";
}

function guestText(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

async function readGuest(url: string, fetchImpl: typeof fetch): Promise<string> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: LINKEDIN_GUEST_HEADERS,
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return "";
    return await response.text();
  } catch {
    return "";
  }
}

function metaDocumentTitle(body: string): string {
  for (const raw of [metaTag(body, "og:title"), htmlTitle(body)]) {
    const title = cleanLine(raw).replace(/\s*[|–—-]\s*Meta Careers\s*$/i, "").trim();
    if (usableMetaTitle(title)) return title.slice(0, 160);
  }
  return "";
}

function metaJsonLdTitle(body: string): string {
  const pattern = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of body.matchAll(pattern)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      const title = jobPostingTitle(JSON.parse(raw) as unknown);
      if (usableMetaTitle(title)) return title.slice(0, 160);
    } catch {
      // A broken script does not hide a later JobPosting block.
    }
  }
  return "";
}

function jobPostingTitle(value: unknown): string {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = jobPostingTitle(item);
      if (found) return found;
    }
    return "";
  }
  const record = asRecord(value);
  if (!record) return "";
  if (isJobPostingType(record["@type"])) return stringField(record, "title") || stringField(record, "name");
  if (record["@graph"] !== undefined) return jobPostingTitle(record["@graph"]);
  return "";
}

function isJobPostingType(value: unknown): boolean {
  const types = Array.isArray(value) ? value : [value];
  return types.some((item) => typeof item === "string" && item.toLowerCase() === "jobposting");
}

function usableMetaTitle(title: string): boolean {
  if (!title || META_SITE_TITLE.test(title) || META_NAV.test(title) || META_EEO.test(title)) return false;
  if (title.length > 160) return false;
  return META_ROLE.test(title);
}

function htmlTitle(body: string): string {
  return /<title[^>]*>([\s\S]{0,200}?)<\/title>/i.exec(body)?.[1] ?? "";
}

function metaTag(body: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`, "i"),
  ];
  for (const pattern of patterns) {
    const found = pattern.exec(body)?.[1] ?? "";
    if (found) return found;
  }
  return "";
}

function metaHitsFromJson(payload: unknown): SearchHit[] {
  const jobs = metaJobRecords(payload);
  if (!jobs) return [];
  const hits: SearchHit[] = [];
  for (const job of jobs) {
    const title = stringField(job, "title") || stringField(job, "name");
    const id = idField(job, "id") || idField(job, "job_id");
    if (!title || !id) continue;
    const apply = stringField(job, "url") || stringField(job, "apply_url");
    hits.push(openHit({ title, siteName: "Meta", url: apply || metaJobUrl("", id), snippet: metaPlace(job) }));
    if (hits.length >= PER_BOARD) break;
  }
  return hits;
}

function metaJobRecords(payload: unknown): Record<string, unknown>[] | null {
  const record = asRecord(payload);
  const data = asRecord(record?.data);
  const featured = asRecord(data?.job_search_with_featured_jobs_v2) ?? asRecord(record?.job_search_with_featured_jobs_v2);
  const featuredJobs = featured ? objectArray(featured.all_jobs) : null;
  if (featuredJobs && featuredJobs.length > 0) return featuredJobs;
  if (!record) return objectArray(payload);
  return objectArray(record.jobs) ?? objectArray(record.results) ?? objectArray(record.data);
}

function metaPlace(job: Record<string, unknown>): string {
  const locations = job.locations;
  if (Array.isArray(locations)) {
    const names = locations.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    if (names.length > 0) return names.join(", ");
  }
  return locationText(job);
}

function metaJobUrl(href: string, id: string): string {
  const clean = (href.split("?")[0] ?? href).trim();
  if (clean.startsWith("http")) return clean;
  if (clean.startsWith("/")) return `https://www.metacareers.com${clean}`;
  return `https://www.metacareers.com/profile/job_details/${encodeURIComponent(id)}`;
}

function anchorTitle(inner: string): string {
  const lines = inner
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:div|h[1-6]|p|li|span)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .split("\n")
    .map(cleanLine)
    .filter((line) => line.length > 0);
  return bestJobTitle(lines, "");
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function getText(fetchImpl: typeof fetch, url: string, source: string): Promise<string> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "text/html, application/json", "User-Agent": BROWSER_UA },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      noteVisit({ source, url, status: response.status, outcome: blocked(response.status) ? "blocked" : "empty", hits: 0 });
      return "";
    }
    return await response.text();
  } catch (error) {
    noteVisit({ source, url, status: null, outcome: timedOut(error) ? "timeout" : "error", hits: 0 });
    return "";
  }
}

async function getJson(fetchImpl: typeof fetch, url: string, source: string): Promise<unknown | null> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": BROWSER_UA },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      noteVisit({ source, url, status: response.status, outcome: blocked(response.status) ? "blocked" : "empty", hits: 0 });
      return null;
    }
    return (await response.json()) as unknown;
  } catch (error) {
    noteVisit({ source, url, status: null, outcome: timedOut(error) ? "timeout" : "error", hits: 0 });
    return null;
  }
}

async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  body: URLSearchParams,
  extra: { cookie: string; lsd: string; referer: string },
): Promise<unknown | null> {
  try {
    const headers: Record<string, string> = {
      Accept: "*/*",
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://www.metacareers.com",
      Referer: extra.referer,
      "User-Agent": BROWSER_UA,
      "X-FB-Friendly-Name": META_QUERY_NAME,
      "X-FB-LSD": extra.lsd,
    };
    if (extra.cookie) headers.Cookie = extra.cookie;
    const response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: body.toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      noteVisit({ source: "meta", url, status: response.status, outcome: blocked(response.status) ? "blocked" : "empty", hits: 0 });
      return null;
    }
    return (await response.json()) as unknown;
  } catch (error) {
    noteVisit({ source: "meta", url, status: null, outcome: timedOut(error) ? "timeout" : "error", hits: 0 });
    return null;
  }
}

async function postJson(fetchImpl: typeof fetch, url: string, source: string, body: unknown): Promise<unknown | null> {
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": BROWSER_UA },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      noteVisit({ source, url, status: response.status, outcome: blocked(response.status) ? "blocked" : "empty", hits: 0 });
      return null;
    }
    return (await response.json()) as unknown;
  } catch (error) {
    noteVisit({ source, url, status: null, outcome: timedOut(error) ? "timeout" : "error", hits: 0 });
    return null;
  }
}

function blocked(status: number): boolean {
  return status === 401 || status === 403 || status === 429 || status === 503;
}

function timedOut(error: unknown): boolean {
  const name = error instanceof Error ? error.name : "";
  return name === "TimeoutError" || name === "AbortError";
}

function locationText(job: Record<string, unknown>): string {
  const direct = stringField(job, "location") || stringField(job, "locationsText");
  if (direct) return direct;
  const locations = objectArray(job.locations);
  const first = locations?.[0];
  if (!first) return "";
  return stringField(first, "display") || stringField(first, "name");
}

function openHit(input: { title: string; siteName: string; url: string; snippet: string; posted?: string }): SearchHit {
  return {
    title: input.title,
    siteName: input.siteName,
    url: input.url,
    snippet: input.snippet,
    ...(input.posted ? { posted: input.posted } : {}),
    atsOpen: true,
  };
}

const GOOGLE_DATE_FIELDS = ["posted", "date_posted", "datePosted", "publish_date", "published", "posting_date", "created"] as const;

/** A date the Google job object or card actually contains. Empty when neither one has it. */
function googlePosted(job: Record<string, unknown>, chunk = ""): string {
  for (const key of GOOGLE_DATE_FIELDS) {
    const value = dateText(job[key]);
    if (value && parsePostedAt(value)) return value;
  }
  const phrase = postedPhrase(chunk);
  if (phrase && parsePostedAt(phrase)) return phrase;
  const time = /<time[^>]+datetime="([^"]+)"/i.exec(chunk)?.[1] ?? "";
  if (time && parsePostedAt(time)) return time;
  return "";
}

function dateText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function liveBoardUrl(posting: IngestedPosting): string {
  const id = ghJobId(posting.url);
  if (!id) return posting.url;
  let parsed: URL;
  try {
    parsed = new URL(posting.url);
  } catch {
    return posting.url;
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  if (host === "stripe.com") return `https://stripe.com/careers/listing/${listingSlug(posting.title)}/${id}`;
  if (/\/search\/?$/i.test(parsed.pathname)) {
    const board = posting.sourceId.startsWith("boards:") ? posting.sourceId.slice("boards:".length) : "";
    if (/^[a-z0-9-]{2,40}$/i.test(board)) return `https://job-boards.greenhouse.io/${encodeURIComponent(board)}/jobs/${id}`;
  }
  return posting.url;
}

function ghJobId(url: string): string {
  try {
    const id = new URL(url).searchParams.get("gh_jid") ?? "";
    return /^\d{3,}$/.test(id) ? id : "";
  } catch {
    return "";
  }
}

function listingSlug(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "job";
}

function hitFromPosting(posting: IngestedPosting): SearchHit {
  const updated = posting.postedAt;
  return {
    title: posting.title,
    siteName: posting.organisation,
    url: liveBoardUrl(posting),
    snippet: [posting.locationText, posting.workplace, posting.employmentType, posting.description]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240),
    ...(updated !== null ? { posted: new Date(updated).toISOString().slice(0, 10) } : {}),
    atsOpen: true,
    ...(updated !== null ? { atsUpdated: new Date(updated).toISOString().slice(0, 10) } : {}),
  };
}

async function mapPool<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function run(): Promise<void> {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await worker(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}
