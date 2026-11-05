/**
 * Exa API client. https://exa.ai/docs (OpenAPI: https://exa.ai/docs/exa-spec.yaml)
 *
 * - POST /search: ranked web results with optional contents (highlights, text, summary).
 *   Date windows use startPublishedDate/endPublishedDate, hosts use includeDomains/excludeDomains,
 *   and userLocation localizes results. type "auto" is the balanced default.
 * - POST /contents: text, highlights, summary (with a JSON schema), and extras.links for known URLs.
 *   maxAgeHours 0 always fetches fresh, a low value prefers fresh, omitted uses cache then live.
 *   livecrawlTimeout caps a live fetch (default 10s). Per-URL failures come back in statuses[].
 * - POST /answer: an LLM answer with citations, grounded on an Exa search.
 * - POST /findSimilar: deprecated by Exa in favour of /search, kept for callers that have a seed URL.
 *
 * Auth is the x-api-key header. Default rate limit is 10 QPS for /search and /answer and 100 QPS
 * for /contents, per team. 402 means out of credits, 429 means the team is over its rate limit.
 * The key is only read from the environment by the caller and is never logged.
 */

import { silentLogger, type Logger } from "../types.js";

export const EXA_ORIGIN = "https://api.exa.ai";
const SEARCH_TIMEOUT_MS = 25_000;
const CONTENTS_TIMEOUT_MS = 45_000;
const ANSWER_TIMEOUT_MS = 45_000;
/** Team default is 10 QPS for /search and /answer. Stay a little under it. */
const SEARCH_PER_SECOND = 8;
/** /contents allows 100 QPS. */
const CONTENTS_PER_SECOND = 60;
/** After a 402 (credits) or 401 (key), skip Exa for this long so fallbacks answer at once. */
export const EXA_COOLDOWN_MS = 10 * 60_000;

export type ExaSearchType = "auto" | "lite" | "deep-lite" | "deep" | "fast" | "instant";

export interface ExaContentsOptions {
  text?: boolean | { maxCharacters?: number; includeHtmlTags?: boolean; verbosity?: "compact" | "standard" | "full" };
  highlights?: boolean | { query?: string; maxCharacters?: number };
  summary?: { query?: string; schema?: Record<string, unknown> };
  extras?: { links?: number; imageLinks?: number };
  /** 0 always fetches fresh, -1 is cache only, omitted uses cache then a live fetch. */
  maxAgeHours?: number;
  livecrawlTimeout?: number;
}

export interface ExaSearchInput {
  query: string;
  type?: ExaSearchType;
  numResults?: number;
  includeDomains?: string[];
  excludeDomains?: string[];
  /** ISO 8601. Only links published after this. */
  startPublishedDate?: string;
  endPublishedDate?: string;
  category?: "company" | "people" | "news" | "publication" | "personal site" | "financial report";
  /** Two-letter ISO country code. */
  userLocation?: string;
  objective?: string;
  contents?: ExaContentsOptions;
}

export interface ExaResult {
  id: string;
  url: string;
  title: string;
  publishedDate: string;
  author: string;
  text: string;
  highlights: string[];
  summary: string;
  links: string[];
  /** Structured entities for category "people" / "company" results (type "person" or "company", with properties). */
  entities?: Record<string, unknown>[];
}

export interface ExaStatus {
  id: string;
  status: "success" | "error";
  /** CRAWL_NOT_FOUND, CRAWL_HTTP_403, CRAWL_TIMEOUT, CRAWL_LIVECRAWL_TIMEOUT, SOURCE_NOT_AVAILABLE, ... */
  tag: string;
  httpStatusCode: number | null;
}

export interface ExaContentsResult {
  results: ExaResult[];
  statuses: ExaStatus[];
}

export interface ExaAnswer {
  answer: string;
  citations: { url: string; title: string }[];
}

export class ExaError extends Error {
  constructor(
    message: string,
    /** Exa's machine tag (e.g. NO_MORE_CREDITS, RATE_LIMIT_EXCEEDED), or our own (MISSING_API_KEY, TIMEOUT). */
    readonly tag: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ExaError";
  }
}

export class ExaClient {
  private readonly fetchImpl: typeof fetch;
  private readonly searchTimes: number[] = [];
  private readonly contentsTimes: number[] = [];
  private offUntil = 0;
  private offReason = "";

  constructor(
    private readonly options: {
      apiKey: string;
      fetchImpl?: typeof fetch;
      log?: Logger;
      now?: () => number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  enabled(): boolean {
    return this.options.apiKey.trim().length > 0;
  }

  /** True while Exa is skipped after a credits or key refusal. */
  coolingDown(): boolean {
    return this.now() < this.offUntil;
  }

  coolingReason(): string {
    return this.coolingDown() ? this.offReason : "";
  }

  async search(input: ExaSearchInput): Promise<ExaResult[]> {
    const body: Record<string, unknown> = { query: input.query.slice(0, 2000), type: input.type ?? "auto" };
    if (input.numResults) body.numResults = Math.max(1, Math.min(100, input.numResults));
    if (input.includeDomains && input.includeDomains.length > 0) body.includeDomains = input.includeDomains;
    else if (input.excludeDomains && input.excludeDomains.length > 0) body.excludeDomains = input.excludeDomains;
    if (input.startPublishedDate) body.startPublishedDate = input.startPublishedDate;
    if (input.endPublishedDate) body.endPublishedDate = input.endPublishedDate;
    if (input.category) body.category = input.category;
    if (input.userLocation && /^[A-Za-z]{2}$/.test(input.userLocation)) body.userLocation = input.userLocation.toUpperCase();
    if (input.objective) body.objective = input.objective.slice(0, 4096);
    if (input.contents) body.contents = input.contents;
    await this.takeSlot(this.searchTimes, SEARCH_PER_SECOND);
    const response = await this.post("/search", body, SEARCH_TIMEOUT_MS);
    return readResults(response);
  }

  async contents(urls: readonly string[], options: ExaContentsOptions): Promise<ExaContentsResult> {
    const list = [...new Set(urls.filter((url) => /^https?:\/\//i.test(url)))].slice(0, 100);
    if (list.length === 0) return { results: [], statuses: [] };
    await this.takeSlot(this.contentsTimes, CONTENTS_PER_SECOND);
    const liveMs = options.livecrawlTimeout ?? 10_000;
    const response = await this.post("/contents", { urls: list, ...options }, Math.min(CONTENTS_TIMEOUT_MS, liveMs + 20_000));
    return { results: readResults(response), statuses: readStatuses(response) };
  }

  async answer(query: string, options: { text?: boolean } = {}): Promise<ExaAnswer> {
    await this.takeSlot(this.searchTimes, SEARCH_PER_SECOND);
    const response = asRecord(await this.post("/answer", { query: query.slice(0, 2000), ...(options.text ? { text: true } : {}) }, ANSWER_TIMEOUT_MS));
    const answer = response?.answer;
    const citations = Array.isArray(response?.citations) ? response.citations : [];
    return {
      answer: typeof answer === "string" ? answer : answer ? JSON.stringify(answer) : "",
      citations: citations
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => item !== null)
        .map((item) => ({ url: str(item.url), title: str(item.title) }))
        .filter((item) => item.url),
    };
  }

  /** Deprecated by Exa; prefer search(). */
  async findSimilar(url: string, options: { numResults?: number; excludeSourceDomain?: boolean; contents?: ExaContentsOptions } = {}): Promise<ExaResult[]> {
    await this.takeSlot(this.searchTimes, SEARCH_PER_SECOND);
    const body: Record<string, unknown> = { url };
    if (options.numResults) body.numResults = options.numResults;
    if (options.excludeSourceDomain) body.excludeSourceDomain = true;
    if (options.contents) body.contents = options.contents;
    return readResults(await this.post("/findSimilar", body, SEARCH_TIMEOUT_MS));
  }

  private async takeSlot(times: number[], perSecond: number): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const now = this.now();
      while (times.length > 0 && now - (times[0] ?? 0) >= 1_000) times.shift();
      if (times.length < perSecond) {
        times.push(now);
        return;
      }
      await this.sleep(Math.max(25, 1_000 - (now - (times[0] ?? now))));
    }
    throw new ExaError("Exa is at its per-second limit", "RATE_LIMIT_EXCEEDED", 429);
  }

  private async post(path: string, payload: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (!this.enabled()) throw new ExaError("EXA_API_KEY is not set", "MISSING_API_KEY", 401);
    if (this.coolingDown()) throw new ExaError(`Exa is paused: ${this.offReason}`, "COOLING_DOWN", 402);
    let response: Response;
    const started = this.now();
    try {
      response = await this.fetchImpl(`${EXA_ORIGIN}${path}`, {
        method: "POST",
        headers: { "x-api-key": this.options.apiKey, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      this.warn(`Exa ${path} failed ${timeout ? "TIMEOUT" : "FETCH_FAILED"} ms=${this.now() - started}`);
      throw new ExaError("Exa request failed", timeout ? "TIMEOUT" : "FETCH_FAILED", 0);
    }
    const text = await response.text();
    const body = text ? parseJson(text) : {};
    if (!response.ok) {
      const record = asRecord(body);
      const tag = str(record?.tag) || `HTTP_${response.status}`;
      const message = this.redact(str(record?.error) || response.statusText || "Exa request failed").slice(0, 300);
      if (response.status === 401 || response.status === 402) {
        this.offUntil = this.now() + EXA_COOLDOWN_MS;
        this.offReason = response.status === 402 ? "Exa is out of credits" : "Exa rejected the API key";
      }
      this.warn(`Exa ${path} status=${response.status} tag=${tag} ms=${this.now() - started}`);
      throw new ExaError(message, tag, response.status);
    }
    (this.options.log ?? silentLogger).info(`Exa ${path} ok ms=${this.now() - started}`);
    return body;
  }

  private redact(text: string): string {
    const key = this.options.apiKey;
    return key ? text.split(key).join("[redacted]") : text;
  }

  private warn(message: string): void {
    (this.options.log ?? silentLogger).warn(message);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private sleep(ms: number): Promise<void> {
    return (this.options.sleep ?? ((wait) => new Promise((resolve) => setTimeout(resolve, wait))))(ms);
  }
}

export function readResults(body: unknown): ExaResult[] {
  const record = asRecord(body);
  const out: ExaResult[] = [];
  for (const item of Array.isArray(record?.results) ? record.results : []) {
    const hit = asRecord(item);
    if (!hit) continue;
    const url = str(hit.url);
    if (!url) continue;
    const extras = asRecord(hit.extras);
    out.push({
      id: str(hit.id) || url,
      url,
      title: str(hit.title),
      publishedDate: str(hit.publishedDate),
      author: str(hit.author),
      text: str(hit.text),
      highlights: Array.isArray(hit.highlights) ? hit.highlights.filter((part): part is string => typeof part === "string") : [],
      summary: typeof hit.summary === "string" ? hit.summary : hit.summary ? JSON.stringify(hit.summary) : "",
      links: Array.isArray(extras?.links) ? extras.links.filter((link): link is string => typeof link === "string" && link.length > 0) : [],
      ...(Array.isArray(hit.entities)
        ? { entities: hit.entities.map((entity) => asRecord(entity)).filter((entity): entity is Record<string, unknown> => entity !== null) }
        : {}),
    });
  }
  return out;
}

function readStatuses(body: unknown): ExaStatus[] {
  const record = asRecord(body);
  const out: ExaStatus[] = [];
  for (const item of Array.isArray(record?.statuses) ? record.statuses : []) {
    const row = asRecord(item);
    if (!row) continue;
    const error = asRecord(row.error);
    const code = error?.httpStatusCode;
    out.push({
      id: str(row.id),
      status: row.status === "error" ? "error" : "success",
      tag: str(error?.tag),
      httpStatusCode: typeof code === "number" ? code : null,
    });
  }
  return out;
}

/** Exa returns a schema summary as a JSON string. Null when it is not an object. */
export function summaryObject(summary: string): Record<string, unknown> | null {
  if (!summary.trim()) return null;
  const direct = asRecord(parseJson(summary));
  if (direct) return direct;
  const match = summary.match(/\{[\s\S]*\}/);
  return match ? asRecord(parseJson(match[0])) : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
