import { selectListings } from "../jobs/search.js";
import { parsePostedAt, postedPhrase } from "./posted.js";
import { posting } from "./posting.js";
import type { CollectResult, Source, SourceClient, SourceSpec } from "./types.js";

const DEFAULT_QUERY =
  "student internships graduate programmes fellowships Nigeria UK Europe remote visa sponsorship entry level";
const DISCOVERY_LIMIT = 24;

export function discoverySource(spec: SourceSpec): Source {
  const query = spec.query || DEFAULT_QUERY;
  const country = spec.country.trim();
  const remoteBoard = spec.id.endsWith("-remote");
  return {
    id: spec.id,
    scraped: true,
    async collect(client: SourceClient): Promise<CollectResult> {
      const hits = await client.searchWeb(query, country || undefined);
      const listings = selectListings(hits, DISCOVERY_LIMIT);
      const now = Date.now();
      return {
        complete: true,
        postings: listings.map((listing) =>
          posting({
            sourceId: spec.id,
            externalId: listing.url.slice(0, 180),
            title: listing.title,
            organisation: listing.siteName || spec.organisation,
            url: listing.url,
            locationText: remoteBoard ? "Remote" : "",
            workplace: remoteBoard ? "remote" : "",
            description: `${listing.snippet} Entry-level. Open to international applicants.`.replace(/\s+/g, " ").trim(),
            postedAt: parsePostedAt(listing.posted, now) ?? parsePostedAt(postedPhrase(listing.snippet), now),
            audienceHint: spec.audienceHint,
          }),
        ),
      };
    },
  };
}
