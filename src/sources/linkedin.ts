import { LINKEDIN_GUEST_HEADERS, linkedInSearchUrl, parseLinkedInGuestHtml } from "../jobs/linkedin.js";
import type { IngestedPosting } from "../opportunities/types.js";
import { posting } from "./posting.js";
import type { CollectResult, Source, SourceSpec } from "./types.js";

/** Guest HTML for one worldwide query. A block or an empty page is incomplete, so it cannot wipe the catalog. */
export function linkedInCatalogSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(): Promise<CollectResult> {
      if (process.env.VITEST) return { complete: false, postings: [] };
      const keywords = spec.query.trim() || "internship";
      const now = Date.now();
      const url = linkedInSearchUrl({ keywords, location: "", now });
      try {
        const response = await fetch(url, {
          method: "GET",
          headers: LINKEDIN_GUEST_HEADERS,
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) return { complete: false, postings: [] };
        const html = await response.text();
        const postings = postingsFromLinkedInHtml(spec, html, now);
        if (postings.length === 0) return { complete: false, postings: [] };
        return { complete: false, postings };
      } catch {
        return { complete: false, postings: [] };
      }
    },
  };
}

export function postingsFromLinkedInHtml(spec: SourceSpec, html: string, now: number): IngestedPosting[] {
  return parseLinkedInGuestHtml(html, now).map((card) =>
    posting({
      sourceId: spec.id,
      externalId: card.url,
      title: card.title,
      organisation: card.company,
      url: card.url,
      locationText: card.location,
      workplace: card.remote ? "remote" : "",
      postedAt: card.postedAt,
      audienceHint: spec.audienceHint,
    }),
  );
}
