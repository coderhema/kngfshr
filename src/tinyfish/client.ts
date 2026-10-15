import type { NeededField } from "../jobs/form.js";
import { normalizeBlocker, normalizeFields } from "../jobs/form.js";
import { SEARCH_EXCLUDE_DOMAINS, type JobSearchRequest } from "../jobs/search.js";
import { APPLICATION_OUTPUT_SCHEMA } from "../jobs/apply.js";
import type { ProxyCountry } from "../config.js";
import { silentLogger, type Logger, type RunSnapshot, type RunStatus, type SearchHit } from "../types.js";

const SEARCH_URL = "https://api.search.tinyfish.ai";
const FETCH_URL = "https://api.fetch.tinyfish.ai";
const AGENT_ORIGIN = "https://agent.tinyfish.ai";
const FETCH_TIMEOUT_MS = 150_000;
const FETCH_URL_TIMEOUT_MS = 90_000;
const LISTING_POLLS = 40;
const LISTING_POLL_MS = 3_000;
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

const JOB_GOAL =
  "Open this job page and extract the posting. Do not submit or log in. Return the title, company, location, remote status (remote, hybrid, onsite, or unknown), deadline, the date the company posted it, requirements, eligibility for students from OND through BSc and for applicants in EMEA, salary if it is shown, and the apply URL. Use an empty string for anything the page does not show, including the posted date. Do not invent fields or a posted date.";
const FORM_GOAL =
  "Open this job's application form. Click Apply if the page is only a description. Do not submit, log in, create an account, or solve a captcha. List every required field. Use keys name, email, phone, cv, school, course, level, graduation_year, location, or skills when they match, and key other with the visible label otherwise. If the form cannot be completed without a login, a captcha, or creating an account, set blocker to login, captcha, or account. Otherwise blocker is none. Also extract the title, company, location, remote status, deadline, the date the company posted it, requirements, eligibility for OND through BSc and for applicants in EMEA, salary, and the apply URL. Use an empty string when the page does not show it. Do not invent a posted date.";
const FORM_SCHEMA = {
  type: "object",
  properties: {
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
    blocker: { type: "string" },
    blocker_note: { type: "string" },
    fields: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          required: { type: "boolean" },
        },
        required: ["key", "label", "required"],
      },
    },
  },
  required: ["title", "company", "location", "remote", "deadline", "posted", "requirements", "eligibility", "salary", "apply_url", "blocker", "blocker_note", "fields"],
};
const JOB_SCHEMA = {
  type: "object",
  properties: {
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
  required: ["title", "company", "location", "remote", "deadline", "posted", "requirements", "eligibility", "salary", "apply_url"],
};
const FETCH_PURPOSE =
  "Collect current job, internship, graduate programme, fellowship, and scholarship listings with each title and link.";
const LISTING_GOAL =
  "Extract up to 30 current openings on this page: jobs, internships, graduate programmes, fellowships, and scholarships. For each one return the visible title, the absolute URL of that listing, the date it was posted if the page shows it, the type (internship or full-time) if shown, remote or on-site if shown, and one sentence on the role or key requirements if the page states it. Use an empty string when the page does not show that fact. Do not invent a posted date. Skip menus, login, privacy, and category indexes.";
const LISTING_SCHEMA = {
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

export interface TinyFish {
  search(request: JobSearchRequest): Promise<SearchHit[]>;
  fetchPage(url: string): Promise<string>;
  scrapeListings(url: string): Promise<string>;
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

  constructor(
    private readonly options: {
      apiKey: string;
      fetchImpl?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
      log?: Logger;
    },
  ) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async search(request: JobSearchRequest): Promise<SearchHit[]> {
    const params = new URLSearchParams({
      query: request.query,
      purpose: request.purpose,
      language: "en",
      exclude_domains: SEARCH_EXCLUDE_DOMAINS,
    });
    if (request.countryCode) params.set("location", request.countryCode);
    const body = await this.request(`${SEARCH_URL}?${params.toString()}`, { method: "GET" }, 15_000);
    return parseHits(body);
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
    if (page.errorCode) throw new TinyFishError("TinyFish could not fetch that page", page.errorCode, 200);
    return "";
  }

  async scrapeListings(url: string): Promise<string> {
    const started = await this.startListingRun(url);
    for (let attempt = 0; attempt < LISTING_POLLS; attempt += 1) {
      const snapshot = await this.getRun(started.runId);
      if (snapshot.status === "COMPLETED") return listingsToMarkdown(snapshot.result);
      if (snapshot.status === "FAILED" || snapshot.status === "CANCELLED") {
        throw new TinyFishError(snapshot.errorMessage || "Listing extraction did not finish", snapshot.status, 200);
      }
      await (this.options.sleep ?? delay)(LISTING_POLL_MS);
    }
    throw new TinyFishError("Listing extraction timed out", "TIMEOUT", 0);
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
      api_integration: "kngfshr",
      output_schema: APPLICATION_OUTPUT_SCHEMA,
      agent_config: {
        max_steps: 80,
        max_duration_seconds: 300,
      },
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
          api_integration: "kngfshr",
          output_schema: JOB_SCHEMA,
          agent_config: { max_steps: 40, max_duration_seconds: INSPECT_MAX_DURATION_SECONDS },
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
          api_integration: "kngfshr",
          output_schema: FORM_SCHEMA,
          agent_config: { max_steps: 40, max_duration_seconds: INSPECT_MAX_DURATION_SECONDS },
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
        return read(snapshot.result, url);
      } catch (error) {
        if (!(error instanceof TinyFishError) || !retryableInspect(error) || attempt === 1) {
          if (error instanceof TinyFishError && error.code === "TIMEOUT" && error.runId && hooks?.onStillReading) {
            await this.keepReading(error, hooks);
            const followed = await this.pollInspect(error.runId, INSPECT_FOLLOW_BUDGET_MS);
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
          this.warn(`Job link run ${runId} status=${snapshot.status} body=${this.clipBody(body)}`);
          throw new TinyFishError(
            snapshot.errorMessage || "The job page could not be read",
            snapshot.status,
            200,
            body,
            runId,
            snapshot.result,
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

  private async startListingRun(url: string): Promise<{ runId: string }> {
    const body = await this.request(
      `${AGENT_ORIGIN}/v1/automation/run-async`,
      {
        method: "POST",
        body: JSON.stringify({
          url,
          goal: LISTING_GOAL,
          browser_profile: "stealth",
          api_integration: "kngfshr",
          output_schema: LISTING_SCHEMA,
          agent_config: { max_steps: 40, max_duration_seconds: 120 },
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
    const body = await this.request(`${AGENT_ORIGIN}/v1/runs/${encodeRunId(runId)}`, { method: "GET" }, 15_000);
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
    return snapshot;
  }

  async confirmationImage(runId: string): Promise<Uint8Array | null> {
    try {
      const body = await this.request(`${AGENT_ORIGIN}/v1/runs/${encodeRunId(runId)}`, { method: "GET" }, 15_000);
      const record = asRecord(body);
      const steps = Array.isArray(record?.steps) ? record.steps : [];
      let stepId = "";
      for (const step of steps) {
        const item = asRecord(step);
        const id = item ? stringField(item, "id") : "";
        if (id) stepId = id;
      }
      if (!stepId) return null;
      const response = await this.fetchImpl(
        `${AGENT_ORIGIN}/v1/runs/${encodeRunId(runId)}/steps/${encodeURIComponent(stepId)}/screenshot`,
        {
          method: "GET",
          headers: { "X-API-Key": this.options.apiKey, Accept: "image/jpeg" },
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!response.ok) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      return bytes.byteLength > 2 && bytes[0] === 0xff && bytes[1] === 0xd8 ? bytes : null;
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

function redactSecret(text: string, secret: string): string {
  const safe = secret ? text.split(secret).join("[redacted]") : text;
  return safe.slice(0, 4000);
}

export function explainTinyFish(error: unknown): string {
  if (error instanceof TinyFishError) {
    if (error.code === "MISSING_API_KEY" || error.status === 401) {
      return "I can't reach TinyFish. Set TINYFISH_API_KEY on the machine running the bot.";
    }
    if (error.code === "INSUFFICIENT_CREDITS" || error.status === 402) {
      return "TinyFish is out of credits, so I couldn't run that. Top up the wallet and try again.";
    }
    if (
      error.code === "RATE_LIMIT_EXCEEDED" ||
      error.code === "DAILY_LIMIT_EXCEEDED" ||
      error.code === "FREE_ALLOWANCE_EXHAUSTED"
    ) {
      return "TinyFish rate-limited this request. Try again later.";
    }
    return `TinyFish couldn't finish that (${error.code}). Try again in a little while.`;
  }
  return "Something went wrong talking to TinyFish. Try again in a little while.";
}

export function extractPageText(body: unknown): string {
  return readFetchPage(body).text;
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
    const slug = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    return decodeURIComponent(slug)
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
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
  if (error.code === "INVALID_RESPONSE" || error.code === "INSUFFICIENT_CREDITS") return false;
  if (error.status === 400 || error.status === 401 || error.status === 402) return false;
  if (error.code === "TIMEOUT" || error.code === "FAILED" || error.code === "FETCH_FAILED") return true;
  return error.status === 429 || error.status >= 500;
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
    const posted = stringField(hit, "posted") || stringField(hit, "datePosted") || stringField(hit, "date_posted");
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
