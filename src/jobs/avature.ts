import { assertNever } from "../assert-never.js";
import type { OpportunityQuery } from "../opportunities/types.js";
import type { SearchHit } from "../types.js";
import { noteVisit, type VisitOutcome } from "./diagnostics.js";

/** Avature's own page size on the Bloomberg SearchJobs board. */
export const AVATURE_PAGE_SIZE = 12;
/** Two pages stay inside the live search budget. */
export const AVATURE_MAX_PAGES = 2;

export interface AvatureListing {
  title: string;
  url: string;
  location: string;
}

/**
 * TinyFish Fetch, then an agent listing run when the HTML never arrives.
 * `scrapeMetaJobs` is only for Meta careers. Other boards never call it.
 */
export interface AvatureReader {
  fetchPage(url: string): Promise<string>;
  scrapeListings?(url: string): Promise<string>;
  scrapeMetaJobs?(url: string): Promise<string>;
}

/** A browser Accept and UA. Avature answers 406 to the bot token in the shared page UA. */
const AVATURE_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8";
const AVATURE_BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

interface PageRead {
  html: string;
  status: number | null;
  outcome: VisitOutcome;
}

const SENIOR_TITLE = /\b(?:senior|director|principal|head of|vice president|\bvp\b|staff)\b/i;
const JOB_DETAIL = /\/jobdetail\/[^/]+\/\d+\/?$/i;

/**
 * SearchJobs query. `search` is the Keywords field this board applies.
 * `keyword` is sent as well for portals that read that name.
 * `jobOffset` and `listOffset` both advance the page.
 */
export function avaturePageUrl(
  base: string,
  input: { keyword: string; location: string; offset: number; pageSize: number },
): string {
  const url = new URL(base);
  const keyword = input.keyword.trim();
  if (keyword) {
    url.searchParams.set("keyword", keyword);
    url.searchParams.set("search", keyword);
  }
  const place = input.location.trim();
  if (place && !/^remote$/i.test(place)) url.searchParams.set("location", place);
  url.searchParams.set("jobRecordsPerPage", String(input.pageSize));
  url.searchParams.set("jobOffset", String(input.offset));
  url.searchParams.set("listOffset", String(input.offset));
  return url.toString();
}

/** Board keyword. Internship searches use that word so student programmes come back. */
export function avatureKeyword(query: OpportunityQuery): string {
  const role = query.role.trim();
  const industry = query.industry?.trim() ?? "";
  switch (query.type) {
    case "internship":
      return "internship";
    case "opportunity":
      return [role, "graduate"].filter(Boolean).join(" ");
    case "job":
      return [role, industry].filter(Boolean).join(" ") || "job";
    case null:
      return [role, industry].filter(Boolean).join(" ");
    default: {
      const neverType: never = query.type;
      return neverType;
    }
  }
}

/**
 * A listing card from SearchJobs HTML, or a markdown link from an agent fallback.
 * The title link and `list-item-location` are the fields the Bloomberg board renders.
 */
export function parseAvatureListings(html: string, pageUrl: string): AvatureListing[] {
  const found = new Map<string, AvatureListing>();
  for (const article of html.matchAll(/<article\b[^>]*\barticle--result\b[^>]*>[\s\S]*?<\/article>/gi)) {
    const block = article[0] ?? "";
    const href = /href="([^"]*\/JobDetail\/[^"]+)"/i.exec(block)?.[1] ?? "";
    const location = /list-item-location">\s*([^<]+)/i.exec(block)?.[1] ?? "";
    const listing = listingFrom(href, titleFromCard(block), location, pageUrl);
    if (listing) found.set(listing.url, listing);
  }
  if (found.size === 0) {
    for (const match of html.matchAll(/\[([^\]]{2,180})\]\(([^)\s]*\/JobDetail\/[^)\s]+)\)/gi)) {
      const label = match[1] ?? "";
      const href = match[2] ?? "";
      const nearby = textAfter(html, (match.index ?? 0) + match[0].length);
      const listing = listingFrom(href, usableAvatureTitle(label) || nearby, "", pageUrl);
      if (listing) found.set(listing.url, listing);
    }
  }
  return [...found.values()];
}

/** The visible job name on a JobDetail page. An all-digit id, and the site banner, are not it. */
export function avatureJobHeading(html: string): string {
  for (const match of html.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)) {
    const name = usableAvatureTitle(match[1] ?? "");
    if (name && !SECTION_HEADING.test(name)) return name;
  }
  const field = /article__content__view__field__value"[^>]*>([\s\S]*?)<\/div>/i.exec(html)?.[1] ?? "";
  const fromField = usableAvatureTitle(field);
  if (fromField && !SECTION_HEADING.test(fromField)) return fromField;
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] ?? "";
  const fromOg = usableAvatureTitle(og);
  if (fromOg && !SECTION_HEADING.test(fromOg)) return fromOg;
  const titled = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  const first = cleanText(titled).split(/\s+-\s+/)[0] ?? "";
  const fromTitle = usableAvatureTitle(first);
  if (fromTitle && !SECTION_HEADING.test(fromTitle)) return fromTitle;
  return "";
}

export function hitsFromAvature(listings: readonly AvatureListing[], organisation: string, keyword: string): SearchHit[] {
  const internshipQuery = /\binternship\b/i.test(keyword);
  const hits: SearchHit[] = [];
  for (const item of listings) {
    const title = usableAvatureTitle(item.title);
    if (!title) continue;
    const student = internshipQuery && !SENIOR_TITLE.test(title);
    const snippet = [item.location, student ? "Internship" : ""].filter(Boolean).join(". ");
    hits.push({
      title,
      siteName: organisation,
      url: item.url,
      snippet,
      atsOpen: true,
    });
  }
  return hits;
}

/**
 * Read SearchJobs with plain HTTP, then TinyFish Fetch, then an agent run.
 * An empty 200 is a real result and does not start an agent.
 */
export async function fetchAvatureListings(input: {
  searchUrl: string;
  organisation: string;
  query?: OpportunityQuery | null;
  fetchImpl?: typeof fetch;
  reader?: AvatureReader | null;
}): Promise<SearchHit[]> {
  const query = input.query ?? null;
  const keyword = query ? avatureKeyword(query) : "";
  const location = query && !query.remoteOnly ? query.location.trim() : "";
  const fetchImpl = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const reader = input.reader ?? null;
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < AVATURE_MAX_PAGES; page += 1) {
    const url = avaturePageUrl(input.searchUrl, {
      keyword,
      location,
      offset: page * AVATURE_PAGE_SIZE,
      pageSize: AVATURE_PAGE_SIZE,
    });
    const listings = await loadListings(url, fetchImpl, reader);
    let added = 0;
    for (const hit of hitsFromAvature(listings, input.organisation, keyword)) {
      if (seen.has(hit.url)) continue;
      seen.add(hit.url);
      added += 1;
      hits.push(hit);
    }
    if (added === 0 || listings.length < AVATURE_PAGE_SIZE) break;
  }
  return hits;
}

async function loadListings(url: string, fetchImpl: typeof fetch, reader: AvatureReader | null): Promise<AvatureListing[]> {
  const http = await readHttp(url, fetchImpl);
  const httpListings = await withHeadings(pageListings(http, url), fetchImpl, reader);
  noteVisit({ source: "avature", url, status: http.status, outcome: listedOutcome(http.outcome, httpListings.length), hits: httpListings.length });
  if (!needsFallback(http.outcome)) return httpListings;
  if (!reader) return httpListings;
  const fetched = await readText(() => reader.fetchPage(url));
  const fetchedListings = await withHeadings(pageListings(fetched, url), fetchImpl, reader);
  noteVisit({
    source: "avature-fetch",
    url,
    status: fetched.status,
    outcome: listedOutcome(fetched.outcome, fetchedListings.length),
    hits: fetchedListings.length,
  });
  if (!needsFallback(fetched.outcome)) return fetchedListings;
  if (!reader.scrapeListings) return fetchedListings.length > 0 ? fetchedListings : httpListings;
  const agent = await readText(() => reader.scrapeListings?.(url) ?? Promise.resolve(""));
  const agentListings = await withHeadings(pageListings(agent, url), fetchImpl, reader);
  noteVisit({
    source: "avature-agent",
    url,
    status: agent.status,
    outcome: listedOutcome(agent.outcome, agentListings.length),
    hits: agentListings.length,
  });
  if (agentListings.length > 0) return agentListings;
  if (fetchedListings.length > 0) return fetchedListings;
  return httpListings;
}

const HEADING_LIMIT = 8;
const HEADING_TIMEOUT_MS = 4_000;
const SECTION_HEADING = /^(?:bloomberg|description(?:\s+(?:&|and))?\s+requirements|accommodations|equal opportunity|search jobs|careers)$/i;

/** A card that only has the requisition id is filled from the job page heading. */
async function withHeadings(
  listings: readonly AvatureListing[],
  fetchImpl: typeof fetch,
  reader: AvatureReader | null,
): Promise<AvatureListing[]> {
  const needs = listings.filter((item) => !usableAvatureTitle(item.title)).slice(0, HEADING_LIMIT);
  const headings = new Map<string, string>();
  await pool(needs, 4, async (item) => {
    const heading = await headingFor(item.url, fetchImpl, reader);
    if (heading) headings.set(item.url, heading);
  });
  const titled: AvatureListing[] = [];
  for (const item of listings) {
    const title = usableAvatureTitle(item.title) || headings.get(item.url) || "";
    if (!title) continue;
    titled.push({ ...item, title });
  }
  return titled;
}

async function headingFor(url: string, fetchImpl: typeof fetch, reader: AvatureReader | null): Promise<string> {
  const direct = avatureJobHeading(await readJobHtml(url, fetchImpl));
  if (direct) return direct;
  if (!reader) return "";
  try {
    return avatureJobHeading(await reader.fetchPage(url));
  } catch {
    return "";
  }
}

async function readJobHtml(url: string, fetchImpl: typeof fetch): Promise<string> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        Accept: AVATURE_ACCEPT,
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": AVATURE_BROWSER_UA,
      },
      signal: AbortSignal.timeout(HEADING_TIMEOUT_MS),
    });
    if (response.status !== 200) return "";
    return await response.text();
  } catch {
    return "";
  }
}

function pageListings(read: PageRead, url: string): AvatureListing[] {
  if (read.outcome === "blocked" || read.outcome === "timeout" || read.outcome === "error") return [];
  return parseAvatureListings(read.html, url);
}

function listedOutcome(outcome: VisitOutcome, hits: number): VisitOutcome {
  if (outcome === "ok" && hits === 0) return "empty";
  return outcome;
}

function needsFallback(outcome: VisitOutcome): boolean {
  switch (outcome) {
    case "ok":
    case "empty":
      return false;
    case "blocked":
    case "timeout":
    case "error":
      return true;
    default:
      return assertNever(outcome);
  }
}

async function readHttp(url: string, fetchImpl: typeof fetch): Promise<PageRead> {
  const first = await requestHttp(url, fetchImpl);
  if (first.status !== 406) return first;
  return requestHttp(url, fetchImpl);
}

async function requestHttp(url: string, fetchImpl: typeof fetch): Promise<PageRead> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        Accept: AVATURE_ACCEPT,
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": AVATURE_BROWSER_UA,
      },
      signal: AbortSignal.timeout(8_000),
    });
    const html = await response.text();
    return { html, status: response.status, outcome: classify(response.status, html) };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const timeout = name === "TimeoutError" || name === "AbortError";
    return { html: "", status: null, outcome: timeout ? "timeout" : "error" };
  }
}

async function readText(read: () => Promise<string>): Promise<PageRead> {
  try {
    const html = await read();
    return { html, status: html.trim() ? 200 : null, outcome: classify(html.trim() ? 200 : null, html) };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const timeout = name === "TimeoutError" || name === "AbortError";
    return { html: "", status: null, outcome: timeout ? "timeout" : "error" };
  }
}

function classify(status: number | null, html: string): VisitOutcome {
  if (status === 401 || status === 403 || status === 429 || status === 503) return "blocked";
  const blockedBody = /captcha|cf-browser-verification|just a moment|access denied|enable javascript/i.test(html) && !/\/JobDetail\//i.test(html);
  if (blockedBody) return "blocked";
  if (status !== 200) return status === null ? "error" : "error";
  if (!/\/JobDetail\//i.test(html)) return "empty";
  return "ok";
}

function listingFrom(href: string, title: string, location: string, pageUrl: string): AvatureListing | null {
  const url = absoluteUrl(href, pageUrl);
  if (!url) return null;
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  if (!JOB_DETAIL.test(path)) return null;
  return { title: usableAvatureTitle(title), url, location: cleanText(location) };
}

/** Title text, or empty when the string is blank, a button, or only digits. */
function usableAvatureTitle(value: string): string {
  const name = cleanText(value);
  if (!name || name.length > 180 || /^\d+$/.test(name)) return "";
  if (/^(?:apply|save|search|share)$/i.test(name)) return "";
  return name;
}

function titleFromCard(block: string): string {
  const titled = [...block.matchAll(/class="[^"]*(?:__title|title--)[^"]*"[^>]*>([\s\S]*?)<\/(?:h[1-3]|div|span|a|p)>/gi)];
  const headings = [...block.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)];
  const anchors = [...block.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)];
  for (const match of [...titled, ...headings, ...anchors]) {
    const name = usableAvatureTitle(match[1] ?? "");
    if (name) return name;
  }
  return "";
}

function textAfter(html: string, from: number): string {
  const window = html.slice(from, from + 400);
  for (const line of window.split("\n")) {
    const name = usableAvatureTitle(line);
    if (name && !name.includes("](")) return name;
  }
  return "";
}

function absoluteUrl(href: string, pageUrl: string): string {
  try {
    const url = new URL(href, pageUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

async function pool<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Math.min(limit, items.length);
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) return;
      await run(item);
    }
  }
  await Promise.all(Array.from({ length: workers }, () => worker()));
}

function cleanText(value: string): string {
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}
