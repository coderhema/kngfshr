import type { NeededField } from "../jobs/form.js";
import type { TregClient } from "./treg.js";
import { normalizeBlocker, normalizeFields } from "../jobs/form.js";
import { SEARCH_EXCLUDE_DOMAINS, type JobSearchRequest } from "../jobs/search.js";
import { APPLICATION_OUTPUT_SCHEMA } from "../jobs/apply.js";
import { assertNever } from "../assert-never.js";
import type { ProxyCountry } from "../config.js";
import { silentLogger, type Logger, type RunErrorCategory, type RunSnapshot, type RunStatus, type SearchHit } from "../types.js";

const SEARCH_URL = "https://api.search.tinyfish.ai";
const FETCH_URL = "https://api.fetch.tinyfish.ai";
const AGENT_ORIGIN = "https://agent.tinyfish.ai";
const FETCH_TIMEOUT_MS = 150_000;
const FETCH_URL_TIMEOUT_MS = 90_000;
/** Extra client wait past per_url_timeout_ms, so Fetch's own per-URL timeout error arrives first. */
const FETCH_SLACK_MS = 10_000;
/** The default Fetch limit is 150 URLs a minute per key. */
const FETCH_URLS_PER_MINUTE = 140;
const POSTING_URL_TIMEOUT_MS = 30_000;
const LINK_URL_TIMEOUT_MS = 12_000;
const LINK_CACHE_SECONDS = 3_600;
const LISTING_MAX_DURATION_SECONDS = 120;
const LISTING_POLL_MS = 3_000;
/** Polls cover the run's own max_duration_seconds plus a little slack, so the wait always ends. */
const LISTING_POLLS = Math.ceil((LISTING_MAX_DURATION_SECONDS * 1000) / LISTING_POLL_MS) + 5;
/** The Search API's suggested client timeout. */
const SEARCH_TIMEOUT_MS = 10_000;
/** The Search API allows 30 requests a minute per key. Stay under it instead of collecting 429s. */
const SEARCH_PER_MINUTE = 28;
/**
 * How long one job-page or form read may poll before we hand off.
 * The old cap was 30 polls of 3s (90s) and TinyFish was also told max_duration_seconds 90,
 * so a slow page died at the same moment the bot stopped waiting.
 */
export const INSPECT_BUDGET_MS = 210_000;
/** After that budget, and one fresh run, keep reading this much longer before giving up. */
export const INSPECT_FOLLOW_BUDGET_MS = 8 * 60_000;
const INSPECT_POLL_START_MS = 2_000;
const INSPECT_POLL_CAP_MS = 12_000;
const INSPECT_MAX_DURATION_SECONDS = 240;

/** Sleeps between polls. The sum is the budget, the first wait is 2s, and later waits grow to 12s. */
export function inspectPollPlan(budgetMs: number): number[] {
  const waits: number[] = [];
  let waited = 0;
  let delayMs = INSPECT_POLL_START_MS;
  while (waited < budgetMs) {
    const step = Math.min(delayMs, budgetMs - waited);
    if (step <= 0) break;
    waits.push(step);
    waited += step;
    delayMs = Math.min(INSPECT_POLL_CAP_MS, Math.round(delayMs * 1.5));
  }
  return waits;
}

export const POSTING_FIELDS = [
  "Extract ONLY these fields from the posting:",
  "- title: the job title exactly as displayed",
  "- company: the employer's name",
  "- location: city and country as shown",
  '- remote: "remote", "hybrid", "onsite", or "unknown"',
  "- deadline: the closing date as shown",
  "- posted: the date the company posted it, as shown",
  "- requirements: the key requirements, at most five short lines",
  "- eligibility: who may apply (students, graduates, year of study, work authorisation), as stated",
  "- salary: the pay as shown",
  "- apply_url: the absolute URL behind the Apply button or of the application form",
  "Use an empty string for any field the page does not show. Never invent a date, a salary, or a deadline.",
].join("\n");
export const PAGE_STATUS_RULES = [
  'If the page says the role is closed, expired, filled, or no longer accepting applications, set page_status to "closed".',
  'If the page says the job was not found or shows a 404, set page_status to "not_found".',
  'If the page lists many jobs instead of one posting, set page_status to "not_a_posting".',
  'If a CAPTCHA, a login wall, or an "Access Denied" page blocks the content, set page_status to "blocked" and stop.',
  'Otherwise set page_status to "ok".',
].join("\n");
const JOB_GOAL = [
  "Read the one job posting on this page for a student. Do not submit anything, apply, log in, or create an account.",
  "1. Wait for the page to fully load.",
  "2. Close any cookie or consent banner.",
  "3. If the description is collapsed, click Show more or Read more once.",
  POSTING_FIELDS,
  PAGE_STATUS_RULES,
  'Return JSON like {"page_status": "ok", "title": "Software Engineering Intern", "company": "Acme", "location": "London, United Kingdom", "remote": "hybrid", "deadline": "", "posted": "2026-03-02", "requirements": "Python", "eligibility": "Penultimate-year students", "salary": "", "apply_url": "https://boards.greenhouse.io/acme/jobs/123"}.',
].join("\n");
const FORM_GOAL = [
  "Open this job's application form and describe it. Do not submit, log in, create an account, or solve a CAPTCHA.",
  "1. Wait for the page to fully load and close any cookie or consent banner.",
  "2. If the page is only a description, click the Apply button once. If the form opens in a new step or frame, use that.",
  "3. List every required field, including phone, address, salary, notice period, and any custom question. Use key name, email, phone, cv, school, course, level, graduation_year, location, or skills when the field matches, otherwise key other with the visible label.",
  '4. If the form cannot be completed without a login, a CAPTCHA, or a new account, set blocker to "login", "captcha", or "account" and describe it in blocker_note. Otherwise blocker is "none".',
  POSTING_FIELDS,
  PAGE_STATUS_RULES,
  "Stop as soon as you have the field list. Do not fill or click Submit.",
].join("\n");
const PAGE_STATUS = { type: "string", enum: ["ok", "closed", "not_found", "not_a_posting", "blocked"] };
export const FORM_SCHEMA = {
  type: "object",
  properties: {
    page_status: PAGE_STATUS,
    title: { type: "string" },
    company: { type: "string" },
    location: { type: "string" },
    remote: { type: "string" },
    deadline: { type: "string" },
    posted: { type: "string" },
    requirements: { type: "string" },
    eligibility: { type: "string" },
    salary: { type: "string" },
    apply_url: { type: "string" },
    blocker: { type: "string", enum: ["none", "login", "captcha", "account"] },
    blocker_note: { type: "string" },
    fields: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          required: { type: "boolean" },
          options: { type: "array", items: { type: "string" } },
        },
        required: ["key", "label", "required"],
      },
    },
  },
  required: ["page_status", "title", "company", "location", "remote", "deadline", "posted", "requirements", "eligibility", "salary", "apply_url", "blocker", "blocker_note", "fields"],
};
export const JOB_SCHEMA = {
  type: "object",
  properties: {
    page_status: PAGE_STATUS,
    title: { type: "string" },
    company: { type: "string" },
    location: { type: "string" },
    remote: { type: "string" },
    deadline: { type: "string" },
    posted: { type: "string" },
    requirements: { type: "string" },
    eligibility: { type: "string" },
    salary: { type: "string" },
    apply_url: { type: "string" },
  },
  required: ["page_status", "title", "company", "location", "remote", "deadline", "posted", "requirements", "eligibility", "salary", "apply_url"],
};
const FETCH_PURPOSE =
  "Collect current job, internship, graduate programme, fellowship, and scholarship listings with each title and link.";
const POSTING_PURPOSE = "Read one job posting for a student: title, employer, location, requirements, deadline, and the apply link.";
const LINK_CHECK_PURPOSE = "Confirm each job posting link still opens one open posting before a student is sent it.";
export const LISTING_GOAL = [
  "Extract the first 30 current openings listed on this page: jobs, internships, graduate programmes, fellowships, and scholarships.",
  "1. Wait for the listings to load and close any cookie or consent banner.",
  "2. If there is a Load more or Show more jobs button, click it once. Do not open other pages or pagination.",
  "For each opening extract:",
  "- title: the visible title",
  "- url: the absolute URL of that one opening",
  "- posted: the posted date if shown",
  '- commitment: "internship", "full-time", "part-time", or "contract" if shown',
  '- workplace: "remote", "hybrid", or "onsite" if shown',
  "- summary: one sentence on the role or key requirements if the page states it",
  "Use an empty string when the page does not show a fact. Never invent a posted date.",
  "Skip menus, login, privacy, and category index links.",
  "Stop when you have 30 openings or there are no more on the page. If a CAPTCHA or Access Denied page appears, return an empty listings array.",
].join("\n");
export const LISTING_SCHEMA = {
  type: "object",
  properties: {
    listings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          url: { type: "string" },
          posted: { type: "string" },
          commitment: { type: "string" },
          workplace: { type: "string" },
          summary: { type: "string" },
        },
        required: ["title", "url", "posted", "commitment", "workplace", "summary"],
      },
    },
  },
  required: ["listings"],
};
export const META_JOBS_GOAL = [
  "Read the job cards on this Meta careers search page.",
  "Return at least 20 rows when the page shows that many openings that match the search query.",
  "Each row is one opening: title, url, and location.",
  "url is the absolute https://www.metacareers.com/profile/job_details/<id> link for that one opening.",
  "location is the city or region shown on the card, or an empty string when the card has none.",
  "Skip navigation, filters, login, and equal-opportunity text.",
  "If the page is blocked or has fewer openings, return only the real ones. If it has none, return an empty jobs array. Do not invent a title.",
].join("\n");
export const META_JOBS_SCHEMA = {
  type: "object",
  properties: {
    jobs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          url: { type: "string" },
          location: { type: "string" },
        },
        required: ["title", "url", "location"],
      },
    },
  },
  required: ["jobs"],
};

export class TinyFishError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    /** Response body with the API key removed, so callers can log the real INVALID_INPUT reason. */
    readonly body = "",
    /** Set when a run was started, so a timeout can keep polling that same run. */
    readonly runId = "",
    /** Last result payload, when the run had one before it finished. */
    readonly partial: unknown = undefined,
    /** Seconds from a Retry-After header or a run error's retry_after. */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "TinyFishError";
  }
}

export interface InspectHooks {
  /** Called once, after the timed-out run is still going, before the background poll. */
  onStillReading?: (update: { runId: string; status: string; partial: unknown }) => void | Promise<void>;
}

export interface JobPage {
  title: string;
  company: string;
  location: string;
  remote: string;
  deadline: string;
  requirements: string;
  eligibility: string;
  salary: string;
  applyUrl: string;
  pageUrl: string;
  /** Posted date text from the page. Empty when the page does not show one. */
  posted?: string;
}

export interface ApplicationForm extends JobPage {
  blocker: "none" | "login" | "captcha" | "account";
  blockerNote: string;
  fields: NeededField[];
}

/** One page from the Fetch API. https://docs.tinyfish.ai/fetch-api/reference */
export interface FetchedPage {
  url: string;
  finalUrl: string;
  title: string;
  description: string;
  text: string;
  publishedDate: string;
  links: string[];
  iframeLinks: string[];
}

/** A per-URL Fetch failure. `page_not_found` carries status 404 or 410. */
export interface FetchFailure {
  url: string;
  error: string;
  status: number | null;
}

export interface FetchBatch {
  pages: FetchedPage[];
  errors: FetchFailure[];
}

export interface FetchOptions {
  format: "markdown" | "html";
  purpose: string;
  links?: boolean;
  iframeLinks?: boolean;
  perUrlTimeoutMs?: number;
  /** Seconds of cache we accept. Omitted accepts any cached copy, 0 forces a live fetch. */
  ttlSeconds?: number;
}

export const FETCH_MAX_URLS = 10;

export interface TinyFish {
  search(request: JobSearchRequest): Promise<SearchHit[]>;
  fetchPage(url: string): Promise<string>;
  /** Fetch API: rendered page text and metadata for up to ten URLs. Per-URL failures come back in errors. */
  fetchContents?(urls: readonly string[], options: FetchOptions): Promise<FetchBatch>;
  /** One posting through Fetch, before any agent run. */
  readPosting?(url: string): Promise<FetchedPage | null>;
  /** Whether each link still opens a posting. Up to ten URLs per call. */
  checkLinks?(urls: readonly string[]): Promise<FetchBatch>;
  scrapeListings(url: string): Promise<string>;
  /** Meta careers only. JSON `{ jobs: [{ title, url, location }] }` from metacareers.com/jobs. */
  scrapeMetaJobs?(url: string): Promise<string>;
  inspectJob(url: string, hooks?: InspectHooks): Promise<JobPage>;
  inspectApplication(url: string, hooks?: InspectHooks): Promise<ApplicationForm>;
  startApplication(input: {
    url: string;
    goal: string;
    proxyCountry: ProxyCountry | null;
  }): Promise<{ runId: string }>;
  getRun(runId: string): Promise<RunSnapshot>;
  cancelRun(runId: string): Promise<void>;
  /** JPEG of the last step, when the run captured one. Null when it did not. */
  confirmationImage?(runId: string): Promise<Uint8Array | null>;
}

export class TinyFishClient implements TinyFish {
  private readonly fetchImpl: typeof fetch;
  private readonly searchTimes: number[] = [];
  private readonly fetchedUrls: number[] = [];
  private searchPausedUntil = 0;

  constructor(
    private readonly options: {
      apiKey: string;
      fetchImpl?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
      log?: Logger;
      /** Fallback for Search and Fetch when TinyFish errors, is blocked, or returns nothing. Off when unset. */
      treg?: TregClient | null;
    },
  ) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async search(request: JobSearchRequest): Promise<SearchHit[]> {
    this.takeSearchSlot();
    const params = new URLSearchParams({ query: request.query, purpose: request.purpose, language: "en" });
    if (request.includeDomains && request.includeDomains.length > 0) params.set("include_domains", request.includeDomains.join(","));
    else params.set("exclude_domains", SEARCH_EXCLUDE_DOMAINS);
    if (request.countryCode) params.set("location", request.countryCode);
    const started = Date.now();
    try {
      const hits = parseHits(await this.request(`${SEARCH_URL}?${params.toString()}`, { method: "GET" }, SEARCH_TIMEOUT_MS));
      this.note(`Search hits=${hits.length} ms=${Date.now() - started}`);
      if (hits.length > 0) return hits;
      return (await this.tregSearch(request)) ?? hits;
    } catch (error) {
      const code = error instanceof TinyFishError ? error.code : "error";
      if (error instanceof TinyFishError && error.status === 429) {
        this.searchPausedUntil = Date.now() + (error.retryAfterSeconds ?? 60) * 1000;
      }
      this.warn(`Search failed status=${code} ms=${Date.now() - started}`);
      const fallback = await this.tregSearch(request);
      if (fallback && fallback.length > 0) return fallback;
      throw error;
    }
  }

  /** treg web search, or null when it is off or failed. Domain filters are applied here. */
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

  /** treg page read for URLs TinyFish could not fetch. */
  private async tregPages(urls: readonly string[]): Promise<FetchedPage[]> {
    const treg = this.options.treg;
    if (!treg?.enabled() || urls.length === 0) return [];
    const pages = await Promise.all(
      urls.slice(0, 3).map(async (url) => {
        try {
          const page = await treg.extract(url);
          if (!page) return null;
          const fetched: FetchedPage = {
            url,
            finalUrl: url,
            title: page.title,
            description: "",
            text: page.text,
            publishedDate: "",
            links: [],
            iframeLinks: [],
          };
          return fetched;
        } catch {
          return null;
        }
      }),
    );
    const ok = pages.filter((page): page is FetchedPage => page !== null);
    this.note(`Fetch fallback=treg urls=${Math.min(urls.length, 3)} ok=${ok.length}`);
    return ok;
  }

  private takeSearchSlot(): void {
    const now = Date.now();
    if (now < this.searchPausedUntil) {
      throw new TinyFishError("TinyFish search asked us to wait", "RATE_LIMIT_EXCEEDED", 429);
    }
    while (this.searchTimes.length > 0 && now - (this.searchTimes[0] ?? 0) >= 60_000) this.searchTimes.shift();
    if (this.searchTimes.length >= SEARCH_PER_MINUTE) {
      throw new TinyFishError("TinyFish search is at its per-minute limit", "RATE_LIMIT_EXCEEDED", 429);
    }
    this.searchTimes.push(now);
  }

  /** Fetch counts URLs, not requests, against its 150 a minute. */
  private takeFetchSlots(count: number): void {
    const now = Date.now();
    while (this.fetchedUrls.length > 0 && now - (this.fetchedUrls[0] ?? 0) >= 60_000) this.fetchedUrls.shift();
    if (this.fetchedUrls.length + count > FETCH_URLS_PER_MINUTE) {
      throw new TinyFishError("TinyFish fetch is at its per-minute limit", "RATE_LIMIT_EXCEEDED", 429);
    }
    for (let index = 0; index < count; index += 1) this.fetchedUrls.push(now);
  }

  async fetchContents(urls: readonly string[], options: FetchOptions): Promise<FetchBatch> {
    const batch = [...new Set(urls)].slice(0, FETCH_MAX_URLS);
    if (batch.length === 0) return { pages: [], errors: [] };
    this.takeFetchSlots(batch.length);
    const perUrl = Math.min(110_000, Math.max(1_000, options.perUrlTimeoutMs ?? FETCH_URL_TIMEOUT_MS));
    const payload: Record<string, unknown> = {
      urls: batch,
      format: options.format,
      purpose: options.purpose,
      per_url_timeout_ms: perUrl,
    };
    if (options.links) payload.links = true;
    if (options.iframeLinks) payload.iframe_links = true;
    if (options.ttlSeconds !== undefined) payload.ttl = options.ttlSeconds;
    const started = Date.now();
    let parsed: FetchBatch;
    try {
      const body = await this.request(
        FETCH_URL,
        { method: "POST", body: JSON.stringify(payload) },
        Math.min(FETCH_TIMEOUT_MS, perUrl + FETCH_SLACK_MS),
      );
      parsed = readFetchBatch(body);
    } catch (error) {
      const rescued = await this.tregPages(batch);
      if (rescued.length === 0) throw error;
      const got = new Set(rescued.map((page) => page.url));
      return { pages: rescued, errors: batch.filter((url) => !got.has(url)).map((url) => ({ url, error: "fetch failed", status: null })) };
    }
    this.note(`Fetch urls=${batch.length} ok=${parsed.pages.length} errors=${parsed.errors.length} ms=${Date.now() - started}`);
    // Link checks need TinyFish's link list; treg only rescues reads.
    if (parsed.errors.length === 0 || options.links) return parsed;
    const rescued = await this.tregPages(parsed.errors.map((failure) => failure.url));
    if (rescued.length === 0) return parsed;
    const got = new Set(rescued.map((page) => page.url));
    return { pages: [...parsed.pages, ...rescued], errors: parsed.errors.filter((failure) => !got.has(failure.url)) };
  }

  /** A posting as markdown. Null when Fetch could not read it. */
  async readPosting(url: string): Promise<FetchedPage | null> {
    const batch = await this.fetchContents([url], {
      format: "markdown",
      purpose: POSTING_PURPOSE,
      iframeLinks: true,
      perUrlTimeoutMs: POSTING_URL_TIMEOUT_MS,
    });
    return batch.pages[0] ?? null;
  }

  async checkLinks(urls: readonly string[]): Promise<FetchBatch> {
    return this.fetchContents(urls, {
      format: "markdown",
      purpose: LINK_CHECK_PURPOSE,
      links: true,
      perUrlTimeoutMs: LINK_URL_TIMEOUT_MS,
      ttlSeconds: LINK_CACHE_SECONDS,
    });
  }

  async fetchPage(url: string): Promise<string> {
    const body = await this.request(
      FETCH_URL,
      {
        method: "POST",
        body: JSON.stringify({
          urls: [url],
          format: "html",
          links: true,
          purpose: FETCH_PURPOSE,
          per_url_timeout_ms: FETCH_URL_TIMEOUT_MS,
        }),
      },
      FETCH_TIMEOUT_MS,
    );
    const page = readFetchPage(body);
    if (page.text.trim()) return page.text;
    const rescued = (await this.tregPages([url]))[0];
    if (rescued) return rescued.text;
    if (page.errorCode) throw new TinyFishError("TinyFish could not fetch that page", page.errorCode, 200);
    return "";
  }

  async scrapeListings(url: string): Promise<string> {
    const started = await this.startListingRun(url);
    return listingsToMarkdown(await this.pollStructured(started.runId, "Listing extraction"));
  }

  /** Agent goal for Meta only. Other boards keep scrapeListings. */
  async scrapeMetaJobs(url: string): Promise<string> {
    const started = await this.startStructuredRun(url, META_JOBS_GOAL, META_JOBS_SCHEMA);
    const result = await this.pollStructured(started.runId, "Meta job extraction");
    return JSON.stringify(result ?? { jobs: [] });
  }

  async inspectJob(url: string, hooks?: InspectHooks): Promise<JobPage> {
    return this.readWithAgent(url, (pageUrl) => this.startJobRun(pageUrl), readJobPage, hooks);
  }

  async inspectApplication(url: string, hooks?: InspectHooks): Promise<ApplicationForm> {
    return this.readWithAgent(url, (pageUrl) => this.startFormRun(pageUrl), readApplicationForm, hooks);
  }

  async startApplication(input: {
    url: string;
    goal: string;
    proxyCountry: ProxyCountry | null;
  }): Promise<{ runId: string }> {
    const payload: Record<string, unknown> = {
      url: input.url,
      goal: input.goal,
      browser_profile: "stealth",
      output_schema: APPLICATION_OUTPUT_SCHEMA,
      agent_config: { max_duration_seconds: 300 },
    };
    if (input.proxyCountry) {
      payload.proxy_config = { enabled: true, country_code: input.proxyCountry };
    }
    const body = await this.request(
      `${AGENT_ORIGIN}/v1/automation/run-async`,
      { method: "POST", body: JSON.stringify(payload) },
      20_000,
    );
    const record = asRecord(body);
    const runId = record ? stringField(record, "run_id") : "";
    if (!runId) {
      throw new TinyFishError("TinyFish did not return a run id", "INVALID_RESPONSE", 200);
    }
    return { runId };
  }

  private async startJobRun(url: string): Promise<{ runId: string }> {
    const body = await this.request(
      `${AGENT_ORIGIN}/v1/automation/run-async`,
      {
        method: "POST",
        body: JSON.stringify({
          url,
          goal: JOB_GOAL,
          browser_profile: "stealth",
          output_schema: JOB_SCHEMA,
          agent_config: { max_duration_seconds: INSPECT_MAX_DURATION_SECONDS },
        }),
      },
      20_000,
    );
    const record = asRecord(body);
    const runId = record ? stringField(record, "run_id") : "";
    if (!runId) throw new TinyFishError("TinyFish did not return a run id", "INVALID_RESPONSE", 200);
    return { runId };
  }

  private async startFormRun(url: string): Promise<{ runId: string }> {
    const body = await this.request(
      `${AGENT_ORIGIN}/v1/automation/run-async`,
      {
        method: "POST",
        body: JSON.stringify({
          url,
          goal: FORM_GOAL,
          browser_profile: "stealth",
          output_schema: FORM_SCHEMA,
          agent_config: { max_duration_seconds: INSPECT_MAX_DURATION_SECONDS },
        }),
      },
      20_000,
    );
    const record = asRecord(body);
    const runId = record ? stringField(record, "run_id") : "";
    if (!runId) throw new TinyFishError("TinyFish did not return a run id", "INVALID_RESPONSE", 200);
    return { runId };
  }

  private async readWithAgent<T>(
    url: string,
    start: (pageUrl: string) => Promise<{ runId: string }>,
    read: (result: unknown, pageUrl: string) => T,
    hooks?: InspectHooks,
  ): Promise<T> {
    let previous: TinyFishError | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (previous?.runId) await this.abandonRun(previous.runId);
      try {
        const started = await start(url);
        this.note(`Job link run ${started.runId} status=STARTED`);
        const snapshot = await this.pollInspect(started.runId, INSPECT_BUDGET_MS);
        throwOnPageStatus(snapshot.result, started.runId);
        return read(snapshot.result, url);
      } catch (error) {
        if (!(error instanceof TinyFishError) || !retryableInspect(error) || attempt === 1) {
          if (error instanceof TinyFishError && error.code === "TIMEOUT" && error.runId && hooks?.onStillReading) {
            await this.keepReading(error, hooks);
            const followed = await this.pollInspect(error.runId, INSPECT_FOLLOW_BUDGET_MS);
            throwOnPageStatus(followed.result, error.runId);
            return read(followed.result, url);
          }
          throw error;
        }
        this.warn(
          `Job link retry after run=${error.runId || "none"} status=${error.code} body=${this.clipBody(error.body || error.message)}`,
        );
        previous = error;
      }
    }
    throw previous ?? new TinyFishError("The job page took too long to open", "TIMEOUT", 0);
  }

  private async keepReading(error: TinyFishError, hooks: InspectHooks): Promise<void> {
    this.note(`Job link follow run=${error.runId} status=${error.code}`);
    try {
      await hooks.onStillReading?.({ runId: error.runId, status: error.code, partial: error.partial });
    } catch (notifyError) {
      const message = notifyError instanceof Error ? notifyError.message : "notify failed";
      this.warn(`Job link notify failed run=${error.runId} status=error body=${this.clipBody(message)}`);
    }
  }

  private async pollInspect(runId: string, budgetMs: number): Promise<RunSnapshot> {
    const waits = inspectPollPlan(budgetMs);
    let last: RunSnapshot | null = null;
    let lastLogged = "";
    for (let index = 0; index <= waits.length; index += 1) {
      try {
        const snapshot = await this.getRun(runId);
        last = snapshot;
        if (snapshot.status !== lastLogged) {
          lastLogged = snapshot.status;
          this.note(`Job link run ${runId} status=${snapshot.status}`);
        }
        if (snapshot.status === "COMPLETED") return snapshot;
        if (snapshot.status === "FAILED" || snapshot.status === "CANCELLED") {
          const body = snapshot.errorMessage || "";
          this.warn(
            `Job link run ${runId} status=${snapshot.status} body=${this.clipBody(body)}${snapshot.errorCategory ? ` category=${snapshot.errorCategory}` : ""}`,
          );
          throw new TinyFishError(
            snapshot.errorMessage || "The job page could not be read",
            failedRunCode(snapshot),
            200,
            body,
            runId,
            snapshot.result,
            snapshot.retryAfterSeconds ?? null,
          );
        }
      } catch (error) {
        if (error instanceof TinyFishError && isPollBlip(error)) {
          this.warn(`Job link poll run=${runId} status=${error.code} body=${this.clipBody(error.body || error.message)}`);
        } else if (error instanceof TinyFishError) {
          throw error.runId
            ? error
            : new TinyFishError(error.message, error.code, error.status, error.body, runId, error.partial);
        } else {
          throw error;
        }
      }
      const wait = waits[index];
      if (wait === undefined) break;
      await (this.options.sleep ?? delay)(wait);
    }
    const status = last?.status ?? "UNKNOWN";
    const body = last?.errorMessage || "";
    this.warn(`Job link timeout run=${runId} status=${status} body=${this.clipBody(body)}`);
    throw new TinyFishError("The job page took too long to open", "TIMEOUT", 0, body, runId, last?.result);
  }

  private async abandonRun(runId: string): Promise<void> {
    try {
      await this.cancelRun(runId);
    } catch (error) {
      const code = error instanceof TinyFishError ? error.code : "error";
      const body = error instanceof TinyFishError ? error.body || error.message : error instanceof Error ? error.message : "";
      this.warn(`Job link cancel run=${runId} status=${code} body=${this.clipBody(body)}`);
    }
  }

  private note(message: string): void {
    (this.options.log ?? silentLogger).info(message);
  }

  private warn(message: string): void {
    (this.options.log ?? silentLogger).warn(message);
  }

  private clipBody(value: string): string {
    return redactSecret(value, this.options.apiKey).replace(/\s+/g, " ").trim().slice(0, 500);
  }

  private async pollStructured(runId: string, label: string): Promise<unknown> {
    for (let attempt = 0; attempt < LISTING_POLLS; attempt += 1) {
      const snapshot = await this.getRun(runId);
      if (snapshot.status === "COMPLETED") return snapshot.result;
      if (snapshot.status === "FAILED" || snapshot.status === "CANCELLED") {
        throw new TinyFishError(snapshot.errorMessage || `${label} did not finish`, snapshot.status, 200);
      }
      await (this.options.sleep ?? delay)(LISTING_POLL_MS);
    }
    throw new TinyFishError(`${label} timed out`, "TIMEOUT", 0);
  }

  private async startListingRun(url: string): Promise<{ runId: string }> {
    return this.startStructuredRun(url, LISTING_GOAL, LISTING_SCHEMA);
  }

  private async startStructuredRun(
    url: string,
    goal: string,
    outputSchema: { type: string; properties: object; required: string[] },
  ): Promise<{ runId: string }> {
    const body = await this.request(
      `${AGENT_ORIGIN}/v1/automation/run-async`,
      {
        method: "POST",
        body: JSON.stringify({
          url,
          goal,
          browser_profile: "stealth",
          output_schema: outputSchema,
          agent_config: { max_duration_seconds: LISTING_MAX_DURATION_SECONDS },
        }),
      },
      20_000,
    );
    const record = asRecord(body);
    const runId = record ? stringField(record, "run_id") : "";
    if (!runId) throw new TinyFishError("TinyFish did not return a run id", "INVALID_RESPONSE", 200);
    return { runId };
  }

  async getRun(runId: string): Promise<RunSnapshot> {
    const body = await this.request(
      `${AGENT_ORIGIN}/v1/runs/${encodeRunId(runId)}?screenshots=none&html=none`,
      { method: "GET" },
      15_000,
    );
    const record = asRecord(body);
    const status = record ? stringField(record, "status") : "";
    if (!record || !isRunStatus(status)) {
      throw new TinyFishError("TinyFish returned an unexpected run status", "INVALID_RESPONSE", 200);
    }
    const error = asRecord(record.error);
    const snapshot: RunSnapshot = {
      runId: stringField(record, "run_id") || runId,
      status,
      result: record.result,
    };
    const errorMessage = error ? stringField(error, "message") : "";
    if (errorMessage) snapshot.errorMessage = errorMessage;
    const errorCode = error ? stringField(error, "code") : "";
    if (errorCode) snapshot.errorCode = errorCode;
    const category = error ? stringField(error, "category") : "";
    if (isRunErrorCategory(category)) snapshot.errorCategory = category;
    const retryAfter = error?.retry_after;
    if (typeof retryAfter === "number" && Number.isFinite(retryAfter)) snapshot.retryAfterSeconds = retryAfter;
    return snapshot;
  }

  /** Proof for an agent submit: the latest run step that captured a screenshot. */
  async confirmationImage(runId: string): Promise<Uint8Array | null> {
    let steps: unknown[];
    try {
      const body = await this.request(`${AGENT_ORIGIN}/v1/runs/${encodeRunId(runId)}?screenshots=url&html=none`, { method: "GET" }, 15_000);
      const record = asRecord(body);
      steps = Array.isArray(record?.steps) ? record.steps : [];
    } catch {
      return null;
    }
    for (const stepId of screenshotStepIds(steps).slice(0, STEP_SCREENSHOT_TRIES)) {
      const bytes = await this.stepScreenshot(runId, stepId);
      if (bytes) return bytes;
    }
    return null;
  }

  private async stepScreenshot(runId: string, stepId: string): Promise<Uint8Array | null> {
    try {
      const response = await this.fetchImpl(
        `${AGENT_ORIGIN}/v1/runs/${encodeRunId(runId)}/steps/${stepId}/screenshot`,
        {
          method: "GET",
          headers: { "X-API-Key": this.options.apiKey, Accept: "image/jpeg" },
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!response.ok) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      return isJpeg(bytes) ? bytes : null;
    } catch {
      return null;
    }
  }

  async cancelRun(runId: string): Promise<void> {
    await this.request(
      `${AGENT_ORIGIN}/v1/runs/${encodeRunId(runId)}/cancel`,
      { method: "POST" },
      15_000,
    );
  }

  private async request(url: string, init: { method: string; body?: string }, timeoutMs: number): Promise<unknown> {
    if (!this.options.apiKey) {
      throw new TinyFishError("TINYFISH_API_KEY is not set", "MISSING_API_KEY", 401);
    }
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: init.method,
        body: init.body,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "X-API-Key": this.options.apiKey,
          Accept: "application/json",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.name : "FETCH_FAILED";
      throw new TinyFishError("TinyFish request failed", message === "TimeoutError" ? "TIMEOUT" : "FETCH_FAILED", 0);
    }
    const text = await response.text();
    const body = text ? parseJson(text) : {};
    if (!response.ok) {
      const record = asRecord(body);
      const error = record ? asRecord(record.error) : null;
      throw new TinyFishError(
        describeTinyFishError(error, response.statusText || "TinyFish request failed"),
        (error && stringField(error, "code")) || "HTTP_ERROR",
        response.status,
        redactSecret(text, this.options.apiKey),
        "",
        undefined,
        retryAfterSeconds(response.headers.get("retry-after")),
      );
    }
    const record = asRecord(body);
    const error = record ? asRecord(record.error) : null;
    // A run snapshot may carry error.message beside status FAILED. That is the run, not a bad HTTP call.
    const runStatus = record ? stringField(record, "status") : "";
    if (error && stringField(error, "message") && !isRunStatus(runStatus)) {
      throw new TinyFishError(
        describeTinyFishError(error, "TinyFish request failed"),
        stringField(error, "code") || "REQUEST_FAILED",
        response.status,
        redactSecret(text, this.options.apiKey),
      );
    }
    return body;
  }
}

function describeTinyFishError(error: Record<string, unknown> | null, fallback: string): string {
  const message = (error && stringField(error, "message")) || fallback;
  const details = formatErrorDetails(error?.details);
  if (!details || message.includes(details)) return message;
  return `${message} (${details})`;
}

function formatErrorDetails(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item) {
      parts.push(item);
      continue;
    }
    const record = asRecord(item);
    if (!record) continue;
    const path = errorPath(record.path);
    const detail = stringField(record, "message");
    if (path && detail) parts.push(`${path}: ${detail}`);
    else if (detail) parts.push(detail);
  }
  return parts.join("; ");
}

function errorPath(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => (typeof part === "string" || typeof part === "number" ? String(part) : ""))
    .filter(Boolean)
    .join(".");
}

function retryAfterSeconds(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 600);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.min(600, Math.max(0, Math.ceil((at - Date.now()) / 1000))) : null;
}

function redactSecret(text: string, secret: string): string {
  const safe = secret ? text.split(secret).join("[redacted]") : text;
  return safe.slice(0, 4000);
}

export function explainTinyFish(error: unknown): string {
  if (error instanceof TinyFishError) {
    if (error.code === "MISSING_API_KEY" || error.status === 401) {
      return "I can't reach the page reader. Set EXA_API_KEY on the machine running the bot.";
    }
    if (error.code === "INSUFFICIENT_CREDITS" || error.status === 402) {
      return "The page reader is out of credits, so I couldn't run that. Top up and try again.";
    }
    if (
      error.code === "RATE_LIMIT_EXCEEDED" ||
      error.code === "DAILY_LIMIT_EXCEEDED" ||
      error.code === "FREE_ALLOWANCE_EXHAUSTED"
    ) {
      return "The page reader rate-limited this request. Try again later.";
    }
    if (error.code === "POSTING_CLOSED") return "That posting says it is closed or no longer taking applications.";
    if (error.code === "PAGE_NOT_FOUND") return "That link opens a page that no longer exists. Paste a fresh link to the posting.";
    if (error.code === "NOT_A_POSTING") return "That link is a list of jobs, not one posting. Paste the link to the role itself.";
    if (error.code === "SITE_BLOCKED") return "The site blocked the automated reader. Open it yourself, or paste a different link to the same role.";
    if (error.code === "AGENT_DISABLED") return "I couldn't run that step automatically. Open the link and apply there, and tell me when it's done.";
    return `I couldn't finish that (${error.code}). Try again in a little while.`;
  }
  return "Something went wrong reading that page. Try again in a little while.";
}

export function readFetchPage(body: unknown): { text: string; errorCode: string } {
  if (typeof body === "string") return { text: body, errorCode: "" };
  const record = asRecord(body);
  if (!record) return { text: "", errorCode: "" };
  const chunks: string[] = [];
  const direct = stringField(record, "content") || stringField(record, "text") || stringField(record, "markdown");
  if (direct) chunks.push(direct);
  if (Array.isArray(record.results)) {
    for (const item of record.results) {
      if (typeof item === "string" && item) {
        chunks.push(item);
        continue;
      }
      const hit = asRecord(item);
      if (!hit) continue;
      const text = stringField(hit, "content") || stringField(hit, "text") || stringField(hit, "markdown") || stringField(hit, "html");
      if (text) chunks.push(text);
      const links = linkMarkdown(hit.links);
      if (links) chunks.push(links);
    }
  }
  return { text: chunks.join("\n"), errorCode: firstFetchError(record.errors) };
}

export function readFetchBatch(body: unknown): FetchBatch {
  const record = asRecord(body);
  const pages: FetchedPage[] = [];
  const errors: FetchFailure[] = [];
  for (const item of Array.isArray(record?.results) ? record.results : []) {
    const hit = asRecord(item);
    if (!hit) continue;
    const url = stringField(hit, "url");
    if (!url) continue;
    const text = stringField(hit, "text") || stringField(hit, "content") || stringField(hit, "markdown") || stringField(hit, "html");
    pages.push({
      url,
      finalUrl: stringField(hit, "final_url") || url,
      title: stringField(hit, "title"),
      description: stringField(hit, "description"),
      text,
      publishedDate: stringField(hit, "published_date"),
      links: stringList(hit.links),
      iframeLinks: stringList(hit.iframe_links),
    });
  }
  for (const item of Array.isArray(record?.errors) ? record.errors : []) {
    const failure = asRecord(item);
    if (!failure) continue;
    const status = failure.status;
    errors.push({
      url: stringField(failure, "url"),
      error: stringField(failure, "error") || stringField(failure, "code") || "unknown",
      status: typeof status === "number" ? status : null,
    });
  }
  return { pages, errors };
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

export function readApplicationForm(result: unknown, pageUrl: string): ApplicationForm {
  const page = readJobPage(result, pageUrl);
  const record = asRecord(result) ?? asRecord(typeof result === "string" ? parseJson(result) : null);
  const blocker = normalizeBlocker(record ? stringField(record, "blocker") : "");
  return {
    ...page,
    blocker,
    blockerNote: record ? stringField(record, "blocker_note") || stringField(record, "blockerNote") : "",
    fields: normalizeFields(record?.fields),
  };
}

/**
 * COMPLETED means the browser ran, not that the goal worked. The goal reports page_status,
 * and a result that only mentions a captcha or a block extracted nothing.
 */
export function pageStatusCode(result: unknown): "SITE_BLOCKED" | "POSTING_CLOSED" | "PAGE_NOT_FOUND" | "NOT_A_POSTING" | null {
  const record = asRecord(result) ?? asRecord(typeof result === "string" ? parseJson(result) : null);
  switch (record ? stringField(record, "page_status") : "") {
    case "blocked":
      return "SITE_BLOCKED";
    case "closed":
      return "POSTING_CLOSED";
    case "not_found":
      return "PAGE_NOT_FOUND";
    case "not_a_posting":
      return "NOT_A_POSTING";
    default:
      break;
  }
  if (record && (stringField(record, "title") || stringField(record, "apply_url"))) return null;
  const text = typeof result === "string" ? result : JSON.stringify(result ?? "");
  return /captcha|access denied|blocked|forbidden/i.test(text) ? "SITE_BLOCKED" : null;
}

export function throwOnPageStatus(result: unknown, runId: string): void {
  const code = pageStatusCode(result);
  if (code) throw new TinyFishError(PAGE_STATUS_MESSAGE[code], code, 200, "", runId);
}

const PAGE_STATUS_MESSAGE: Record<NonNullable<ReturnType<typeof pageStatusCode>>, string> = {
  SITE_BLOCKED: "The site blocked the agent",
  POSTING_CLOSED: "The posting is closed",
  PAGE_NOT_FOUND: "The posting was not found",
  NOT_A_POSTING: "The page lists many jobs, not one posting",
};

export function readJobPage(result: unknown, pageUrl: string): JobPage {
  const record = asRecord(result) ?? asRecord(typeof result === "string" ? parseJson(result) : null);
  const pick = (key: string): string => (record ? stringField(record, key) : "");
  const applyUrl = pick("apply_url") || pick("applyUrl") || pageUrl;
  return {
    title: pick("title") || "Untitled role",
    company: pick("company") || pick("organisation"),
    location: pick("location"),
    remote: pick("remote") || pick("remote_status") || "unknown",
    deadline: pick("deadline"),
    requirements: pick("requirements"),
    eligibility: pick("eligibility"),
    salary: pick("salary"),
    applyUrl,
    pageUrl,
    posted: pick("posted") || pick("date_posted") || pick("datePosted"),
  };
}

export function listingsToMarkdown(result: unknown): string {
  const record = asRecord(result);
  const list = Array.isArray(result) ? result : record && Array.isArray(record.listings) ? record.listings : [];
  const lines: string[] = [];
  for (const item of list) {
    const hit = asRecord(item);
    if (!hit) continue;
    const url = stringField(hit, "url");
    const title = stringField(hit, "title") || titleFromUrl(url);
    if (!url || !title) continue;
    lines.push(`[${title.replace(/[\[\]]/g, "")}](${url})`);
    const posted = stringField(hit, "posted");
    if (posted) lines.push(`Posted: ${posted}`);
    const commitment = stringField(hit, "commitment");
    if (commitment) lines.push(commitment);
    const workplace = stringField(hit, "workplace");
    if (workplace) lines.push(workplace);
    const summary = stringField(hit, "summary");
    if (summary) lines.push(summary);
  }
  return lines.join("\n");
}

function linkMarkdown(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const lines: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item) {
      lines.push(`[${titleFromUrl(item)}](${item})`);
      continue;
    }
    const hit = asRecord(item);
    if (!hit) continue;
    const url = stringField(hit, "url") || stringField(hit, "href");
    const title = stringField(hit, "text") || stringField(hit, "title") || titleFromUrl(url);
    if (url && title) lines.push(`[${title.replace(/[\[\]]/g, "")}](${url})`);
  }
  return lines.join("\n");
}

function titleFromUrl(url: string): string {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const text = decodeURIComponent(parts[index] ?? "")
        .replace(/\.[a-z0-9]+$/i, "")
        .replace(/[-_]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (text && !/^\d+$/.test(text)) return text;
    }
    return "";
  } catch {
    return "";
  }
}

function firstFetchError(value: unknown): string {
  if (!Array.isArray(value)) return "";
  for (const item of value) {
    const hit = asRecord(item);
    if (!hit) continue;
    const code = stringField(hit, "error") || stringField(hit, "code");
    if (code) return code;
  }
  return "";
}

function retryableInspect(error: TinyFishError): boolean {
  if (error.code === "CANCELLED" || error.code === "MISSING_API_KEY" || error.code === "INVALID_INPUT") return false;
  if (error.code in PAGE_STATUS_MESSAGE) return false;
  if (error.code === "INVALID_RESPONSE" || error.code === "INSUFFICIENT_CREDITS") return false;
  if (error.status === 400 || error.status === 401 || error.status === 402) return false;
  if (error.code === "TIMEOUT" || error.code === "FAILED" || error.code === "FETCH_FAILED") return true;
  return error.status === 429 || error.status >= 500;
}

/**
 * SYSTEM_FAILURE and UNKNOWN are worth one more run. AGENT_FAILURE needs different input and
 * BILLING_FAILURE needs money, so those keep the run's own code and are not retried.
 */
function failedRunCode(snapshot: RunSnapshot): string {
  if (snapshot.status !== "FAILED") return snapshot.status;
  switch (snapshot.errorCategory) {
    case "AGENT_FAILURE":
    case "BILLING_FAILURE":
      return snapshot.errorCode || snapshot.errorCategory;
    case "SYSTEM_FAILURE":
    case "UNKNOWN":
    case undefined:
      return "FAILED";
    default:
      return assertNever(snapshot.errorCategory);
  }
}

/** A single poll request dying must not end the whole read. The run itself may still be going. */
function isPollBlip(error: TinyFishError): boolean {
  return error.status === 0 && error.runId === "" && (error.code === "TIMEOUT" || error.code === "FETCH_FAILED");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseHits(body: unknown): SearchHit[] {
  const record = asRecord(body);
  if (!record || !Array.isArray(record.results)) {
    throw new TinyFishError("Search response was missing results", "INVALID_RESPONSE", 200);
  }
  const hits: SearchHit[] = [];
  for (const item of record.results) {
    const hit = asRecord(item);
    if (!hit) continue;
    const title = stringField(hit, "title");
    const url = stringField(hit, "url");
    if (!title || !url) continue;
    const posted = stringField(hit, "date") || stringField(hit, "posted");
    hits.push({
      title,
      url,
      siteName: stringField(hit, "site_name"),
      snippet: stringField(hit, "snippet"),
      ...(posted ? { posted } : {}),
    });
  }
  return hits;
}

function encodeRunId(runId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(runId)) {
    throw new TinyFishError("Refusing to call TinyFish with an unexpected run id", "INVALID_INPUT", 400);
  }
  return runId;
}

const STEP_SCREENSHOT_TRIES = 3;
const STEP_ID = /^[A-Za-z0-9_-]+$/;

/** Step ids newest first, only steps that captured a screenshot. The confirmation page is the last one. */
export function screenshotStepIds(steps: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = asRecord(steps[index]);
    if (!step) continue;
    const id = stringField(step, "id");
    const shot = step.screenshot;
    if (!STEP_ID.test(id) || typeof shot !== "string" || !shot.trim()) continue;
    ids.push(id);
  }
  return ids;
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.byteLength > 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

function isRunErrorCategory(value: string): value is RunErrorCategory {
  return value === "SYSTEM_FAILURE" || value === "AGENT_FAILURE" || value === "BILLING_FAILURE" || value === "UNKNOWN";
}

function isRunStatus(value: string): value is RunStatus {
  switch (value) {
    case "PENDING":
    case "RUNNING":
    case "COMPLETED":
    case "FAILED":
    case "CANCELLED":
      return true;
    default:
      return false;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}
