import type { TinyFish } from "../tinyfish/client.js";
import type { SearchHit } from "../types.js";
import type { SourceClient } from "./types.js";

const PURPOSE =
  "Find student jobs, internships, graduate programmes, and fellowships worldwide. A named country is required. Do not assume Nigeria or EMEA.";

export class HttpSourceClient implements SourceClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: { tinyfish?: TinyFish; fetchImpl?: typeof fetch }) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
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

  fetchPage(url: string): Promise<string> {
    if (!this.options.tinyfish) throw new Error("TinyFish is off for background refresh");
    return this.options.tinyfish.fetchPage(url);
  }

  scrapeListings(url: string): Promise<string> {
    if (!this.options.tinyfish) throw new Error("TinyFish is off for background refresh");
    return this.options.tinyfish.scrapeListings(url);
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
