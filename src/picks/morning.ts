/**
 * Morning picks: once a day, around 8:30 in the student's own time zone, up to five fresh startups
 * or roles that fit their saved preferences. Modelled on backdoorai.app.
 *
 * Spend stays small on purpose:
 * - Students with the same first target role, level, and country share one cached query group.
 * - Each group costs two Exa searches a day (funding/launch/hiring news, and careers pages).
 * - A daily query cap (MORNING_PICKS_MAX_QUERIES) stops new groups once it's used up.
 * - MORNING_PICKS=off turns the whole thing off.
 *
 * Who gets one: a direct chat that messaged the bot in the last 7 days, has saved target roles
 * (or said "morning picks on" and has a field), and hasn't said "morning picks off".
 * Nothing here sends. The bot delivers what plan() returns, with a gap between chats.
 */

import type { ExaResult, ExaSearchInput } from "../exa/client.js";
import type { Profile } from "../types.js";
import type { Logger } from "../types.js";

export const MORNING_HOUR = 8;
export const MORNING_MINUTE = 30;
/** Picks still go out until this hour if the process was down at 8:30. */
export const MORNING_LAST_HOUR = 12;
export const ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const FRESH_DAYS = 3;
export const MAX_PICKS = 5;
export const SEEN_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;
export const CACHE_MS = 20 * 60 * 60 * 1000;
export const DEFAULT_ZONE = "Africa/Lagos";
const QUERIES_PER_GROUP = 2;

/** Applicant tracking hosts that serve real careers pages with posting dates. */
export const CAREERS_DOMAINS = [
  "boards.greenhouse.io",
  "job-boards.greenhouse.io",
  "jobs.lever.co",
  "jobs.ashbyhq.com",
  "apply.workable.com",
  "wellfound.com",
  "careers.smartrecruiters.com",
  "linkedin.com",
];

export interface PicksSearch {
  search(input: ExaSearchInput): Promise<ExaResult[]>;
}

export interface MorningStore {
  morningState(userJid: string): { enabled: boolean | null; lastSentDay: string; sends: number };
  morningSeenKeys(userJid: string, since: number): Set<string>;
  shownListingUrls(userJid: string, since: number): string[];
  readMorningCache(key: string, since: number): string | null;
  writeMorningCache(key: string, payload: string, now: number): void;
  morningQueries(day: string): number;
  addMorningQueries(day: string, count: number): void;
  listProfiles(limit?: number): Profile[];
  seenChats(): Array<{ jid: string; kind: "dm" | "group"; lastSeen: number; updatesOff: boolean }>;
}

export interface Pick {
  key: string;
  kind: "role" | "startup";
  title: string;
  company: string;
  url: string;
  timing: string;
  pay: string;
  why: string;
  score: number;
}

export interface PlannedPick {
  userJid: string;
  name: string;
  timeZone: string;
  day: string;
  first: boolean;
  picks: Pick[];
  text: string;
}

export interface PlanResult {
  planned: PlannedPick[];
  skipped: Array<{ userJid: string; reason: string }>;
  queriesUsed: number;
  queryCap: number;
}

export interface MorningOptions {
  store: MorningStore;
  exa: PicksSearch | null;
  enabled: boolean;
  maxQueriesPerDay: number;
  zoneFor: (userJid: string) => string;
  log: Logger;
}

export interface Group {
  key: string;
  role: string;
  level: string;
  country: string;
}

interface Candidate {
  kind: "role" | "startup";
  title: string;
  url: string;
  publishedDate: string;
  text: string;
}

export class MorningPicks {
  constructor(private readonly options: MorningOptions) {}

  enabled(): boolean {
    return this.options.enabled && Boolean(this.options.exa);
  }

  /**
   * What would go out at `now`. With `dueOnly` false (the admin preview) everyone eligible is shown,
   * whatever their local time. Nothing is marked sent here.
   */
  async plan(now: number, opts: { dueOnly: boolean; limit?: number }): Promise<PlanResult> {
    const result: PlanResult = { planned: [], skipped: [], queriesUsed: 0, queryCap: this.options.maxQueriesPerDay };
    if (!this.enabled()) return result;
    const audience = this.audience(now, opts.dueOnly, result.skipped);
    const capDay = dayIn(now, DEFAULT_ZONE);
    const limit = opts.limit ?? 200;
    for (const entry of audience.slice(0, limit)) {
      const group = groupFor(entry.profile);
      let candidates: Candidate[] | null;
      try {
        candidates = await this.candidates(group, now, capDay);
      } catch (error) {
        this.options.log.warn(`Morning picks search failed: ${error instanceof Error ? error.message : "error"}`);
        candidates = null;
      }
      if (!candidates) {
        result.skipped.push({ userJid: entry.profile.userJid, reason: "query cap reached" });
        continue;
      }
      const seen = this.options.store.morningSeenKeys(entry.profile.userJid, now - SEEN_WINDOW_MS);
      for (const url of this.options.store.shownListingUrls(entry.profile.userJid, now - SEEN_WINDOW_MS)) seen.add(itemKey(url));
      const picks = choosePicks(candidates, entry.profile, seen, now);
      if (picks.length === 0) {
        result.skipped.push({ userJid: entry.profile.userJid, reason: "nothing new" });
        continue;
      }
      const first = entry.sends === 0;
      result.planned.push({
        userJid: entry.profile.userJid,
        name: firstName(entry.profile.name),
        timeZone: entry.zone,
        day: entry.day,
        first,
        picks,
        text: picksMessage(firstName(entry.profile.name), picks, first),
      });
    }
    result.queriesUsed = this.options.store.morningQueries(capDay);
    return result;
  }

  private audience(
    now: number,
    dueOnly: boolean,
    skipped: PlanResult["skipped"],
  ): Array<{ profile: Profile; zone: string; day: string; sends: number }> {
    const chats = new Map<string, { lastSeen: number; updatesOff: boolean }>();
    for (const chat of this.options.store.seenChats()) if (chat.kind === "dm") chats.set(chat.jid, chat);
    const out: Array<{ profile: Profile; zone: string; day: string; sends: number }> = [];
    for (const profile of this.options.store.listProfiles(1000)) {
      const state = this.options.store.morningState(profile.userJid);
      const reason = ineligible(profile, chats.get(profile.userJid), state.enabled, now);
      if (reason) {
        skipped.push({ userJid: profile.userJid, reason });
        continue;
      }
      const zone = pickZone(this.options.zoneFor(profile.userJid));
      const day = dayIn(now, zone);
      if (dueOnly) {
        if (state.lastSentDay === day) continue;
        if (!morningDue(now, zone)) continue;
      }
      out.push({ profile, zone, day, sends: state.sends });
    }
    return out;
  }

  /** Cached per group per day. Null once the daily cap is used and this group has no cache. */
  private async candidates(group: Group, now: number, capDay: string): Promise<Candidate[] | null> {
    const store = this.options.store;
    const cacheKey = `${capDay}|${group.key}`;
    const cached = store.readMorningCache(cacheKey, now - CACHE_MS);
    if (cached !== null) return parseCandidates(cached);
    if (store.morningQueries(capDay) + QUERIES_PER_GROUP > this.options.maxQueriesPerDay) return null;
    const exa = this.options.exa;
    if (!exa) return null;
    store.addMorningQueries(capDay, QUERIES_PER_GROUP);
    const queries = groupQueries(group, now);
    const [news, roles] = await Promise.all([
      exa.search(queries.news).catch(() => [] as ExaResult[]),
      exa.search(queries.roles).catch(() => [] as ExaResult[]),
    ]);
    const list: Candidate[] = [
      ...roles.map((r) => toCandidate(r, "role")),
      ...news.map((r) => toCandidate(r, "startup")),
    ].filter((c) => c.url);
    store.writeMorningCache(cacheKey, JSON.stringify(list), now);
    return list;
  }
}

export function ineligible(
  profile: Profile,
  chat: { lastSeen: number; updatesOff: boolean } | undefined,
  enabled: boolean | null,
  now: number,
): string {
  if (!chat) return "never messaged";
  if (enabled === false) return "turned off";
  if (now - chat.lastSeen >= ACTIVE_WINDOW_MS) return "inactive over 7 days";
  const roles = (profile.targetRoles ?? "").trim();
  if (!roles && !(enabled === true && profile.field.trim())) return "no saved roles";
  return "";
}

export function groupFor(profile: Profile): Group {
  const role = normal((profile.targetRoles ?? "").split(/[,;/]| or /i)[0] ?? "") || normal(profile.field);
  const level = normal(profile.careerLevel ?? "");
  const country = profile.basedCountry.trim().toUpperCase();
  return { key: `${role}|${level}|${country}`, role, level, country };
}

export function groupQueries(group: Group, now: number): { news: ExaSearchInput; roles: ExaSearchInput } {
  const since = new Date(now - FRESH_DAYS * 86_400_000).toISOString();
  const place = countryName(group.country);
  const level = group.level === "intern" ? "internship" : group.level === "graduate" ? "graduate" : group.level === "entry" ? "entry level" : "";
  const where = place ? ` in ${place}` : "";
  const common = {
    type: "auto" as const,
    numResults: 8,
    startPublishedDate: since,
    ...(group.country ? { userLocation: group.country } : {}),
    contents: { highlights: { maxCharacters: 400 } },
  };
  return {
    news: {
      ...common,
      category: "news",
      query: `startup raised funding, launched, or is hiring ${group.role || "early career"} talent${where}`,
      objective: "Recent funding, launch, or hiring news about startups a student could join",
    },
    roles: {
      ...common,
      query: `${level} ${group.role || "graduate"} job opening${where}`.replace(/\s+/g, " ").trim(),
      includeDomains: CAREERS_DOMAINS,
      objective: "Open early-career roles on company careers pages",
    },
  };
}

export function choosePicks(candidates: readonly Candidate[], profile: Profile, seen: Set<string>, now: number): Pick[] {
  const used = new Set<string>();
  const scored: Pick[] = [];
  for (const c of candidates) {
    const key = itemKey(c.url);
    if (!key || seen.has(key) || used.has(key)) continue;
    used.add(key);
    const fit = whyFit(profile, c);
    scored.push({
      key,
      kind: c.kind,
      title: cleanTitle(c.title),
      company: companyFrom(c),
      url: c.url,
      timing: timingLine(c, now),
      pay: c.kind === "role" ? payLine(c.text) : "",
      why: fit.line,
      score: fit.score + (c.kind === "role" ? 1 : 0) + freshness(c.publishedDate, now),
    });
  }
  scored.sort((a, b) => b.score - a.score);
  // Keep a mix: at most three of either kind.
  const out: Pick[] = [];
  const count = { role: 0, startup: 0 };
  for (const pick of scored) {
    if (out.length >= MAX_PICKS) break;
    if (count[pick.kind] >= 3 && scored.some((p) => p.kind !== pick.kind && !out.includes(p))) continue;
    out.push(pick);
    count[pick.kind] += 1;
  }
  for (const pick of scored) {
    if (out.length >= MAX_PICKS) break;
    if (!out.includes(pick)) out.push(pick);
  }
  return out;
}

export function whyFit(profile: Profile, c: Candidate): { line: string; score: number } {
  const hay = `${c.title} ${c.text}`.toLowerCase();
  const reasons: string[] = [];
  let score = 0;
  const role = (profile.targetRoles ?? "")
    .split(/[,;/]/)
    .map((r) => r.trim())
    .filter(Boolean)
    .find((r) => r.toLowerCase().split(/\s+/).some((w) => w.length > 3 && hay.includes(w)));
  if (role) {
    reasons.push(`matches your ${role} goal`);
    score += 3;
  }
  const skills = profile.skills
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 1 && s.length < 30)
    .filter((s) => new RegExp(`(^|[^a-z0-9])${escape(s.toLowerCase())}([^a-z0-9]|$)`).test(hay))
    .slice(0, 2);
  if (skills.length) {
    reasons.push(`uses ${skills.join(" and ")}`);
    score += skills.length;
  }
  const level = profile.careerLevel ?? "";
  if (/\b(intern|internship)\b/.test(hay) && level === "intern") {
    reasons.push("it's an internship");
    score += 2;
  } else if (/\b(graduate|entry[- ]level|junior|new grad)\b/.test(hay) && (level === "entry" || level === "graduate")) {
    reasons.push("open to early-career applicants");
    score += 2;
  }
  if (profile.wantsRemote && /\bremote\b/.test(hay)) {
    reasons.push("remote, like you wanted");
    score += 1;
  } else if (profile.city && hay.includes(profile.city.toLowerCase())) {
    reasons.push(`based in ${profile.city}`);
    score += 1;
  }
  if (reasons.length === 0) {
    const field = profile.field.trim() || (profile.targetRoles ?? "").split(",")[0]?.trim() || "your field";
    reasons.push(c.kind === "startup" ? `a new team that may need ${field} help early` : `close to ${field}`);
  }
  const line = reasons.slice(0, 3).join(", ");
  return { line: line.charAt(0).toUpperCase() + line.slice(1), score };
}

export function timingLine(c: { kind: string; publishedDate: string; text: string }, now: number): string {
  const deadline = /\b(?:deadline|closes?|closing date|apply by)\b[:\s]*([A-Za-z0-9 ,]{3,24})/i.exec(c.text);
  const posted = ageText(c.publishedDate, now);
  const lead = c.kind === "startup" ? (posted ? `News ${posted}` : "Recent news") : posted ? `Posted ${posted}` : "Open now";
  return deadline ? `${lead}, closes ${deadline[1]!.trim()}` : lead;
}

export function payLine(text: string): string {
  const match =
    /(?:₦|NGN|\$|USD|£|GBP|€|EUR|KES|GHS|ZAR)\s?\d[\d,.]*\s?(?:k|K|m|M)?(?:\s?(?:-|–|to)\s?(?:₦|NGN|\$|USD|£|€)?\s?\d[\d,.]*\s?(?:k|K|m|M)?)?(?:\s?(?:\/|per|a)\s?(?:year|yr|month|mo|hour|hr|week))?/.exec(text);
  return match ? match[0].trim() : "";
}

export function picksMessage(name: string, picks: readonly Pick[], first: boolean): string {
  const hello = name ? `Good morning ${name}! ` : "Good morning! ";
  const lines = [`☀️ ${hello}Your morning picks:`];
  picks.forEach((pick, index) => {
    const who = pick.company && !pick.title.toLowerCase().includes(pick.company.toLowerCase()) ? ` at ${pick.company}` : "";
    const meta = [pick.timing, pick.pay ? `Pay: ${pick.pay}` : ""].filter(Boolean).join(" · ");
    lines.push("", `${index + 1}. *${pick.title}*${who}`, `⏱ ${meta}`, `Why you: ${pick.why}`, pick.url);
  });
  lines.push(
    "",
    first
      ? "I'll send a few picks like these each morning around 8:30. Reply *morning picks off* to stop them."
      : "Reply *morning picks off* to stop these.",
  );
  return lines.join("\n");
}

/** Local time is 8:30 or later and before noon. */
export function morningDue(now: number, zone: string): boolean {
  const { hour, minute } = clockIn(now, zone);
  const minutes = hour * 60 + minute;
  return minutes >= MORNING_HOUR * 60 + MORNING_MINUTE && minutes < MORNING_LAST_HOUR * 60;
}

export function pickZone(zone: string): string {
  return !zone || zone === "UTC" ? DEFAULT_ZONE : zone;
}

export function dayIn(now: number, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return parts;
}

function clockIn(now: number, zone: string): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return { hour, minute };
}

export function itemKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return "";
  }
}

function toCandidate(r: ExaResult, kind: "role" | "startup"): Candidate {
  const text = [r.highlights.join(" "), r.summary, r.text.slice(0, 600)].filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 900);
  return { kind, title: r.title, url: r.url, publishedDate: r.publishedDate, text };
}

function parseCandidates(payload: string): Candidate[] {
  try {
    const list = JSON.parse(payload) as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter(
      (c): c is Candidate => typeof c === "object" && c !== null && typeof (c as Candidate).url === "string",
    );
  } catch {
    return [];
  }
}

function companyFrom(c: Candidate): string {
  try {
    const parsed = new URL(c.url);
    const host = parsed.hostname.replace(/^www\./, "");
    const segment = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    if (/greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com/.test(host) && segment) {
      return titleCase(segment.replace(/[-_]+/g, " "));
    }
    if (c.kind === "startup") return "";
    if (/linkedin\.com|wellfound\.com/.test(host)) {
      const at = /\bat\s+([A-Z][\w&.\- ]{1,40})/.exec(c.title);
      return at ? at[1]!.trim() : "";
    }
    return titleCase(host.split(".")[0] ?? "");
  } catch {
    return "";
  }
}

function cleanTitle(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim();
  return flat.length > 90 ? `${flat.slice(0, 87)}...` : flat || "Untitled";
}

function ageText(published: string, now: number): string {
  const at = Date.parse(published);
  if (!Number.isFinite(at)) return "";
  const days = Math.floor((now - at) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

function freshness(published: string, now: number): number {
  const at = Date.parse(published);
  if (!Number.isFinite(at)) return 0;
  const days = (now - at) / 86_400_000;
  return days <= 1 ? 1 : days <= 3 ? 0.5 : 0;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

function normal(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function titleCase(text: string): string {
  return text.replace(/\b\w/g, (c) => c.toUpperCase());
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countryName(code: string): string {
  if (!code) return "";
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Admin preview body. Student ids are the same hashed ids the admin profile pages use. */
export function previewBody(
  result: PlanResult,
  now: number,
  idFor: (userJid: string) => string,
  settings: { enabled: boolean; hasExa: boolean },
): Record<string, unknown> {
  const reasons: Record<string, number> = {};
  for (const skip of result.skipped) reasons[skip.reason] = (reasons[skip.reason] ?? 0) + 1;
  return {
    dryRun: true,
    sent: 0,
    generatedAt: new Date(now).toISOString(),
    morningPicks: settings.enabled ? "on" : "off",
    exa: settings.hasExa ? "configured" : "missing EXA_API_KEY",
    queriesToday: result.queriesUsed,
    queryCap: result.queryCap,
    wouldSend: result.planned.length,
    skipped: reasons,
    messages: result.planned.map((item) => ({
      student: idFor(item.userJid),
      timeZone: item.timeZone,
      day: item.day,
      firstMessage: item.first,
      picks: item.picks.map(({ title, company, url, timing, pay, why, kind }) => ({ kind, title, company, url, timing, pay, why })),
      text: item.text,
    })),
  };
}
