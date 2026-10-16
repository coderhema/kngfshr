import { selectListings } from "../jobs/search.js";
import { parsePostedAt, postedPhrase } from "./posted.js";
import { posting } from "./posting.js";
import type { CollectResult, Source, SourceClient, SourceSpec } from "./types.js";

const DEFAULT_QUERY =
  "student internships graduate programmes fellowships entry level visa sponsorship";
const DISCOVERY_LIMIT = 24;

export function discoverySource(spec: SourceSpec): Source {
  const query = spec.query || DEFAULT_QUERY;
  const country = spec.country.trim();
  return {
    id: spec.id,
    scraped: true,
    async collect(client: SourceClient): Promise<CollectResult> {
      const hits = await client.searchWeb(query, country || undefined);
      const listings = selectListings(hits, DISCOVERY_LIMIT);
      const now = Date.now();
      return {
        complete: true,
        postings: listings.map((listing) => {
          const saysRemote = /\bremote\b|work from home/i.test(`${listing.title} ${listing.snippet}`);
          const place = saysRemote ? "Remote" : listing.snippet;
          return posting({
            sourceId: spec.id,
            externalId: listing.url.slice(0, 180),
            title: listing.title,
            organisation: listing.siteName || spec.organisation,
            url: listing.url,
            locationText: place,
            workplace: saysRemote ? "remote" : "",
            description: listing.snippet.replace(/\s+/g, " ").trim(),
            postedAt: parsePostedAt(listing.posted, now) ?? parsePostedAt(postedPhrase(listing.snippet), now),
            audienceHint: spec.audienceHint,
          });
        }),
      };
    },
  };
}
