import type { SearchHit } from "../types.js";

/**
 * treg (https://treg.to) as a fallback for TinyFish Search and Fetch only, never for form filling.
 * Routed tools: POST /call/treg.web.search {q} and POST /call/treg.web.extract {url}.
 * Every call is capped with X-Treg-Route-Max-Cost and skips TinyFish, which already failed.
 */
export const TREG_BASE = "https://treg.to/call";
export const TREG_MAX_COST_USD = "0.02";
const TREG_TIMEOUT_MS = 30_000;

export interface TregPage {
  url: string;
  title: string;
  text: string;
}

export class TregClient {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly options: { token: string; fetchImpl?: typeof fetch; timeoutMs?: number; maxCostUsd?: string },
  ) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  enabled(): boolean {
    return this.options.token.trim().length > 0;
  }

  async search(query: string): Promise<SearchHit[]> {
    const body = await this.call("treg.web.search", { q: query });
    const results = (outputOf(body) as { results?: unknown })?.results;
    if (!Array.isArray(results)) return [];
    const hits: SearchHit[] = [];
    for (const item of results) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const url = typeof row.url === "string" ? row.url : "";
      if (!/^https?:\/\//i.test(url)) continue;
      hits.push({
        title: typeof row.title === "string" ? row.title : "",
        siteName: siteName(url),
        url,
        snippet: typeof row.snippet === "string" ? row.snippet : "",
      });
    }
    return hits;
  }

  async extract(url: string): Promise<TregPage | null> {
    const body = await this.call("treg.web.extract", { url });
    const output = outputOf(body) as { pages?: unknown; markdown?: unknown; title?: unknown } | null;
    const pages = Array.isArray(output?.pages) ? output.pages : output ? [output] : [];
    for (const page of pages) {
      if (!page || typeof page !== "object") continue;
      const row = page as Record<string, unknown>;
      const text = typeof row.markdown === "string" ? row.markdown : typeof row.text === "string" ? row.text : "";
      if (!text.trim()) continue;
      return { url, title: typeof row.title === "string" ? row.title : "", text };
    }
    return null;
  }

  private async call(endpoint: string, payload: Record<string, unknown>): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? TREG_TIMEOUT_MS);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(`${TREG_BASE}/${endpoint}`, {
        method: "POST",
        headers: {
          "X-Treg-Token": this.options.token,
          "Content-Type": "application/json",
          "X-Treg-Route-Max-Cost": this.options.maxCostUsd ?? TREG_MAX_COST_USD,
          "X-Treg-Route-Exclude": "tinyfish",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`treg ${endpoint} ${response.status}: ${redactSecret(text, this.options.token).slice(0, 200)}`);
      return JSON.parse(text) as unknown;
    } finally {
      clearTimeout(timer);
    }
  }
}

function outputOf(body: unknown): unknown {
  if (body && typeof body === "object" && "output" in body) return (body as { output: unknown }).output;
  return body;
}

function siteName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function redactSecret(text: string, secret: string): string {
  return secret ? text.split(secret).join("[redacted]") : text;
}
