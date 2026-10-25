import { isDecisionAuthError } from "../decision/parse.js";
import type { IngestedPosting } from "../opportunities/types.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import type { Store } from "../store.js";
import type { Clock, Logger } from "../types.js";
import type { Source, SourceClient } from "./types.js";

const MAX_POSTINGS = 400;
const MAX_CLASSIFIED = 20;

export class CatalogRefresher {
  constructor(
    private readonly options: {
      store: Store;
      client: SourceClient;
      sources: readonly Source[];
      log: Logger;
      clock: Clock;
      classify?: (posting: IngestedPosting) => Promise<IngestedPosting | null>;
    },
  ) {}

  async refresh(): Promise<void> {
    for (const source of this.options.sources) {
      const now = this.options.clock.now();
      try {
        const result = await source.collect(this.options.client);
        const capped = result.postings.length > MAX_POSTINGS;
        const clipped = capped ? result.postings.slice(0, MAX_POSTINGS) : result.postings;
        const postings = await this.classifyScraped(source, clipped);
        const listings = postings.map((item) => toCatalogListing(item, now));
        this.options.store.upsertCatalog(listings);
        if (result.complete && !capped) {
          this.options.store.deactivateMissing(
            source.id,
            listings.map((listing) => listing.externalId),
            now,
          );
        }
        this.options.log.info(
          `Catalog ${source.id}: ${listings.length} postings${result.complete ? "" : " (partial)"}.`,
        );
      } catch (error) {
        this.options.log.warn(`Catalog ${source.id} failed (${failureText(error)}).`);
      }
    }
    this.options.store.retireSources(
      this.options.sources.map((source) => source.id),
      this.options.clock.now(),
    );
  }

  private async classifyScraped(source: Source, postings: IngestedPosting[]): Promise<IngestedPosting[]> {
    if (!source.scraped || !this.options.classify) return postings;
    const classified: IngestedPosting[] = [];
    for (const posting of postings.slice(0, MAX_CLASSIFIED)) {
      try {
        const next = await this.options.classify(posting);
        if (next) classified.push(next);
      } catch (error) {
        if (!isDecisionAuthError(error)) this.options.log.warn(`Catalog ${source.id} classify failed.`);
        classified.push(posting);
      }
    }
    return [...classified, ...postings.slice(MAX_CLASSIFIED)];
  }
}

/** Error name plus a short, scrubbed message: enough to tell a 403 from a timeout. */
export function failureText(error: unknown): string {
  if (!(error instanceof Error)) return "error";
  const message = error.message
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "<id>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  return message ? `${error.name}: ${message}` : error.name;
}
