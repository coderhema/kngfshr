import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { asRecord, objectArray, stringField } from "../sources/json.js";

/** Roles the background job asks the Meta agent for. */
export const META_CACHE_ROLES = ["software engineer", "intern", "data", "product", "design", "research"] as const;

/** A saved job older than this is stale and is not used for a live search. */
export const META_CACHE_STALE_MS = 24 * 60 * 60 * 1000;

/** How often the background job runs. The first run is at startup. */
export const META_CACHE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** The agent call is allowed this long. Live search does not wait for it. */
export const META_AGENT_TIMEOUT_MS = 120_000;

/** LinkedIn's company filter for Meta. */
export const META_LINKEDIN_COMPANY_ID = "10667";

export interface SlowBoardJob {
  title: string;
  url: string;
  location: string;
  fetchedAt: number;
}

interface SlowBoardFile {
  meta: SlowBoardJob[];
}

let cachePath: string | null = null;

/** Live Meta search reads this file. Null means the cache is not configured. */
export function useSlowBoardCache(path: string | null): void {
  cachePath = path;
}

export function slowBoardCachePath(): string | null {
  return cachePath;
}

/** The file a live search or link check reads. Tests do not pick up a developer data file. */
export function activeSlowBoardFile(): string | null {
  if (cachePath) return cachePath;
  if (process.env.VITEST) return null;
  return metaCacheFile(process.env.DATA_DIR?.trim() ?? "");
}

export function metaCacheFile(dataDir: string): string {
  return join(dataDir.trim() || "data", "slow-boards.json");
}

export function readSlowBoardJobs(file: string): SlowBoardJob[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    const record = asRecord(parsed);
    const jobs = record ? objectArray(record.meta) : null;
    if (!jobs) return [];
    return jobs.flatMap(jobFromRecord);
  } catch {
    return [];
  }
}

export function writeSlowBoardJobs(file: string, jobs: readonly SlowBoardJob[]): void {
  const body: SlowBoardFile = { meta: jobs.map(copyJob) };
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(body)}\n`, "utf8");
  renameSync(temporary, file);
}

/** Jobs whose fetchedAt is within 24 hours. An older entry is stale. */
export function freshSlowBoardJobs(jobs: readonly SlowBoardJob[], now: number): SlowBoardJob[] {
  return jobs.filter((job) => !staleJob(job, now));
}

/** A space stays `%20`. `URLSearchParams` would encode it as `+`. */
export function metaRoleUrl(role: string): string {
  const query = role.trim();
  const base = "https://www.metacareers.com/jobs";
  if (!query) return base;
  return `${base}?q=${encodeURIComponent(query)}`;
}

/** A metacareers `/job_details/<digits>` URL saved by the agent within the last 24 hours. */
export function cachedMetaJobIsFresh(url: string, now: number): boolean {
  const id = metaJobDetailsId(url);
  const file = activeSlowBoardFile();
  if (!id || !file) return false;
  return freshSlowBoardJobs(readSlowBoardJobs(file), now).some((job) => metaJobDetailsId(job.url) === id);
}

/**
 * Roles to refresh. An explicit list wins, then `--role`, then the `ROLES` env
 * (comma-separated). Otherwise every common role is refreshed.
 */
export function metaCacheRoles(input?: {
  roles?: readonly string[];
  env?: { ROLES?: string };
  argv?: readonly string[];
}): string[] {
  const explicit = cleanRoles(input?.roles);
  if (explicit.length > 0) return explicit;
  const flagged = rolesFromArgv(input?.argv ?? process.argv);
  if (flagged.length > 0) return flagged;
  const fromEnv = cleanRoles((input?.env ?? process.env).ROLES?.split(","));
  if (fromEnv.length > 0) return fromEnv;
  return [...META_CACHE_ROLES];
}

/**
 * Ask the Meta agent for each common role and store the jobs.
 * Pass `roles`, or set `ROLES` / `--role`, to refresh one role.
 * A role that fails or times out leaves the previous jobs for that URL in place.
 */
export async function refreshMetaCache(input: {
  file: string;
  scrape: (url: string) => Promise<string>;
  now: number;
  timeoutMs?: number;
  log?: { info: (message: string) => void };
  roles?: readonly string[];
}): Promise<number> {
  const timeoutMs = input.timeoutMs ?? META_AGENT_TIMEOUT_MS;
  const roles = metaCacheRoles(input.roles ? { roles: input.roles } : undefined);
  const kept = new Map<string, SlowBoardJob>();
  for (const job of freshSlowBoardJobs(readSlowBoardJobs(input.file), input.now)) kept.set(job.url, job);
  let changed = false;
  for (const role of roles) {
    let rows = 0;
    try {
      const raw = await withTimeout(input.scrape(metaRoleUrl(role)), timeoutMs);
      const jobs = jobsFromAgent(raw, input.now);
      rows = jobs.length;
      for (const job of jobs) {
        kept.set(job.url, job);
        changed = true;
      }
    } catch {
      rows = 0;
    }
    input.log?.info(`Meta cache role=${role} rows=${rows}`);
  }
  if (changed) writeSlowBoardJobs(input.file, [...kept.values()]);
  return changed ? kept.size : freshSlowBoardJobs(readSlowBoardJobs(input.file), input.now).length;
}

/** Run once now, then on the interval. Without an agent, the file is still the live cache. */
export function startMetaCacheRefresh(input: {
  file: string;
  scrape: ((url: string) => Promise<string>) | null;
  log?: { info: (message: string) => void; warn: (message: string) => void };
  intervalMs?: number;
  timeoutMs?: number;
  roles?: readonly string[];
  schedule?: (ms: number, run: () => void) => { stop: () => void };
}): { stop: () => void; started: Promise<void> } {
  useSlowBoardCache(input.file);
  if (!input.scrape) return { stop: () => undefined, started: Promise.resolve() };
  const every = input.intervalMs ?? META_CACHE_INTERVAL_MS;
  const scrape = input.scrape;
  let running = Promise.resolve();
  const kick = () => {
    running = refreshMetaCache({
      file: input.file,
      scrape,
      now: Date.now(),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.log ? { log: input.log } : {}),
      ...(input.roles ? { roles: input.roles } : {}),
    }).then(
      () => undefined,
      (error: unknown) => {
        input.log?.warn(`Meta cache refresh failed: ${error instanceof Error ? error.name : "error"}`);
      },
    );
  };
  kick();
  const started = running;
  input.log?.info("Meta job cache refreshes every 6 hours.");
  const timer = (input.schedule ?? defaultSchedule)(every, kick);
  return { stop: () => timer.stop(), started };
}

function defaultSchedule(ms: number, run: () => void): { stop: () => void } {
  const timer = setInterval(run, ms);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

function jobsFromAgent(raw: string, now: number): SlowBoardJob[] {
  const parsed: unknown = JSON.parse(raw);
  const record = asRecord(parsed);
  const jobs = objectArray(parsed) ?? (record ? objectArray(record.jobs) ?? objectArray(record.listings) : null);
  if (!jobs) return [];
  const found: SlowBoardJob[] = [];
  const seen = new Set<string>();
  for (const job of jobs) {
    const title = stringField(job, "title");
    const url = stringField(job, "url");
    const location = stringField(job, "location");
    if (!usableCachedTitle(title) || !metaCareersJobUrl(url) || seen.has(url)) continue;
    seen.add(url);
    found.push({ title, url, location, fetchedAt: now });
  }
  return found;
}

function jobFromRecord(record: Record<string, unknown>): SlowBoardJob[] {
  const title = stringField(record, "title");
  const url = stringField(record, "url");
  const location = stringField(record, "location");
  const fetchedAt = record.fetchedAt;
  if (!title || !url || typeof fetchedAt !== "number" || !Number.isFinite(fetchedAt)) return [];
  return [{ title, url, location, fetchedAt }];
}

function copyJob(job: SlowBoardJob): SlowBoardJob {
  return { title: job.title, url: job.url, location: job.location, fetchedAt: job.fetchedAt };
}

function staleJob(job: SlowBoardJob, now: number): boolean {
  return now - job.fetchedAt > META_CACHE_STALE_MS;
}

function cleanRoles(roles: readonly string[] | undefined): string[] {
  if (!roles) return [];
  return roles.map((role) => role.trim()).filter((role) => role.length > 0);
}

function rolesFromArgv(argv: readonly string[]): string[] {
  const found: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--role" || arg === "--roles") {
      const next = argv[index + 1] ?? "";
      if (next && !next.startsWith("-")) found.push(...cleanRoles(next.split(",")));
      continue;
    }
    if (arg.startsWith("--role=")) found.push(...cleanRoles(arg.slice("--role=".length).split(",")));
  }
  return found;
}

function usableCachedTitle(title: string): boolean {
  const text = title.replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.length > 160 || /^\d+$/.test(text)) return false;
  if (/^(?:meta careers|careers at meta|facebook careers|careers|jobs|job search)$/i.test(text)) return false;
  return /[a-z]/i.test(text);
}

function metaCareersJobUrl(url: string): boolean {
  return metaJobDetailsId(url) !== "";
}

function metaJobDetailsId(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    if (host !== "metacareers.com") return "";
    return /\/job_details\/(\d+)/.exec(parsed.pathname)?.[1] ?? "";
  } catch {
    return "";
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("failed"));
      },
    );
  });
}
