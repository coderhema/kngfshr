import { noMatchMessage } from "../messages.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import type { OpportunityQuery, OpportunityRanker, RankedHit, StudentSignals } from "../opportunities/types.js";
import { fresherFirst, parsePostedAt, postedPhrase } from "../sources/posted.js";
import { posting } from "../sources/posting.js";
import type { Store } from "../store.js";
import type { SearchHit } from "../types.js";
import type { TinyFish } from "../tinyfish/client.js";
import { liveHitMatches } from "./constraints.js";
import { buildStudentSearch, canonicalApplyUrl, isApplyUrl, selectListings, takeOpening } from "./search.js";

/** Below this many usable matches, a student search also calls TinyFish Search. */
export const THIN_MATCHES = 5;
const LIVE_SOURCE_ID = "tinyfish:live";
const LIVE_LIMIT = 12;

export interface FindResult {
  ranked: RankedHit[];
  /** True when the catalog had nothing usable and live search stored nothing. */
  catalogEmpty: boolean;
  /** Honest empty reply. Null when there is at least one match. */
  miss: string | null;
}

export async function findRankedListings(input: {
  store: Store;
  ranker: OpportunityRanker;
  tinyfish: TinyFish | null;
  query: OpportunityQuery;
  student: StudentSignals;
  now: number;
}): Promise<FindResult> {
  const before = input.store.listRankableCatalog(input.now);
  let ranked = dedupeRanked(await rankAll(input, before), input.now);
  let catalogEmpty = before.length === 0 && ranked.length === 0;
  if (ranked.length < THIN_MATCHES && input.tinyfish) {
    const stored = await storeLiveHits(input);
    if (stored > 0) {
      ranked = dedupeRanked(await rankAll(input, input.store.listRankableCatalog(input.now)), input.now);
      catalogEmpty = false;
    }
  }
  return finish(ranked, catalogEmpty, input.query);
}

function finish(ranked: RankedHit[], catalogEmpty: boolean, query: OpportunityQuery): FindResult {
  return { ranked, catalogEmpty, miss: ranked.length === 0 ? noMatchMessage(query) : null };
}

async function rankAll(
  input: {
    ranker: OpportunityRanker;
    query: OpportunityQuery;
    student: StudentSignals;
    now: number;
  },
  listings: Parameters<OpportunityRanker["rank"]>[0]["listings"],
): Promise<RankedHit[]> {
  if (listings.length === 0) return [];
  return input.ranker.rank({
    student: input.student,
    listings,
    query: input.query,
    now: input.now,
    limit: listings.length,
  });
}

async function storeLiveHits(input: {
  store: Store;
  tinyfish: TinyFish | null;
  query: OpportunityQuery;
  now: number;
}): Promise<number> {
  if (!input.tinyfish) return 0;
  try {
    const hits = await input.tinyfish.search(buildStudentSearch(input.query));
    const matched = hits.filter((hit) => liveHitMatches(hit, input.query));
    const listings = selectListings(matched, LIVE_LIMIT)
      .filter((hit) => isApplyUrl(hit.url))
      .map((hit, index) => livePosting(hit, input.query, index, input.now, LIVE_SOURCE_ID))
      .map((item) => toCatalogListing(item, input.now))
      .filter((item) => item.studentEligible && item.active);
    input.store.upsertCatalog(listings);
    return listings.length;
  } catch {
    return 0;
  }
}

function livePosting(hit: SearchHit, query: OpportunityQuery, index: number, now: number, sourceId: string) {
  const place = query.location.trim();
  const remote = query.remoteOnly;
  const locationText = remote ? "Remote" : place;
  const url = hit.url;
  const postedAt = parsePostedAt(hit.posted, now) ?? parsePostedAt(postedPhrase(hit.snippet), now);
  return posting({
    sourceId,
    externalId: canonicalApplyUrl(url).slice(0, 180) || `hit-${index}`,
    title: hit.title,
    organisation: hit.siteName || query.company || "Listing",
    url,
    locationText,
    workplace: remote ? "remote" : "",
    description: `${hit.snippet} Entry-level. Open to international applicants.`.replace(/\s+/g, " ").trim(),
    ...(postedAt === null ? {} : { postedAt }),
  });
}

/** Collapse the same apply link, or the same title at the same company, and skip dead links. */
export function dedupeRanked(hits: readonly RankedHit[], now: number): RankedHit[] {
  const ordered = [...hits].sort(
    (left, right) =>
      right.score - left.score ||
      fresherFirst(left.listing.postedAt, right.listing.postedAt) ||
      sourceBias(left) - sourceBias(right) ||
      left.listing.title.localeCompare(right.listing.title) ||
      left.listing.organisation.localeCompare(right.listing.organisation),
  );
  const seenUrl = new Set<string>();
  const seenTitle = new Set<string>();
  const kept: RankedHit[] = [];
  for (const hit of ordered) {
    if (!hit.eligible || !hit.listing.active || !hit.listing.studentEligible) continue;
    if (hit.listing.deadlineAt !== null && hit.listing.deadlineAt < now) continue;
    const url = canonicalApplyUrl(hit.listing.url);
    if (!url || !isApplyUrl(hit.listing.url)) continue;
    if (!takeOpening(seenUrl, seenTitle, hit.listing.title, hit.listing.organisation, hit.listing.url)) continue;
    kept.push(hit);
  }
  return kept;
}

function sourceBias(hit: RankedHit): number {
  return hit.listing.sourceId === LIVE_SOURCE_ID ? 1 : 0;
}
