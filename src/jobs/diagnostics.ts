import { AsyncLocalStorage } from "node:async_hooks";
import { recordEvent } from "../report/events.js";

/** How one source call ended. No response body is stored. */
export type VisitOutcome = "ok" | "blocked" | "timeout" | "empty" | "error";

export interface SourceVisit {
  source: string;
  url: string;
  status: number | null;
  outcome: VisitOutcome;
  hits: number;
}

export interface DropCounts {
  company: number;
  location: number;
  stage: number;
  relevance: number;
  recency: number;
  link: number;
}

export interface StageNote {
  stage: string;
  in: number;
  out: number;
  note: string;
}

/** One routed decision. The text is clipped and has no secrets. */
export interface JevLog {
  at: number;
  action: string;
  confidence: number;
  missing: string;
  text: string;
}

/** One student search, safe to log and show. URLs only, never keys or page bodies. */
export interface SearchReport {
  at: number;
  company: string;
  industry: string;
  location: string;
  type: string;
  visits: SourceVisit[];
  drops: DropCounts;
  kept: number;
  stages: StageNote[];
  loosened: string;
}

interface SearchTrace {
  visits: SourceVisit[];
  drops: DropCounts;
  startedAt: number;
}

const storage = new AsyncLocalStorage<SearchTrace>();
const recent: SearchReport[] = [];
const decisions: JevLog[] = [];
const RECENT_LIMIT = 20;
const SECRET_PARAM = /key|token|secret|password|auth|session/i;

export function emptyDrops(): DropCounts {
  return { company: 0, location: 0, stage: 0, relevance: 0, recency: 0, link: 0 };
}

export function withSearchTrace<T>(work: () => Promise<T>): Promise<T> {
  return storage.run({ visits: [], drops: emptyDrops(), startedAt: Date.now() }, work);
}

export function noteVisit(visit: SourceVisit): void {
  const trace = storage.getStore();
  if (!trace) return;
  trace.visits.push(publicVisit(visit));
}

export function noteDrops(partial: DropCounts): void {
  const trace = storage.getStore();
  if (!trace) return;
  trace.drops.company += partial.company;
  trace.drops.location += partial.location;
  trace.drops.stage += partial.stage;
  trace.drops.relevance += partial.relevance;
  trace.drops.recency += partial.recency;
  trace.drops.link += partial.link;
}

export function traceVisits(): readonly SourceVisit[] {
  return storage.getStore()?.visits ?? [];
}

export function finishSearch(
  report: Omit<SearchReport, "visits" | "drops" | "stages" | "loosened"> & {
    stages?: readonly StageNote[];
    loosened?: string;
  },
): SearchReport {
  const trace = storage.getStore();
  const full: SearchReport = {
    at: report.at,
    company: clip(report.company),
    industry: clip(report.industry),
    location: clip(report.location),
    type: clip(report.type),
    visits: (trace?.visits ?? []).map((visit) => ({ ...visit })),
    drops: { ...(trace?.drops ?? emptyDrops()) },
    kept: report.kept,
    stages: (report.stages ?? []).slice(0, 12).map((stage) => ({
      stage: clip(stage.stage),
      in: whole(stage.in),
      out: whole(stage.out),
      note: clip(stage.note),
    })),
    loosened: clip(report.loosened ?? ""),
  };
  recent.unshift(full);
  if (recent.length > RECENT_LIMIT) recent.length = RECENT_LIMIT;
  const sources: Record<string, { hits: number; ok: number; empty: number; errors: number; timeouts: number; blocked: number }> = {};
  for (const visit of full.visits) {
    const row = (sources[visit.source.slice(0, 40)] ??= { hits: 0, ok: 0, empty: 0, errors: 0, timeouts: 0, blocked: 0 });
    row.hits += visit.hits;
    if (visit.outcome === "ok") row.ok += 1;
    else if (visit.outcome === "empty") row.empty += 1;
    else if (visit.outcome === "timeout") row.timeouts += 1;
    else if (visit.outcome === "blocked") row.blocked += 1;
    else row.errors += 1;
  }
  recordEvent({
    type: "search_run",
    outcome: full.kept > 0 ? "results" : "zero",
    ms: trace ? Date.now() - trace.startedAt : undefined,
    detail: { kept: full.kept, sources },
  });
  return full;
}

export function noteJev(entry: JevLog): void {
  decisions.unshift({
    at: entry.at,
    action: clip(entry.action),
    confidence: Number.isFinite(entry.confidence) ? Math.max(0, Math.min(1, entry.confidence)) : 0,
    missing: clip(entry.missing),
    text: clip(redactLog(entry.text)),
  });
  if (decisions.length > RECENT_LIMIT) decisions.length = RECENT_LIMIT;
}

export function recentDecisions(): readonly JevLog[] {
  return decisions.map((item) => ({ ...item }));
}

export function recentSearches(): readonly SearchReport[] {
  return recent.map((item) => ({
    ...item,
    visits: item.visits.map((visit) => ({ ...visit })),
    drops: { ...item.drops },
    stages: item.stages.map((stage) => ({ ...stage })),
  }));
}

export function resetSearches(): void {
  recent.length = 0;
  decisions.length = 0;
}

/** A URL with userinfo and secret query params removed. */
export function publicUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    url.username = "";
    url.password = "";
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (SECRET_PARAM.test(key)) url.searchParams.set(key, "redacted");
    }
    return url.toString().slice(0, 300);
  } catch {
    return "";
  }
}

function publicVisit(visit: SourceVisit): SourceVisit {
  return {
    source: clip(visit.source),
    url: publicUrl(visit.url),
    status: typeof visit.status === "number" ? visit.status : null,
    outcome: visit.outcome,
    hits: Number.isFinite(visit.hits) && visit.hits > 0 ? Math.floor(visit.hits) : 0,
  };
}

function whole(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function redactLog(value: string): string {
  return value.replace(/[\w.+-]+@[\w.-]+/g, "[email]").replace(/bearer\s+\S+/gi, "bearer [redacted]");
}

function clip(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 80);
}
