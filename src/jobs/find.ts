import { assertNever } from "../assert-never.js";
import { noMatchMessage } from "../messages.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { countryName } from "../opportunities/places.js";
import type { CatalogListing, OpportunityQuery, OpportunityRanker, RankedHit, StudentSignals } from "../opportunities/types.js";
import { fresherFirst, parsePostedAt, postedPhrase } from "../sources/posted.js";
import { posting } from "../sources/posting.js";
import type { Store } from "../store.js";
import type { TinyFish } from "../tinyfish/client.js";
import { silentLogger, type Logger, type SearchHit } from "../types.js";
import type { AvatureReader } from "./avature.js";
import { fetchKnownBoard, fetchRoleAcrossBoards } from "./ats-live.js";
import { learnBoards, lookupBoard } from "./board-resolve.js";
import { liveSearchRequests } from "./careers.js";
import { liveHitReason, namedCompany } from "./constraints.js";
import { emptyDrops, finishSearch, noteDrops, noteVisit, withSearchTrace, type SourceVisit } from "./diagnostics.js";
import { employersInIndustry } from "./employers.js";
import { collectYcRoles, isStartupResult, wantsYcBlob } from "./yc.js";
import { withLiveContext } from "./live-context.js";
import { FRESH_WINDOW_MS, isRecentOpening } from "./freshness.js";
import { applyPayAsk } from "./pay.js";
import { splitByPosted } from "./posted-window.js";
import { publicSourcesForRuntime } from "./public.js";
import { preferFetchedApplyUrls } from "./read-posting.js";
import { canonicalApplyUrl, dedupeOpenings, hostnameOf, isApplyUrl, isJobPosting, selectListings, type JobSearchRequest } from "./search.js";

/** Below this many usable matches, a student search also reads the live sources, and a country pass widens. */
const THIN_MATCHES = 5;
const LIVE_SOURCE_ID = "tinyfish:live";
const LIVE_LIMIT = 12;
/** The whole fan-out shares this budget and returns whatever has arrived. */
export const LIVE_BUDGET_MS = 25_000;
/** TinyFish search stays under the 28-a-minute cap. Browser sessions are a different path and stay capped at five. */
export const SEARCH_CONCURRENCY = 4;

export interface FindResult {
  ranked: RankedHit[];
  /** True when the catalog had nothing usable and live search stored nothing. */
  catalogEmpty: boolean;
  /** Honest empty reply. Null when there is at least one match. */
  miss: string | null;
  /** A live source hit the budget. The list is the merge of what had arrived. */
  partial: boolean;
  /** The first pass used the student's country, and a wider pass added rows. */
  widened: boolean;
  /** Place filter this list used. A kept country pass names that country. */
  asked: OpportunityQuery;
}

export interface PublicJobSources {
  linkedin(query: OpportunityQuery): Promise<SearchHit[]>;
  boards(company: string): Promise<SearchHit[]>;
}

interface FindInput {
  store: Store;
  ranker: OpportunityRanker;
  tinyfish: TinyFish | null;
  query: OpportunityQuery;
  student: StudentSignals;
  now: number;
  sources?: PublicJobSources | null;
  log?: Logger;
  liveBudgetMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * The one job retrieval pipeline. See ARCHITECTURE.md.
 * The stored catalog is ranked first. When it is thin, every live source runs together under one budget,
 * the hits are merged, and the catalog is ranked again.
 * With no named place and no named company, the first pass uses the student's country, then widens when that list is thin.
 */
export async function findRankedListings(input: FindInput): Promise<FindResult> {
  const scoped = studentCountryQuery(input.query, input.student);
  const budget = input.liveBudgetMs ?? LIVE_BUDGET_MS;
  const started = Date.now();
  const first = await retrieve({ ...input, query: scoped ?? input.query, liveBudgetMs: budget });
  if (!scoped || first.ranked.length >= THIN_MATCHES) return { ...first, widened: false };
  const left = budget - (Date.now() - started);
  if (left <= 0) return { ...first, widened: false, partial: true };
  const wider = await retrieve({ ...input, liveBudgetMs: left });
  const partial = first.partial || wider.partial;
  if (wider.ranked.length === 0) return { ...wider, partial, widened: false };
  if (wider.ranked.length <= first.ranked.length) return { ...first, partial, widened: false };
  return { ...wider, partial, widened: true };
}

/**
 * Phone or profile country, only when the student named neither a place nor a company.
 * An explicit country, a city, or remote stays as they asked. An empty country stays worldwide.
 */
export function studentCountryQuery(query: OpportunityQuery, student: StudentSignals): OpportunityQuery | null {
  if (namedCompany(query.company)) return null;
  if (query.remoteOnly || query.location.trim() || query.country) return null;
  const code = student.basedCountry.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  const name = countryName(code);
  if (!name || name === code) return null;
  return { ...query, country: code, location: name };
}

async function retrieve(input: FindInput): Promise<Omit<FindResult, "widened">> {
  const sources = input.sources === undefined ? publicSourcesForRuntime() : input.sources;
  const before = input.store.listRankableCatalog(input.now);
  let ranked = await rankCatalog(input, before);
  let catalogEmpty = before.length === 0 && ranked.length === 0;
  let partial = false;
  const log = input.log ?? silentLogger;
  let checked = "";
  if (usable(ranked, input.query, input.now) < THIN_MATCHES && (input.tinyfish || sources)) {
    const reader = avatureReader(input.tinyfish);
    await withSearchTrace(async () => {
      await withLiveContext({ query: input.query, reader }, async () => {
        const live = await storeLiveHits({ ...input, sources });
        partial = live.partial;
        if (live.stored > 0) {
          ranked = await rankCatalog(input, input.store.listRankableCatalog(input.now));
          catalogEmpty = false;
        }
      });
      const report = finishSearch({
        at: input.now,
        company: input.query.company,
        industry: input.query.industry ?? "",
        location: input.query.location,
        type: input.query.type ?? "",
        kept: ranked.length,
      });
      checked = checkedLine(report.visits);
      log.info(`search-diagnostics ${JSON.stringify(report)}`);
    });
  }
  const miss = ranked.length === 0 ? [noMatchMessage(input.query), checked].filter(Boolean).join("\n") : null;
  return { ranked, catalogEmpty, partial, asked: input.query, miss };
}

/** Hits that can be shown. With a date window, only ones posted inside it, so "today" still checks live sources. */
function usable(ranked: readonly RankedHit[], query: OpportunityQuery, now: number): number {
  if (!query.posted) return ranked.length;
  return splitByPosted(ranked, query.posted, now, (hit) => hit.listing.postedAt).inWindow.length;
}

/** Hard filters, open only, dedupe, newest first. The ranker owns the hard filters and the remote rule. */
async function rankCatalog(input: FindInput, listings: readonly CatalogListing[]): Promise<RankedHit[]> {
  if (listings.length === 0) return [];
  const filtered = await input.ranker.rank({
    student: input.student,
    listings,
    query: input.query,
    now: input.now,
    limit: listings.length,
  });
  return preferStated(dedupeRanked(filtered, input.now, input.query.company), input.query);
}

/**
 * Workplace and pay, after dedupe. Onsite drops remote-only postings and hybrid ranks hybrid first.
 * Pay drops only postings that state less; unstated pay stays unless the student insisted.
 */
export function preferStated(hits: readonly RankedHit[], query: OpportunityQuery): RankedHit[] {
  let kept = [...hits];
  const workplace = query.workplace ?? null;
  switch (workplace) {
    case "onsite":
      kept = kept.filter((hit) => hit.listing.remote !== "remote");
      break;
    case "hybrid":
      kept = [...kept.filter((hit) => hit.listing.remote === "hybrid"), ...kept.filter((hit) => hit.listing.remote !== "hybrid")];
      break;
    case "remote":
    case null:
      break;
    default:
      return assertNever(workplace);
  }
  return applyPayAsk(kept, query.pay, (hit) =>
    [hit.listing.title, hit.listing.commitment, hit.listing.summary, hit.listing.snippet].join(" "),
  );
}

/** Read every source together, keep hits that pass the same filters, and store them as catalog rows. */
async function storeLiveHits(input: FindInput & { sources: PublicJobSources | null }): Promise<{ stored: number; partial: boolean }> {
  const log = input.log ?? silentLogger;
  const collected = await collectSources(input);
  const fetched = await preferFetchedApplyUrls(input.tinyfish, collected.hits);
  if (fetched.length === 0) return { stored: 0, partial: collected.partial };
  const drops = emptyDrops();
  const matched = fetched.filter((hit) => {
    const reason = liveHitReason(hit, input.query);
    if (!reason) return true;
    drops[reason] += 1;
    logDrop(log, reason, hit.title);
    return false;
  });
  const linked = matched.filter((hit) => isApplyUrl(hit.url) && isJobPosting({ url: hit.url, title: hit.title, snippet: hit.snippet }));
  drops.link += matched.length - linked.length;
  if (matched.length !== linked.length) logDrop(log, "link", `${matched.length - linked.length}`);
  const posted = selectListings(linked, LIVE_LIMIT, input.query.company)
    .filter((hit) => isApplyUrl(hit.url))
    .map((hit, index) => livePosting(hit, index, input.now));
  const fresh = posted.filter((item) =>
    isRecentOpening(
      {
        postedAt: item.ingested.postedAt,
        url: item.ingested.url,
        sourceId: item.ingested.sourceId,
        deadlineAt: null,
        ...(item.atsOpen ? { atsOpen: true } : {}),
        ...(item.atsUpdatedAt !== null ? { atsUpdatedAt: item.atsUpdatedAt } : {}),
      },
      input.now,
    ),
  );
  drops.recency += posted.length - fresh.length;
  if (posted.length !== fresh.length) logDrop(log, "recency", `${posted.length - fresh.length}`);
  const listings = fresh
    .map((item) => toCatalogListing(item.ingested, input.now))
    .filter((item) => item.studentEligible && item.active);
  noteDrops(drops);
  input.store.upsertCatalog(listings);
  return { stored: listings.length, partial: collected.partial };
}

/**
 * Company careers, ATS boards, LinkedIn public posts, and aggregator searches.
 * They start together. TinyFish searches stay at SEARCH_CONCURRENCY. A source that misses the deadline counts as empty
 * and the rest of the queue is still merged. This path does not open a browser session.
 */
async function collectSources(input: FindInput & { sources: PublicJobSources | null }): Promise<{ hits: SearchHit[]; partial: boolean }> {
  const budget = input.liveBudgetMs ?? LIVE_BUDGET_MS;
  const deadline = Date.now() + budget;
  const log = input.log ?? silentLogger;
  const sources = input.sources;
  let partial = false;
  const markLate = () => {
    partial = true;
  };
  const names = boardCompanies(input.query);
  const ycQuery = input.query.startupOnly === true || wantsYcBlob(`${input.query.company} ${input.query.role} ${input.query.industry ?? ""}`);
  const fanFetch = input.fetchImpl ?? (process.env.VITEST ? null : globalThis.fetch);
  const fanWork =
    fanFetch && !ycQuery && !namedCompany(input.query.company) && input.query.role.trim()
      ? fetchRoleAcrossBoards({ role: input.query.role, fetchImpl: fanFetch }).catch(() => [] as SearchHit[])
      : Promise.resolve([] as SearchHit[]);
  const boardWork =
    !sources || names.length === 0
      ? Promise.resolve([] as SearchHit[])
      : Promise.all(
          names.map((name) =>
            bounded(`ats:${name}`, sources.boards(name), deadline, log).then((outcome) => {
              if (outcome.late) markLate();
              return outcome.hits;
            }),
          ),
        ).then((lists) => lists.flat());
  const ycWork =
    input.tinyfish || input.fetchImpl
      ? collectYcRoles({
          company: input.query.company,
          titles: [input.query.role, input.query.industry ?? ""].filter(Boolean),
          startupOnly: ycQuery,
          now: input.now,
          ...(input.tinyfish ? { fetchPage: (url: string) => input.tinyfish?.fetchPage(url) ?? Promise.resolve("") } : {}),
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }).catch(() => [] as SearchHit[])
      : Promise.resolve([] as SearchHit[]);
  const [searched, boards, linkedin, yc, fanout] = await Promise.all([
    runSearches(input.tinyfish, liveSearchRequests(input.query), deadline, log, markLate),
    boardWork,
    bounded("linkedin", sources ? sources.linkedin(input.query) : [], deadline, log).then((outcome) => {
      if (outcome.late) markLate();
      return outcome.hits;
    }),
    ycWork,
    fanWork,
  ]);
  const discovered = await discoveredBoards(input, searched);
  const hits = [...searched, ...boards, ...linkedin, ...yc, ...fanout, ...discovered];
  return { hits: ycQuery ? hits.filter((hit) => isStartupResult(hit)) : hits, partial };
}

/** When search finds an ATS URL the catalog did not already query, read that board. */
async function discoveredBoards(input: FindInput, hits: readonly SearchHit[]): Promise<SearchHit[]> {
  if (!namedCompany(input.query.company)) return [];
  const fetchImpl = input.fetchImpl ?? (process.env.VITEST ? null : globalThis.fetch);
  if (!fetchImpl) return [];
  const before = lookupBoard(input.query.company);
  const learned = learnBoards(input.query.company, hits);
  if (!learned) return [];
  const upgraded = before?.kind === "custom" && learned.kind !== "custom";
  const filled = Boolean(learned.endpoint) && learned.endpoint !== (before?.endpoint ?? "");
  if (!upgraded && !filled) return [];
  return fetchKnownBoard(learned, fetchImpl, input.query, avatureReader(input.tinyfish)).catch(() => []);
}

function logDrop(log: Logger, reason: string, title: string): void {
  log.info(`search-drop reason=${reason} title=${title.replace(/\s+/g, " ").trim().slice(0, 80)}`);
}

function boardCompanies(query: OpportunityQuery): string[] {
  if (namedCompany(query.company)) return [query.company];
  return [...employersInIndustry(query.industry ?? "")].slice(0, 6);
}

function avatureReader(tinyfish: TinyFish | null): AvatureReader | null {
  if (!tinyfish) return null;
  const reader: AvatureReader = {
    fetchPage: (url) => tinyfish.fetchPage(url),
    scrapeListings: (url) => tinyfish.scrapeListings(url),
  };
  if (tinyfish.scrapeMetaJobs) reader.scrapeMetaJobs = (url) => tinyfish.scrapeMetaJobs?.(url) ?? Promise.resolve("");
  return reader;
}

function checkedLine(visits: readonly SourceVisit[]): string {
  const urls: string[] = [];
  for (const visit of visits) {
    if (!visit.url || visit.hits <= 0 || urls.includes(visit.url)) continue;
    if (!/avature\.net|greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com/i.test(visit.url)) continue;
    urls.push(visit.url);
    if (urls.length === 2) break;
  }
  if (urls.length === 0) return "";
  return `I checked ${urls.join(" ")}.`;
}

async function runSearches(
  tinyfish: TinyFish | null,
  requests: readonly JobSearchRequest[],
  deadline: number,
  log: Logger,
  markLate: () => void,
): Promise<SearchHit[]> {
  if (!tinyfish || requests.length === 0) return [];
  const limit = createLimiter(SEARCH_CONCURRENCY);
  const settled = await Promise.allSettled(
    requests.map((request, index) =>
      limit(() => {
        if (deadline - Date.now() <= 0) {
          markLate();
          return Promise.resolve([] as SearchHit[]);
        }
        return bounded(`search:${index}`, tinyfish.search(request), deadline, log).then((outcome) => {
          if (outcome.late) markLate();
          const host = request.includeDomains?.[0] ?? "";
          noteVisit({
            source: `search:${index}`,
            url: host ? `https://${host}/` : "",
            status: outcome.late ? null : 200,
            outcome: outcome.late ? "timeout" : outcome.hits.length > 0 ? "ok" : "empty",
            hits: outcome.hits.length,
          });
          return outcome.hits;
        });
      }),
    ),
  );
  return settled.flatMap((item) => (item.status === "fulfilled" ? item.value : []));
}

function createLimiter(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return function run<T>(work: () => Promise<T>): Promise<T> {
    const start = (): Promise<T> => {
      active += 1;
      return work().finally(() => {
        active -= 1;
        waiting.shift()?.();
      });
    };
    if (active < limit) return start();
    return new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        start().then(resolve, reject);
      });
    });
  };
}

/** The source's hits, or none once the deadline passes or the source fails. Both are logged. */
async function bounded(
  name: string,
  work: Promise<SearchHit[]> | SearchHit[],
  deadline: number,
  log: Logger,
): Promise<{ hits: SearchHit[]; late: boolean }> {
  const started = Date.now();
  const budgetMs = Math.max(0, deadline - Date.now());
  if (budgetMs <= 0) {
    log.warn(`Live source ${name} timed out after 0ms`);
    return { hits: [], late: true };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), budgetMs);
    timer.unref?.();
  });
  try {
    const result = await Promise.race([Promise.resolve(work), late]);
    if (result === "late") {
      log.warn(`Live source ${name} timed out after ${budgetMs}ms`);
      return { hits: [], late: true };
    }
    log.info(`Live source ${name} hits=${result.length} ms=${Date.now() - started}`);
    return { hits: result, late: false };
  } catch (error) {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : "failed";
    log.warn(`Live source ${name} failed: ${detail.slice(0, 200)}`);
    return { hits: [], late: false };
  } finally {
    clearTimeout(timer);
  }
}

function livePosting(hit: SearchHit, index: number, now: number): {
  ingested: ReturnType<typeof posting>;
  atsOpen: boolean;
  atsUpdatedAt: number | null;
} {
  const url = hit.url;
  const saysRemote = /\bremote\b|work from home/i.test(`${hit.title}\n${hit.snippet}`);
  const postedAt = parsePostedAt(hit.posted, now) ?? parsePostedAt(postedPhrase(hit.snippet), now);
  const atsUpdatedAt = parsePostedAt(hit.atsUpdated, now);
  // Only the posted date the source gave. An ATS "updated" date is not a posted date, so it never stands in for one.
  const keptPosted = postedAt;
  return {
    atsOpen: hit.atsOpen === true,
    atsUpdatedAt,
    ingested: posting({
      sourceId: hit.atsOpen === true ? "ats:live" : LIVE_SOURCE_ID,
      externalId: canonicalApplyUrl(url).slice(0, 180) || `hit-${index}`,
      title: hit.title,
      organisation: hit.siteName || hostnameOf(url) || "Listing",
      url,
      locationText: hit.snippet,
      workplace: saysRemote ? "remote" : "",
      description: hit.snippet.replace(/\s+/g, " ").trim(),
      ...(hit.pay ? { pay: hit.pay } : {}),
      ...(keptPosted === null ? {} : { postedAt: keptPosted }),
    }),
  };
}

/**
 * Open only, one copy per opening with the company's own link kept, newest first.
 * A deadline that has passed, an index page, or a closed row never reaches the list.
 */
export function dedupeRanked(hits: readonly RankedHit[], now: number, company = ""): RankedHit[] {
  const open = hits.filter(
    (hit) =>
      hit.eligible &&
      hit.listing.active &&
      hit.listing.studentEligible &&
      (hit.listing.deadlineAt === null || hit.listing.deadlineAt >= now) &&
      Boolean(canonicalApplyUrl(hit.listing.url)) &&
      isApplyUrl(hit.listing.url),
  );
  const kept = dedupeOpenings(
    open,
    (hit) => ({
      title: hit.listing.title,
      company: hit.listing.organisation,
      url: hit.listing.url,
      location: [hit.listing.city, hit.listing.country].filter(Boolean).join(", "),
    }),
    company,
    (left, right) =>
      fresherFirst(left.listing.postedAt, right.listing.postedAt) ||
      right.score - left.score ||
      left.listing.title.localeCompare(right.listing.title) ||
      left.listing.organisation.localeCompare(right.listing.organisation),
  );
  return kept.sort(
    (left, right) =>
      fresherFirst(left.listing.postedAt, right.listing.postedAt) ||
      right.score - left.score ||
      left.listing.title.localeCompare(right.listing.title),
  );
}
