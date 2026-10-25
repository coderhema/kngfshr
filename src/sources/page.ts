import { schemaPay } from "../jobs/listed-pay.js";
import type { IngestedPosting } from "../opportunities/types.js";
import { asRecord, stringField } from "./json.js";
import { parsePostedAt, postedFromLine, postedPhrase } from "./posted.js";
import { posting } from "./posting.js";
import type { CollectResult, Source, SourceClient, SourceSpec } from "./types.js";

const OPPORTUNITY = /job|career|intern|opportunit|fellow|scholar|graduate|vacanc|hiring|placement|siwes|nysc|apply/i;
const SKIP = /privacy|cookie|login|signin|sign-in|facebook|instagram|linkedin\.com\/share|twitter|whatsapp|mailto:|javascript:/i;

export function pageSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    scraped: true,
    async collect(client: SourceClient): Promise<CollectResult> {
      const input = {
        sourceId: spec.id,
        organisation: spec.organisation,
        pageUrl: spec.url,
        audienceHint: spec.audienceHint,
        ...(spec.country ? { countryCode: spec.country } : {}),
      };
      let text = "";
      try {
        text = await client.fetchPage(spec.url);
      } catch (error) {
        if (!client.scrapeListings) throw error;
      }
      let postings = text ? extractPostings({ ...input, text }) : [];
      if (postings.length === 0 && client.scrapeListings) {
        postings = extractPostings({ ...input, text: await client.scrapeListings(spec.url) });
      }
      return { complete: postings.length > 0, postings };
    },
  };
}

export function extractPostings(input: {
  sourceId: string;
  organisation: string;
  pageUrl: string;
  text: string;
  audienceHint: IngestedPosting["audienceHint"];
  /** Board-wide country (e.g. NG for Jobberman) when a posting names none. */
  countryCode?: string;
  now?: number;
}): IngestedPosting[] {
  const now = input.now ?? Date.now();
  const found = new Map<string, IngestedPosting>();
  collectRss(input.text, input, found, now);
  collectMarkdown(input.text, input, found);
  collectAnchors(input.text, input, found);
  mergeJsonLd(input.text, input, found, now);
  attachWindow(input.text, found, now);
  const boardPattern = listingPatternFor(input.pageUrl);
  const matches = [...found.values()].filter((item) =>
    boardPattern && sameSite(item.url, input.pageUrl)
      ? boardPattern.test(pathOf(item.url))
      : OPPORTUNITY.test(`${item.title} ${item.url}`) && !isNavUrl(item.url) && !(boardPattern && isBoardChrome(item.url)),
  );
  matches.sort((left, right) => Number(isListingUrl(right.url)) - Number(isListingUrl(left.url)));
  const country = (input.countryCode ?? "").trim().toUpperCase();
  return matches.slice(0, 40).map((item) => {
    const dated = item.postedAt ?? dateFromPath(item.url, now);
    return { ...item, postedAt: dated, ...(country && !item.countryCode ? { countryCode: country } : {}) };
  });
}

/** WordPress permalinks carry the publish date: /2026/10/24/slug/. */
function dateFromPath(url: string, now: number): number | null {
  const match = /\/(20\d{2})\/(\d{2})\/(\d{2})\//.exec(pathOf(url));
  if (!match) return null;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(at) && at <= now + 86_400_000 ? at : null;
}

/**
 * Known boards: the path shape of a single posting. Category, company and pagination links
 * on these boards look like jobs to the generic filter, so only these paths count.
 */
const BOARD_LISTINGS: Array<[RegExp, RegExp]> = [
  [/(?:^|\.)jobberman\.com$/, /^\/listings\/[^/]+/],
  [/(?:^|\.)brightermonday\.co\.(?:ke|ug|tz)$/, /^\/listings\/[^/]+/],
  [/(?:^|\.)myjobmag\.(?:com|co\.ke|co\.za|co\.uk)$|(?:^|\.)myjobmagghana\.com$/, /^\/job\/[^/]+/],
  [/(?:^|\.)hotnigerianjobs\.com$/, /^\/hotjobs\/\d+\//],
  [/(?:^|\.)eurobrussels\.com$/, /^\/job_display\/\d+\//],
  [/(?:^|\.)afterschoolafrica\.com$/, /^\/\d{4,}\/[^/]+/],
  [/(?:^|\.)opportunitydesk\.org$|(?:^|\.)opportunitiesforyouth\.org$/, /^\/20\d{2}\/\d{2}\/\d{2}\/[^/]+/],
];

export function listingPatternFor(pageUrl: string): RegExp | null {
  let host = "";
  try {
    host = new URL(pageUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const [hostPattern, path] of BOARD_LISTINGS) if (hostPattern.test(host)) return path;
  return null;
}

/** Off-site links on a known board page are ads, socials and sister sites; only ATS-like paths pass. */
function isBoardChrome(url: string): boolean {
  return !isListingUrl(url);
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

function sameSite(url: string, pageUrl: string): boolean {
  try {
    const root = (value: string) => new URL(value).hostname.toLowerCase().replace(/^www\./, "");
    return root(url) === root(pageUrl);
  } catch {
    return false;
  }
}

/** RSS 2.0 / Atom items: WordPress boards publish dated feeds that are cheaper and fresher than the homepage. */
function collectRss(
  text: string,
  input: {
    sourceId: string;
    organisation: string;
    pageUrl: string;
    audienceHint: IngestedPosting["audienceHint"];
  },
  found: Map<string, IngestedPosting>,
  now: number,
): void {
  if (!/<(?:rss|feed)\b/i.test(text.slice(0, 2_000))) return;
  for (const match of text.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const body = match[2] ?? "";
    const title = cleanTitle(decodeHtml(unwrapCdata(tagText(body, "title"))).replace(/<[^>]+>/g, " "));
    const link = unwrapCdata(tagText(body, "link")) || (/<link\b[^>]*href=["']([^"']+)["']/i.exec(body)?.[1] ?? "");
    const url = link ? resolveUrl(input.pageUrl, decodeHtml(link.trim())) : null;
    if (!url || title.length < 2 || found.has(urlKey(url))) continue;
    const date = unwrapCdata(tagText(body, "pubDate") || tagText(body, "published") || tagText(body, "updated"));
    const summary = htmlToText(unwrapCdata(tagText(body, "description") || tagText(body, "summary"))).slice(0, 600);
    found.set(
      urlKey(url),
      posting({
        ...barePosting(input, title, url),
        description: summary || title,
        postedAt: date ? parsePostedAt(date, now) : null,
      }),
    );
  }
}

function tagText(body: string, tag: string): string {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(body);
  return (match?.[1] ?? "").trim();
}

function unwrapCdata(value: string): string {
  return value.replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").trim();
}

function isListingUrl(url: string): boolean {
  try {
    const path = new URL(url).pathname;
    if (/\/listings\/[^/]+/i.test(path)) return true;
    if (/\/job\/[^/]+/i.test(path)) return true;
    if (/\/jobs\/[^/]+/i.test(path)) return true;
    if (/\/20\d{2}\/\d{1,2}\/[^/]+/i.test(path)) return true;
    const slug = path.replace(/\/+$/, "").split("/").filter(Boolean).pop() ?? "";
    return slug.split("-").length >= 4 && slug.length >= 24;
  } catch {
    return false;
  }
}

function isNavUrl(url: string): boolean {
  try {
    const path = new URL(url).pathname.replace(/\/+$/, "") || "/";
    if (/^\/(?:jobs|job|careers|career|vacancies|opportunities)?$/i.test(path)) return true;
    return /\/(category|author|tag|account|employer|discover|login|signup|jobseekers|wp-content|wp-json|feed)(\/|$)|\/jobs-by-|\/jobs-location|\/jobs-at\/|\/cdn-cgi\//i.test(path);
  } catch {
    return false;
  }
}

function collectMarkdown(
  text: string,
  input: {
    sourceId: string;
    organisation: string;
    pageUrl: string;
    audienceHint: IngestedPosting["audienceHint"];
  },
  found: Map<string, IngestedPosting>,
): void {
  const pattern = /\[([^\]]{2,140})\]\(([^)\s]+)\)/g;
  for (const match of text.matchAll(pattern)) {
    const title = cleanTitle(decodeHtml(match[1] ?? ""));
    const href = match[2] ?? "";
    remember(found, input, title, href);
  }
}

function collectAnchors(
  text: string,
  input: {
    sourceId: string;
    organisation: string;
    pageUrl: string;
    audienceHint: IngestedPosting["audienceHint"];
  },
  found: Map<string, IngestedPosting>,
): void {
  const pattern = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of text.matchAll(pattern)) {
    const href = match[1] ?? "";
    const title = cleanTitle(decodeHtml((match[2] ?? "").replace(/<[^>]+>/g, " ")));
    remember(found, input, title, decodeHtml(href));
  }
}

function remember(
  found: Map<string, IngestedPosting>,
  input: {
    sourceId: string;
    organisation: string;
    pageUrl: string;
    audienceHint: IngestedPosting["audienceHint"];
  },
  title: string,
  href: string,
): void {
  if (title.length < 2 || SKIP.test(href) || SKIP.test(title)) return;
  const url = resolveUrl(input.pageUrl, href);
  if (!url || found.has(urlKey(url))) return;
  found.set(urlKey(url), barePosting(input, title, url));
}

function barePosting(
  input: {
    sourceId: string;
    organisation: string;
    audienceHint: IngestedPosting["audienceHint"];
  },
  title: string,
  url: string,
): IngestedPosting {
  return posting({
    sourceId: input.sourceId,
    externalId: url.slice(0, 180),
    title: title.slice(0, 180),
    organisation: input.organisation,
    url,
    description: title,
    audienceHint: input.audienceHint,
  });
}

interface PageFacts {
  title: string;
  postedAt: number | null;
  description: string;
  employmentType: string;
  workplace: string;
  deadline: string;
  location: string;
  pay: string;
}

function mergeJsonLd(
  text: string,
  input: {
    sourceId: string;
    organisation: string;
    pageUrl: string;
    audienceHint: IngestedPosting["audienceHint"];
  },
  found: Map<string, IngestedPosting>,
  now: number,
): void {
  const pattern = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of text.matchAll(pattern)) {
    let data: unknown;
    try {
      data = JSON.parse(decodeHtml(match[1] ?? "")) as unknown;
    } catch {
      continue;
    }
    for (const node of ldNodes(data)) {
      if (!isJobPosting(node)) continue;
      const href = ldUrl(node);
      const url = href ? resolveUrl(input.pageUrl, href) : null;
      if (!url) continue;
      const facts = factsFromNode(node, now);
      const key = urlKey(url);
      const existing = found.get(key);
      const title = (facts.title || existing?.title || "").slice(0, 180);
      if (title.length < 2) continue;
      found.set(
        key,
        posting({
          ...(existing ?? barePosting(input, title, url)),
          title,
          url: existing?.url || url,
          description: facts.description || existing?.description || title,
          employmentType: facts.employmentType || existing?.employmentType || "",
          workplace: facts.workplace || existing?.workplace || "",
          deadlineText: facts.deadline || existing?.deadlineText || "",
          locationText: facts.location || existing?.locationText || "",
          postedAt: facts.postedAt ?? existing?.postedAt ?? null,
          pay: facts.pay || existing?.pay || "",
        }),
      );
    }
  }
}

function factsFromNode(node: Record<string, unknown>, now: number): PageFacts {
  const locationType = typeof node.jobLocationType === "string" ? node.jobLocationType : "";
  return {
    title: cleanTitle(typeof node.title === "string" ? node.title : ""),
    postedAt: parseNodeDate(node.datePosted, now),
    description: htmlToText(typeof node.description === "string" ? node.description : ""),
    employmentType: employmentText(node.employmentType),
    workplace: /telecommute/i.test(locationType) ? "remote" : "",
    deadline: typeof node.validThrough === "string" ? node.validThrough : "",
    location: ldLocation(node),
    pay: schemaPay(node.baseSalary),
  };
}

function attachWindow(text: string, found: Map<string, IngestedPosting>, now: number): void {
  const ranges = [...found.values()]
    .map((item) => ({ item, at: text.indexOf(item.url) }))
    .filter((range) => range.at >= 0)
    .sort((left, right) => left.at - right.at);
  for (let index = 0; index < ranges.length; index += 1) {
    const current = ranges[index];
    if (!current) continue;
    const next = ranges[index + 1];
    const start = current.at + current.item.url.length;
    const end = next ? next.at : Math.min(text.length, start + 280);
    const extra = factsFromWindow(text.slice(start, end), now);
    const key = urlKey(current.item.url);
    const existing = found.get(key);
    if (!existing) continue;
    const description =
      extra.summary && existing.description.trim().toLowerCase() === existing.title.trim().toLowerCase()
        ? extra.summary
        : existing.description;
    found.set(
      key,
      posting({
        ...existing,
        postedAt: existing.postedAt ?? extra.postedAt,
        description,
        employmentType: existing.employmentType || extra.employmentType,
        workplace: existing.workplace || extra.workplace,
      }),
    );
  }
}

function factsFromWindow(slice: string, now: number): { postedAt: number | null; summary: string; employmentType: string; workplace: string } {
  const lines = slice
    .split("\n")
    .map((line) => cleanTitle(line.replace(/<[^>]+>/g, " ")))
    .filter(Boolean);
  let postedAt: number | null = null;
  let employmentType = "";
  let workplace = "";
  const summary: string[] = [];
  for (const line of lines) {
    if (/\[[^\]]+\]\(https?:/i.test(line) || /^https?:\/\//i.test(line)) break;
    if (/^[{}[\]]/.test(line) || line.includes('":') || line.startsWith("<")) continue;
    const dated = postedFromLine(line, now) ?? postedFromLine(postedPhrase(line), now);
    if (dated !== null) {
      postedAt = postedAt ?? dated;
      continue;
    }
    if (/^(?:intern(?:ship)?|full[- ]time|part[- ]time|contract|programme|program)$/i.test(line)) {
      employmentType = employmentType || line;
      continue;
    }
    const place = workplaceKey(line);
    if (place) {
      workplace = workplace || place;
      continue;
    }
    if (line.length >= 12) summary.push(line);
  }
  return { postedAt, summary: summary[0] ?? "", employmentType, workplace };
}

function workplaceKey(value: string): string {
  const text = value.trim().toLowerCase();
  if (text === "remote") return "remote";
  if (text === "hybrid") return "hybrid";
  if (text === "on-site" || text === "onsite" || text === "on site") return "onsite";
  return "";
}

function ldNodes(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(ldNodes);
  const record = asRecord(value);
  if (!record) return [];
  const graph = record["@graph"];
  if (Array.isArray(graph)) return graph.flatMap(ldNodes);
  return [record];
}

function isJobPosting(node: Record<string, unknown>): boolean {
  const kind = node["@type"];
  const types = Array.isArray(kind) ? kind : [kind];
  return types.some((item) => typeof item === "string" && /(?:^|\/)JobPosting$/i.test(item));
}

function ldUrl(node: Record<string, unknown>): string {
  if (typeof node.url === "string") return node.url;
  const url = asRecord(node.url);
  if (url && typeof url["@id"] === "string") return url["@id"];
  return "";
}

function ldLocation(node: Record<string, unknown>): string {
  const location = asRecord(node.jobLocation);
  if (!location) return "";
  const address = asRecord(location.address);
  if (!address) return stringField(location, "name");
  const country = address.addressCountry;
  const countryText = typeof country === "string" ? country : stringField(asRecord(country) ?? {}, "name");
  return [stringField(address, "addressLocality"), countryText].filter(Boolean).join(", ");
}

function employmentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").join(" ");
  return "";
}

function parseNodeDate(value: unknown, now: number): number | null {
  if (typeof value === "number" || typeof value === "string") return parsePostedAt(value, now);
  return null;
}

function htmlToText(value: string): string {
  return cleanTitle(decodeHtml(value).replace(/<[^>]+>/g, " "));
}

function decodeHtml(value: string): string {
  return value
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#8211;|&ndash;/g, "–")
    .replace(/&#8217;|&rsquo;/g, "’")
    .replace(/&#038;/g, "&")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function urlKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return url;
  }
}

function resolveUrl(pageUrl: string, href: string): string | null {
  try {
    const url = new URL(href, pageUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function cleanTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
