/**
 * Search, page reads, listing scrapes, and posting extraction through Exa.
 *
 * Order for every read: Exa first, then treg when it is configured. Agent runs (startApplication,
 * getRun, cancelRun, confirmationImage) are not web reads: they go to the optional `agent`
 * (TinyFish) only when it is passed in, and fail with AGENT_DISABLED otherwise. Form filling is
 * done by the apply browser (Steel first), not here.
 */

import type { ProxyCountry } from "../config.js";
import { jobPageFromContent } from "../jobs/page.js";
import { SEARCH_EXCLUDE_DOMAINS, type JobSearchRequest } from "../jobs/search.js";
import type { TregClient } from "../tinyfish/treg.js";
import {
  FETCH_MAX_URLS,
  FORM_SCHEMA,
  JOB_SCHEMA,
  LISTING_SCHEMA,
  META_JOBS_SCHEMA,
  PAGE_STATUS_RULES,
  POSTING_FIELDS,
  TinyFishError,
  listingsToMarkdown,
  readApplicationForm,
  readJobPage,
  throwOnPageStatus,
  type ApplicationForm,
  type FetchBatch,
  type FetchedPage,
  type FetchFailure,
  type FetchOptions,
  type InspectHooks,
  type JobPage,
  type TinyFish,
} from "../tinyfish/client.js";
import { silentLogger, type Logger, type RunSnapshot, type SearchHit } from "../types.js";
import { ExaError, summaryObject, type ExaClient, type ExaContentsOptions, type ExaResult, type ExaStatus } from "./client.js";

const HOUR_MS = 60 * 60 * 1000;
const SEARCH_RESULTS = 10;
/** Job pages change; accept a cached copy at most this old, else Exa crawls live. */
const POSTING_MAX_AGE_HOURS = 1;
/** Exa recommends 12-15s for slow sites. */
const POSTING_LIVECRAWL_MS = 15_000;
const LINK_LIVECRAWL_MS = 12_000;
const PAGE_TEXT_CHARS = 60_000;
const PAGE_LINKS = 100;
const TREG_PAGE_LIMIT = 3;

const POSTING_SUMMARY = [
  "This page should be one job, internship, graduate programme, fellowship, or scholarship posting.",
  POSTING_FIELDS,
  PAGE_STATUS_RULES,
].join("\n");
const FORM_SUMMARY = [
  "Describe this job's application form from the page content. Nothing is submitted.",
  "List every required field you can see, including phone, address, salary, notice period, and custom questions.",
  "Use key name, email, phone, cv, school, course, level, graduation_year, location, or skills when the field matches, otherwise key other with the visible label.",
  'If the page says applying needs a login, a CAPTCHA, or a new account, set blocker to "login", "captcha", or "account" and describe it in blocker_note. Otherwise blocker is "none".',
  POSTING_FIELDS,
  PAGE_STATUS_RULES,
].join("\n");
const LISTING_SUMMARY = [
  "Extract up to 30 current openings listed on this page: jobs, internships, graduate programmes, fellowships, and scholarships.",
  "For each: title, the absolute url of that one opening, posted date if shown, commitment, workplace, and a one-sentence summary if stated.",
  "Use an empty string when the page does not show a fact. Never invent a posted date. Skip menus, login, privacy, and category links.",
].join("\n");
const META_SUMMARY = [
  "Extract the job cards on this Meta careers search page: title, the absolute https://www.metacareers.com/profile/job_details/<id> url, and location.",
  "Skip navigation, filters, login, and equal-opportunity text. Return an empty jobs array when there are none. Do not invent a title.",
].join("\n");

export interface ExaWebOptions {
  exa: ExaClient;
  treg?: TregClient | null;
  /** TinyFish agent, only when TINYFISH_AGENT=on. Null keeps every agent call off. */
  agent?: TinyFish | null;
  log?: Logger;
  now?: () => number;
}

export class ExaWeb implements TinyFish {
  constructor(private readonly options: ExaWebOptions) {}

  async search(request: JobSearchRequest): Promise<SearchHit[]> {
    const started = this.now();
    try {
      let hits = await this.exaSearch(request, true);
      // Exa's publish date is an estimate and many postings have none. An empty dated search
      // retries without the filter; the bot still applies its own posted window afterwards.
      if (hits.length === 0 && request.postedWithinHours) hits = await this.exaSearch(request, false);
      this.note(`Exa search hits=${hits.length} ms=${this.now() - started}`);
      if (hits.length > 0) return hits;
      return (await this.tregSearch(request)) ?? hits;
    } catch (error) {
      this.warn(`Exa search failed status=${errorTag(error)} ms=${this.now() - started}`);
      const fallback = await this.tregSearch(request);
      if (fallback && fallback.length > 0) return fallback;
      throw asTinyFishError(error);
    }
  }

  private async exaSearch(request: JobSearchRequest, dated: boolean): Promise<SearchHit[]> {
    const include = (request.includeDomains ?? []).filter(Boolean);
    const results = await this.options.exa.search({
      query: request.query || request.purpose,
      type: "auto",
      numResults: SEARCH_RESULTS,
      ...(include.length > 0 ? { includeDomains: include } : { excludeDomains: SEARCH_EXCLUDE_DOMAINS.split(",").filter(Boolean) }),
      ...(dated && request.postedWithinHours
        ? { startPublishedDate: new Date(this.now() - request.postedWithinHours * HOUR_MS).toISOString() }
        : {}),
      ...(request.countryCode ? { userLocation: request.countryCode } : {}),
      ...(request.purpose ? { objective: request.purpose } : {}),
      contents: { highlights: { maxCharacters: 800 } },
    });
    return results.map(toSearchHit).filter((hit): hit is SearchHit => hit !== null);
  }

  private async tregSearch(request: JobSearchRequest): Promise<SearchHit[] | null> {
    const treg = this.options.treg;
    if (!treg?.enabled()) return null;
    try {
      const sites = request.includeDomains ?? [];
      const query = sites.length > 0 ? `${request.query} ${sites.map((site) => `site:${site}`).join(" OR ")}` : request.query;
      const hits = (await treg.search(query)).filter(
        (hit) => sites.length === 0 || sites.some((site) => hit.siteName === site || hit.siteName.endsWith(`.${site}`)),
      );
      this.note(`Search fallback=treg hits=${hits.length}`);
      return hits;
    } catch {
      this.warn("Search fallback=treg failed");
      return null;
    }
  }

  async fetchContents(urls: readonly string[], options: FetchOptions): Promise<FetchBatch> {
    const batch = [...new Set(urls)].slice(0, FETCH_MAX_URLS);
    if (batch.length === 0) return { pages: [], errors: [] };
    const exaOptions: ExaContentsOptions = {
      text: { maxCharacters: PAGE_TEXT_CHARS, ...(options.format === "html" ? { includeHtmlTags: true } : {}) },
      extras: { links: PAGE_LINKS },
      livecrawlTimeout: Math.min(60_000, Math.max(1_000, options.perUrlTimeoutMs ?? POSTING_LIVECRAWL_MS)),
    };
    if (options.ttlSeconds !== undefined) exaOptions.maxAgeHours = options.ttlSeconds <= 0 ? 0 : Math.max(1, Math.round(options.ttlSeconds / 3600));
    const started = this.now();
    let parsed: FetchBatch;
    try {
      parsed = toBatch(batch, await this.options.exa.contents(batch, exaOptions));
    } catch (error) {
      this.warn(`Exa contents failed status=${errorTag(error)} ms=${this.now() - started}`);
      const rescued = await this.tregPages(batch);
      if (rescued.length === 0) throw asTinyFishError(error);
      const got = new Set(rescued.map((page) => page.url));
      return { pages: rescued, errors: batch.filter((url) => !got.has(url)).map((url) => ({ url, error: "fetch failed", status: null })) };
    }
    this.note(`Exa contents urls=${batch.length} ok=${parsed.pages.length} errors=${parsed.errors.length} ms=${this.now() - started}`);
    // Link checks need the status of the page itself; treg only rescues reads.
    if (parsed.errors.length === 0 || options.links) return parsed;
    const rescued = await this.tregPages(parsed.errors.filter((failure) => failure.status !== 404 && failure.status !== 410).map((failure) => failure.url));
    if (rescued.length === 0) return parsed;
    const got = new Set(rescued.map((page) => page.url));
    return { pages: [...parsed.pages, ...rescued], errors: parsed.errors.filter((failure) => !got.has(failure.url)) };
  }

  async readPosting(url: string): Promise<FetchedPage | null> {
    const batch = await this.fetchContents([url], {
      format: "markdown",
      purpose: "Read one job posting.",
      perUrlTimeoutMs: POSTING_LIVECRAWL_MS,
      ttlSeconds: POSTING_MAX_AGE_HOURS * 3600,
    });
    return batch.pages[0] ?? null;
  }

  async checkLinks(urls: readonly string[]): Promise<FetchBatch> {
    return this.fetchContents(urls, {
      format: "markdown",
      purpose: "Check posting links.",
      links: true,
      perUrlTimeoutMs: LINK_LIVECRAWL_MS,
      ttlSeconds: 3600,
    });
  }

  /** Page HTML with its links appended as anchors, so link scrapers see them. */
  async fetchPage(url: string): Promise<string> {
    try {
      const { results, statuses } = await this.options.exa.contents([url], {
        text: { maxCharacters: PAGE_TEXT_CHARS, includeHtmlTags: true },
        extras: { links: PAGE_LINKS },
        livecrawlTimeout: POSTING_LIVECRAWL_MS,
      });
      const result = results[0];
      if (result && (result.text.trim() || result.links.length > 0)) return withAnchors(result);
      const rescued = (await this.tregPages([url]))[0];
      if (rescued) return rescued.text;
      const failed = statuses.find((status) => status.status === "error");
      if (failed) throw new TinyFishError("Exa could not fetch that page", statusCode(failed), failed.httpStatusCode ?? 200);
      return "";
    } catch (error) {
      if (error instanceof TinyFishError) throw error;
      const rescued = (await this.tregPages([url]))[0];
      if (rescued) return rescued.text;
      throw asTinyFishError(error);
    }
  }

  async scrapeListings(url: string): Promise<string> {
    const summary = await this.summarize(url, LISTING_SUMMARY, LISTING_SCHEMA, false);
    const markdown = listingsToMarkdown(summary?.object ?? null);
    if (markdown) return markdown;
    return (summary?.result.links ?? []).map((link) => `[${link}](${link})`).join("\n");
  }

  async scrapeMetaJobs(url: string): Promise<string> {
    const summary = await this.summarize(url, META_SUMMARY, META_JOBS_SCHEMA, false);
    const jobs = summary?.object && Array.isArray(summary.object.jobs) ? summary.object.jobs : [];
    return JSON.stringify({ jobs });
  }

  async inspectJob(url: string, _hooks?: InspectHooks): Promise<JobPage> {
    const summary = await this.summarize(url, POSTING_SUMMARY, JOB_SCHEMA, true);
    if (summary?.object) {
      throwOnPageStatus(summary.object, "");
      return withPosted(readJobPage(summary.object, url), summary.result);
    }
    const page = summary?.result.text ? jobPageFromContent(pageDocument(summary.result), url) : await this.tregJobPage(url);
    if (page) return page;
    throw new TinyFishError("The job page could not be read", "NOT_A_POSTING", 200);
  }

  async inspectApplication(url: string, _hooks?: InspectHooks): Promise<ApplicationForm> {
    const summary = await this.summarize(url, FORM_SUMMARY, FORM_SCHEMA, true);
    if (summary?.object) {
      throwOnPageStatus(summary.object, "");
      const form = readApplicationForm(summary.object, url);
      return { ...form, posted: form.posted || summary.result.publishedDate.slice(0, 10) };
    }
    const page = summary?.result.text ? jobPageFromContent(pageDocument(summary.result), url) : await this.tregJobPage(url);
    if (page) return { ...page, blocker: "none", blockerNote: "", fields: [] };
    throw new TinyFishError("The application page could not be read", "NOT_A_POSTING", 200);
  }

  async startApplication(input: { url: string; goal: string; proxyCountry: ProxyCountry | null }): Promise<{ runId: string }> {
    return this.agentOrThrow().startApplication(input);
  }

  async getRun(runId: string): Promise<RunSnapshot> {
    return this.agentOrThrow().getRun(runId);
  }

  async cancelRun(runId: string): Promise<void> {
    const agent = this.options.agent;
    if (agent) await agent.cancelRun(runId);
  }

  async confirmationImage(runId: string): Promise<Uint8Array | null> {
    return (await this.options.agent?.confirmationImage?.(runId)) ?? null;
  }

  private agentOrThrow(): TinyFish {
    const agent = this.options.agent;
    if (!agent) throw new TinyFishError("Agent runs are off; the apply browser fills forms", "AGENT_DISABLED", 0);
    return agent;
  }

  /**
   * One /contents call with a JSON-schema summary plus page text, fresh within the hour.
   * Throws a TinyFishError page code when Exa reports the page missing or blocked.
   */
  private async summarize(
    url: string,
    query: string,
    schema: Record<string, unknown>,
    posting: boolean,
  ): Promise<{ result: ExaResult; object: Record<string, unknown> | null } | null> {
    const started = this.now();
    let response: Awaited<ReturnType<ExaClient["contents"]>>;
    try {
      response = await this.options.exa.contents([url], {
        text: { maxCharacters: PAGE_TEXT_CHARS },
        summary: { query, schema },
        extras: { links: PAGE_LINKS },
        ...(posting ? { maxAgeHours: POSTING_MAX_AGE_HOURS } : {}),
        livecrawlTimeout: POSTING_LIVECRAWL_MS,
      });
    } catch (error) {
      this.warn(`Exa summary failed status=${errorTag(error)} ms=${this.now() - started}`);
      if (this.options.treg?.enabled()) return null;
      throw asTinyFishError(error);
    }
    const result = response.results[0];
    const failed = response.statuses.find((status) => status.status === "error");
    this.note(`Exa summary ok=${result ? 1 : 0} status=${failed?.tag || "success"} ms=${this.now() - started}`);
    if (!result) {
      if (failed) {
        const code = statusCode(failed);
        if (code === "PAGE_NOT_FOUND" || !this.options.treg?.enabled()) {
          throw new TinyFishError("Exa could not read that page", code, failed.httpStatusCode ?? 200);
        }
      }
      return null;
    }
    return { result, object: summaryObject(result.summary) };
  }

  private async tregJobPage(url: string): Promise<JobPage | null> {
    const page = (await this.tregPages([url]))[0];
    if (!page) return null;
    return jobPageFromContent([page.title ? `# ${page.title}` : "", page.text].filter(Boolean).join("\n\n"), url);
  }

  private async tregPages(urls: readonly string[]): Promise<FetchedPage[]> {
    const treg = this.options.treg;
    if (!treg?.enabled() || urls.length === 0) return [];
    const pages = await Promise.all(
      urls.slice(0, TREG_PAGE_LIMIT).map(async (url): Promise<FetchedPage | null> => {
        try {
          const page = await treg.extract(url);
          return page ? { url, finalUrl: url, title: page.title, description: "", text: page.text, publishedDate: "", links: [], iframeLinks: [] } : null;
        } catch {
          return null;
        }
      }),
    );
    const ok = pages.filter((page): page is FetchedPage => page !== null);
    this.note(`Fetch fallback=treg urls=${Math.min(urls.length, TREG_PAGE_LIMIT)} ok=${ok.length}`);
    return ok;
  }

  private note(message: string): void {
    (this.options.log ?? silentLogger).info(message);
  }

  private warn(message: string): void {
    (this.options.log ?? silentLogger).warn(message);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

function toSearchHit(result: ExaResult): SearchHit | null {
  if (!/^https?:\/\//i.test(result.url)) return null;
  const snippet = (result.highlights.length > 0 ? result.highlights.join(" … ") : result.text).replace(/\s+/g, " ").trim().slice(0, 1200);
  const hit: SearchHit = { title: result.title || result.url, siteName: siteName(result.url), url: result.url, snippet };
  const posted = result.publishedDate.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(posted)) hit.posted = posted;
  return hit;
}

function toBatch(urls: readonly string[], response: { results: ExaResult[]; statuses: ExaStatus[] }): FetchBatch {
  const byUrl = new Map(response.results.map((result) => [result.id, result] as const));
  for (const result of response.results) byUrl.set(result.url, result);
  const failures = new Map(response.statuses.filter((status) => status.status === "error").map((status) => [status.id, status] as const));
  const pages: FetchedPage[] = [];
  const errors: FetchFailure[] = [];
  for (const url of urls) {
    const result = byUrl.get(url);
    const failed = failures.get(url);
    if (result && !failed) {
      pages.push({
        url,
        finalUrl: result.url || url,
        title: result.title,
        description: result.highlights.join(" "),
        text: result.text,
        publishedDate: result.publishedDate.slice(0, 10),
        links: result.links,
        iframeLinks: [],
      });
      continue;
    }
    const code = failed ? statusCode(failed) : "NOT_RETURNED";
    errors.push({
      url,
      error: code === "PAGE_NOT_FOUND" ? "page_not_found" : (failed?.tag || "fetch failed").toLowerCase(),
      status: failed?.httpStatusCode ?? null,
    });
  }
  // Exa may return a result under a different id than the URL we sent; keep any extras as pages.
  if (pages.length === 0 && errors.length === urls.length && response.results.length === 1 && urls.length === 1 && failures.size === 0) {
    const only = response.results[0];
    const url = urls[0];
    if (only && url) {
      return {
        pages: [{ url, finalUrl: only.url, title: only.title, description: only.highlights.join(" "), text: only.text, publishedDate: only.publishedDate.slice(0, 10), links: only.links, iframeLinks: [] }],
        errors: [],
      };
    }
  }
  return { pages, errors };
}

/** Exa /contents status tags mapped to the page codes the bot already explains. */
export function statusCode(status: ExaStatus): string {
  const http = status.httpStatusCode ?? 0;
  if (status.tag === "CRAWL_NOT_FOUND" || http === 404 || http === 410) return "PAGE_NOT_FOUND";
  if (http === 401 || http === 403 || http === 429 || /HTTP_40[13]|HTTP_429/.test(status.tag)) return "SITE_BLOCKED";
  if (/TIMEOUT/.test(status.tag)) return "TIMEOUT";
  return status.tag || "FETCH_FAILED";
}

function asTinyFishError(error: unknown): unknown {
  if (error instanceof ExaError) {
    const code =
      error.status === 402 || error.tag === "COOLING_DOWN"
        ? "INSUFFICIENT_CREDITS"
        : error.status === 429
          ? "RATE_LIMIT_EXCEEDED"
          : error.tag;
    return new TinyFishError(error.message, code, error.status);
  }
  return error;
}

function errorTag(error: unknown): string {
  if (error instanceof ExaError) return error.tag;
  if (error instanceof TinyFishError) return error.code;
  return "error";
}

function withAnchors(result: ExaResult): string {
  const anchors = result.links.map((link) => `<a href="${link.replace(/"/g, "&quot;")}">${link.replace(/</g, "&lt;")}</a>`).join("\n");
  return [result.title ? `<title>${result.title.replace(/</g, "&lt;")}</title>` : "", result.text, anchors].filter(Boolean).join("\n");
}

function withPosted(page: JobPage, result: ExaResult): JobPage {
  return page.posted ? page : { ...page, posted: result.publishedDate.slice(0, 10) };
}

function pageDocument(result: ExaResult): string {
  return [result.title ? `# ${result.title}` : "", result.text].filter((part) => part.trim()).join("\n\n");
}

function siteName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
