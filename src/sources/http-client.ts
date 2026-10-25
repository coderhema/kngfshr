import type { TinyFish } from "../tinyfish/client.js";
import type { TregClient } from "../tinyfish/treg.js";
import type { SearchHit } from "../types.js";
import type { SourceClient } from "./types.js";

const PURPOSE =
  "Find student jobs, internships, graduate programmes, and fellowships worldwide. A named country is required. Do not assume Nigeria or EMEA.";

/**
 * An honest bot UA. Cloudflare-fronted boards (MyJobMag) answer 403 to a browser UA sent from
 * a non-browser TLS stack, but serve this one.
 */
export const PAGE_USER_AGENT = "kngfshr/0.1 (+https://kngfshr.onrender.com)";
const PAGE_TIMEOUT_MS = 20_000;
const MAX_PAGE_BYTES = 4_000_000;
/** treg extract is paid: at most this many board reads per rolling hour. */
export const TREG_PAGE_CAP_PER_HOUR = 6;

export class SourceFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceFetchError";
  }
}

export class HttpSourceClient implements SourceClient {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private tregReads: number[] = [];
  scrapeListings?: (url: string) => Promise<string>;

  constructor(
    private readonly options: { tinyfish?: TinyFish; treg?: TregClient | null; fetchImpl?: typeof fetch; now?: () => number },
  ) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
    const tinyfish = options.tinyfish;
    if (tinyfish) this.scrapeListings = (url: string) => tinyfish.scrapeListings(url);
  }

  async getJson(url: string): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        signal: AbortSignal.timeout(20_000),
        headers: {
          Accept: "application/json",
          "User-Agent": "kngfshr/0.1",
        },
      });
    } catch {
      throw new Error("Source request failed");
    }
    if (!response.ok) throw new Error(`Source HTTP ${response.status}`);
    return response.json() as Promise<unknown>;
  }

  /** Plain HTTP first (free). Then treg extract (capped), then TinyFish when background TinyFish is on. */
  async fetchPage(url: string): Promise<string> {
    const failures: string[] = [];
    try {
      return await this.directPage(url);
    } catch (error) {
      failures.push(`http: ${messageOf(error)}`);
    }
    const treg = this.options.treg;
    if (treg?.enabled() && this.tregAllowed()) {
      try {
        const page = await treg.extract(url);
        if (page?.text.trim()) return page.text;
        failures.push("treg: empty page");
      } catch (error) {
        failures.push(`treg: ${messageOf(error).slice(0, 80)}`);
      }
    }
    if (this.options.tinyfish) {
      try {
        return await this.options.tinyfish.fetchPage(url);
      } catch (error) {
        failures.push(`tinyfish: ${messageOf(error).slice(0, 80)}`);
      }
    }
    throw new SourceFetchError(failures.join("; "));
  }

  private async directPage(url: string): Promise<string> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
        headers: {
          Accept: "text/html,application/xhtml+xml,application/rss+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en",
          "User-Agent": PAGE_USER_AGENT,
        },
      });
    } catch (error) {
      throw new SourceFetchError(error instanceof Error && /timeout|abort/i.test(`${error.name} ${error.message}`) ? "timed out" : "network error");
    }
    if (!response.ok) throw new SourceFetchError(`HTTP ${response.status}${response.status === 403 ? " (blocked)" : ""}`);
    const text = await response.text();
    if (text.trim().length < 200) throw new SourceFetchError("empty page");
    if (/<title>\s*(?:just a moment|attention required)/i.test(text)) throw new SourceFetchError("bot challenge");
    return text.slice(0, MAX_PAGE_BYTES);
  }

  private tregAllowed(): boolean {
    const now = this.now();
    this.tregReads = this.tregReads.filter((at) => now - at < 3_600_000);
    if (this.tregReads.length >= TREG_PAGE_CAP_PER_HOUR) return false;
    this.tregReads.push(now);
    return true;
  }

  searchWeb(query: string, countryCode?: string): Promise<SearchHit[]> {
    if (!this.options.tinyfish) throw new Error("TinyFish is off for background refresh");
    return this.options.tinyfish.search({
      query: query.slice(0, 2000),
      purpose: PURPOSE,
      ...(countryCode ? { countryCode } : {}),
    });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
