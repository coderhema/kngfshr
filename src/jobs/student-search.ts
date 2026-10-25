import { recordEvent, scrub } from "../report/events.js";
import { quarantineData } from "../chat/guard.js";
import type { AppConfig } from "../config.js";
import { jidUser } from "../jid.js";
import { CATALOG_EMPTY, CATALOG_MISS, COUNTRY_WIDENED, LINKEDIN_UNRESOLVED, PROFILE_TIP_NOTE, RANKING_HINT, SEARCH_FAILED, STILL_CHECKING_SOURCES, filterEcho, formatListingMessages, listingFacts, missOptions, type MissOption } from "../messages.js";
import { countryName, countryQueryCode } from "../opportunities/places.js";
import { signalsFromProfile } from "../opportunities/student.js";
import type { OpportunityQuery, OpportunityRanker, RankedHit } from "../opportunities/types.js";
import { profileSecrets, scrubSecrets } from "../privacy.js";
import type { RateLimiter } from "../rate-limit.js";
import type { Store } from "../store.js";
import type { TinyFish } from "../tinyfish/client.js";
import { silentLogger, type Logger, type Profile, type SavedSearch } from "../types.js";
import { mergeSearchQuery, specificRolePhrase } from "./constraints.js";
import { findRankedListings } from "./find.js";
import { linkedOpenings } from "./open-link.js";
import { newestFirst, splitByPosted } from "./posted-window.js";
import { nearFirst, type PlacePreference } from "./near.js";
import { upgradeListedApplyUrls } from "./read-posting.js";
import { commandFromDraft, queryIsBlank, rememberQuery, SESSION_GAP_MS, type SearchDraft } from "./search-draft.js";

export type SettledSearch =
  /** Honest empty reply. A wider search it offered is saved on the draft for a bare yes. */
  | { kind: "miss"; text: string; options?: MissOption[] }
  | { kind: "found"; search: SavedSearch; ranked: RankedHit[]; pages: string[] };

export type StudentSearch =
  /** No slot is set. The draft is kept so the next turn can fill one. */
  | { kind: "blank"; query: OpportunityQuery }
  | { kind: "too_long" }
  /** Over the per-student search limit. The bot still answers, so a follow-up is never met with silence. */
  | { kind: "limited" }
  | SettledSearch
  /** Past the budget. The search keeps going, and `late` settles with its real outcome. */
  | { kind: "slow"; late: Promise<SettledSearch> };

/** The longest a student waits before hearing back. The live sources alone are capped well under it. */
export const SEARCH_BUDGET_MS = 45_000;

/**
 * Slots to one list. The bot's commands and the chat model's search tool both end here,
 * so a search remembers the same slots, runs the same pipeline, and formats the same list.
 */
export async function runStudentSearch(input: {
  store: Store;
  ranker: OpportunityRanker;
  tinyfish: TinyFish | null;
  limiter: RateLimiter;
  config: AppConfig;
  userJid: string;
  draft: SearchDraft;
  now: number;
  log?: Logger;
  budgetMs?: number;
  /** Cap for the live fan-out inside this search. Defaults to the pipeline budget. */
  liveBudgetMs?: number;
  /** HEAD and short GET for each result link. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Click Apply on one offsite LinkedIn posting when the employer URL is not in the HTML. */
  openOffsite?: (url: string) => Promise<string | null>;
}): Promise<StudentSearch> {
  const { store, userJid, now } = input;
  const log = input.log ?? silentLogger;
  const query = mergeSearchQuery(commandFromDraft(input.draft), store.getChatFilters(userJid, now, SESSION_GAP_MS));
  const remembered = rememberQuery(input.draft, query);
  if (queryIsBlank(query)) {
    store.saveSearchDraft(userJid, remembered, now);
    return { kind: "blank", query };
  }
  if (query.role.length > 120 || query.location.length > 80) return { kind: "too_long" };
  store.saveSearchDraft(userJid, remembered, now);
  const limited = input.limiter.check(`search:${userJid}`, input.config.searchesPerWindow, input.config.searchWindowMs, now);
  if (limited !== "allow") return { kind: "limited" };

  const started = Date.now();
  const work = finish(input, query, remembered).catch((error: unknown): SettledSearch => {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : "failed";
    log.error(`Student search failed: ${detail.slice(0, 200)}`);
    return { kind: "miss", text: SEARCH_FAILED };
  });
  const budget = input.budgetMs ?? SEARCH_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), budget);
    timer.unref?.();
  });
  const first = await Promise.race([work, late]);
  clearTimeout(timer);
  if (first === "late") {
    log.warn(`Student search passed ${budget}ms; the list will follow`);
    return { kind: "slow", late: work };
  }
  log.info(`Student search ${first.kind} ms=${Date.now() - started}`);
  return first;
}

async function finish(
  input: Parameters<typeof runStudentSearch>[0],
  query: OpportunityQuery,
  remembered: SearchDraft,
): Promise<SettledSearch> {
  const { store, userJid, now } = input;
  const log = input.log ?? silentLogger;
  const startedAt = Date.now();
  const noteSearch = (outcome: string, reason: string, results: number) =>
    recordEvent({
      type: "search",
      student: userJid,
      source: reason,
      outcome,
      ms: Date.now() - startedAt,
      detail: { role: scrub(query.role, 60), location: scrub(query.location, 60), results },
    });
  const profile = store.getProfile(userJid);
  const find = (asked: OpportunityQuery) =>
    findRankedListings({
      store,
      ranker: input.ranker,
      tinyfish: input.tinyfish,
      query: asked,
      student: signalsFromProfile(profile),
      now,
      log,
      ...(input.liveBudgetMs === undefined ? {} : { liveBudgetMs: input.liveBudgetMs }),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
  let found = await find(query);
  let broadened: OpportunityQuery | null = null;
  const wider = found.ranked.length === 0 ? broaden(query) : null;
  if (wider) {
    const retry = await find(wider);
    if (retry.ranked.length > 0) {
      log.info("Student search broadened past an empty exact match");
      found = retry;
      broadened = wider;
    }
  }
  let closest: ClosestTry | null = null;
  if (found.ranked.length === 0) {
    for (const option of closestQueries(query)) {
      const retry = await find(option.query);
      const near = closestHits(retry.ranked, query.role);
      if (near.length === 0) continue;
      log.info("Student search showed the closest real matches past an empty exact match");
      found = { ...retry, ranked: near };
      closest = option;
      break;
    }
  }
  if (found.ranked.length === 0) {
    const options = found.miss ? missOptions(query) : [];
    store.saveSearchDraft(userJid, { ...remembered, offer: options[0]?.id ?? null, offers: options.map((option) => option.id) }, now);
    const text = found.miss ?? (found.catalogEmpty ? CATALOG_EMPTY : CATALOG_MISS);
    noteSearch("zero", found.catalogEmpty ? "catalog_empty" : "no_match", 0);
    return options.length > 0 ? { kind: "miss", text, options } : { kind: "miss", text };
  }
  const upgraded = await upgradeListedApplyUrls(input.tinyfish, found.ranked, {
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    ...(input.openOffsite ? { openOffsite: input.openOffsite } : {}),
  });
  if (upgraded.unresolvedLinkedIn) log.info("Employer apply URL unresolved; listing the LinkedIn posting.");
  const fetchPage = input.tinyfish
    ? (url: string) => input.tinyfish?.fetchPage(url) ?? Promise.resolve("")
    : undefined;
  const linked = await linkedOpenings({
    hits: upgraded.hits,
    store,
    now,
    fetchImpl: input.fetchImpl,
    ...(fetchPage ? { fetchPage } : {}),
  });
  if (linked.length === 0) {
    noteSearch("zero", "no_apply_link", 0);
    store.saveSearchDraft(userJid, { ...remembered, offer: null }, now);
    return { kind: "miss", text: CATALOG_MISS };
  }
  const dated = postedWindowPick(linked, query, now);
  if (!dated) {
    noteSearch("zero", "too_old", 0);
    store.saveSearchDraft(userJid, { ...remembered, offer: null }, now);
    return { kind: "miss", text: nothingDatedText(query) };
  }
  // No place named in this search: their saved city (or remote) first, then their country, newest first within each.
  const ranked = query.location.trim() || query.remoteOnly ? dated.hits : nearFirst(dated.hits, placePreference(profile), (hit) => hit.listing);
  const secrets = profileSecrets(profile);
  const search = store.saveSearch({
    userJid,
    role: query.role,
    location: query.location,
    query: [query.role, query.company, query.location, query.type ?? "", query.country ?? "", query.level ?? ""].filter(Boolean).join(" "),
    createdAt: now,
    listings: ranked.map((hit) => ({
      ...listingFacts(hit.listing),
      title: quarantineData(hit.listing.title, 180),
      siteName: quarantineData(hit.listing.organisation, 120),
      url: hit.listing.url,
      summary: quarantineData(hit.listing.summary, 120),
      snippet: quarantineData(scrubSecrets([hit.listing.snippet, hit.reasons.join(" · ")].filter(Boolean).join(" — "), secrets)),
    })),
  });
  noteSearch("results", closest ? "closest" : broadened ? "broadened" : "exact", search.listings.length);
  const pages = formatListingMessages(search.listings);
  const echo = closest
    ? `${filterEcho(closest.query)}\n${closest.note}`
    : broadened
    ? `${filterEcho(broadened)}\nNothing open matched ${filterEcho(query).replace(/^Looking for: /, "")} exactly, so I widened it.`
    : filterEcho(found.asked);
  const notes = [dated.note, found.widened ? COUNTRY_WIDENED : "", found.partial ? STILL_CHECKING_SOURCES : ""].filter(Boolean).join("\n");
  const lead = notes ? `${echo}\n${notes}` : echo;
  const unresolved = upgraded.unresolvedLinkedIn ? `\n${LINKEDIN_UNRESOLVED}` : "";
  return { kind: "found", search, ranked, pages: pages.map((page, index) => (index === 0 ? `${lead}${unresolved}\n\n${page}` : page)) };
}

/**
 * Newest first. With a date window ("today", "last 3 days"), only roles whose source gave a posted
 * date inside it. When none qualify, the most recent dated roles follow a plain note, labeled by date.
 * Roles without a posted date never count as "today"; they are left out and counted in the note.
 * Null when a window was asked for and no matching role has any posted date.
 */
export function postedWindowPick(
  hits: readonly RankedHit[],
  query: OpportunityQuery,
  now: number,
): { hits: RankedHit[]; note: string } | null {
  const postedOf = (hit: RankedHit) => hit.listing.postedAt;
  const window = query.posted ?? null;
  if (!window) return { hits: newestFirst(hits, postedOf), note: "" };
  const split = splitByPosted(hits, window, now, postedOf);
  const unknown = split.undated.length > 0
    ? `${split.undated.length} more ${split.undated.length === 1 ? "match has" : "matches have"} no posted date, so I left ${split.undated.length === 1 ? "it" : "them"} out.`
    : "";
  if (split.inWindow.length > 0) {
    return { hits: split.inWindow, note: [`Posted ${window.label}, newest first.`, unknown].filter(Boolean).join(" ") };
  }
  if (split.older.length === 0) return null;
  return {
    hits: split.older.slice(0, 10),
    note: [`Nothing matching was posted ${window.label}. These are the most recent ones, with their posted dates.`, unknown].filter(Boolean).join(" "),
  };
}

function placePreference(profile: Profile | null): PlacePreference | null {
  if (!profile) return null;
  return { city: profile.city ?? "", country: profile.basedCountry ?? "", wantsRemote: profile.wantsRemote ?? null };
}

function nothingDatedText(query: OpportunityQuery): string {
  const label = query.posted?.label ?? "recently";
  return `Nothing matching was posted ${label}, and none of the matches show a posted date, so I can't tell how new they are. Say the same search without the date and I'll list them.`;
}

/**
 * One wider try before saying none: a city becomes its country, and level, pay, workplace, and a finer
 * stage such as part-time fall back to the plain type. Internship versus job, role, company, and remote stay,
 * because the student named them. Null when nothing would change.
 */
export function broaden(query: OpportunityQuery): OpportunityQuery | null {
  if (query.programme || (!query.role.trim() && !query.company.trim())) return null;
  const country = query.country ?? null;
  const cityOnly = Boolean(query.location.trim()) && !query.remoteOnly && Boolean(country) && !countryQueryCode(query.location);
  const finerStage = Boolean(query.stage) && query.stage !== "internship" && query.stage !== "job";
  const changed = cityOnly || finerStage || Boolean(query.level || query.workplace || (query.pay && !query.pay.strict));
  if (!changed) return null;
  return {
    ...query,
    stage: finerStage ? null : (query.stage ?? null),
    level: null,
    pay: query.pay?.strict ? query.pay : null,
    workplace: null,
    location: cityOnly && country ? countryName(country) : query.location,
  };
}

/**
 * The level-and-field tip, once per student ever. Deleting their data resets it.
 * The note is stored on the phone user id, so a device JID and the plain phone JID share it.
 * A check-then-insert let two overlapping searches both show the tip; only a new note row shows it.
 */
export function takeProfileTip(store: Store, userJid: string, now: number): boolean {
  if (store.getProfile(userJid)?.field?.trim()) return false;
  if (store.hasUserNote(userJid, PROFILE_TIP_NOTE)) return false;
  if (sawProfileTip(store, userJid)) return false;
  const user = jidUser(userJid);
  const phone = user ? `${user}@s.whatsapp.net` : "";
  if (phone && phone !== userJid && sawProfileTip(store, phone)) return false;
  return store.addUserNote(userJid, PROFILE_TIP_NOTE, now);
}

function sawProfileTip(store: Store, userJid: string): boolean {
  return store.recentChat(userJid, 40).some((turn) => turn.role === "assistant" && turn.content.includes(RANKING_HINT));
}

export interface ClosestTry {
  query: OpportunityQuery;
  /** Said above the list, so the student knows these are not what they asked for. */
  note: string;
}

/**
 * After the exact search and broaden() both come back empty: the nearest real roles, clearly labelled.
 * An internship becomes entry-level and junior roles of the same kind. A city miss keeps its "Want remote?" offer.
 * Role and company stay, because a list of unrelated jobs helps nobody.
 */
export function closestQueries(query: OpportunityQuery): ClosestTry[] {
  const role = query.role.trim();
  if (query.programme || query.company.trim() || !specificRolePhrase(role)) return [];
  const place = query.location.trim();
  const where = query.remoteOnly ? " remote" : place && !/^remote$/i.test(place) ? ` in ${place}` : "";
  const out: ClosestTry[] = [];
  if (query.type === "internship" || query.stage === "internship") {
    out.push({
      query: { ...query, type: null, stage: null, level: null, pay: null, posted: null },
      note: `No open ${role} internships${where} right now. Closest real matches: entry-level and junior ${role} roles (not internships), so check the level and requirements before you apply.`,
    });
  }
  return out;
}

const SENIOR_TITLE = /\b(senior|sr\.?|staff|principal|lead|head|director|manager|vp|chief|architect|expert)\b/i;
const JUNIOR_TITLE = /\b(junior|jr\.?|entry[- ]level|graduate|new grad|associate|intern(?:ship)?|trainee|apprentice|early career)\b/i;

/** Senior titles are not a near match for a student; junior and entry-level titles go first. */
export function closestHits(hits: readonly RankedHit[], role: string): RankedHit[] {
  const asked = role.toLowerCase();
  const kept = hits.filter((hit) => {
    const match = hit.listing.title.match(SENIOR_TITLE);
    return !match || asked.includes(match[1]?.toLowerCase() ?? "");
  });
  const junior = kept.filter((hit) => JUNIOR_TITLE.test(hit.listing.title));
  const rest = kept.filter((hit) => !JUNIOR_TITLE.test(hit.listing.title));
  return [...junior, ...rest];
}
