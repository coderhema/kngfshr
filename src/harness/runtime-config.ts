import { readFileSync } from "node:fs";
import { join } from "node:path";

import { isAtsKind, type BoardRow } from "../jobs/board-catalog.js";

export interface SearchThresholds {
  recencyDays: number;
  relevanceCutoff: 2 | 3;
  fanoutLimit: number;
}

const DEFAULT_THRESHOLDS: SearchThresholds = { recencyDays: 60, relevanceCutoff: 2, fanoutLimit: 36 };

/** data/ or HARNESS_DATA_DIR. Missing files keep the defaults. */
export function harnessDataDir(): string {
  const override = process.env.HARNESS_DATA_DIR?.trim() ?? "";
  return override || join(process.cwd(), "data");
}

export function searchThresholds(): SearchThresholds {
  const parsed = readJson("search-thresholds.json");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return DEFAULT_THRESHOLDS;
  const row = parsed as Record<string, unknown>;
  const recencyDays = numberIn(row.recencyDays, 7, 60) ?? DEFAULT_THRESHOLDS.recencyDays;
  const fanoutLimit = numberIn(row.fanoutLimit, 1, 80) ?? DEFAULT_THRESHOLDS.fanoutLimit;
  const relevanceCutoff = row.relevanceCutoff === 3 ? 3 : DEFAULT_THRESHOLDS.relevanceCutoff;
  return { recencyDays, relevanceCutoff, fanoutLimit };
}

export function extraEmployerNames(): ReadonlyArray<[string, string]> {
  const parsed = readJson("employer-names.json");
  if (!Array.isArray(parsed)) return [];
  const names: Array<[string, string]> = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const phrase = typeof row.phrase === "string" ? row.phrase.trim().toLowerCase() : "";
    const label = typeof row.label === "string" ? row.label.trim() : "";
    if (phrase && label) names.push([phrase, label]);
  }
  return names;
}

export function extraIncludeDomains(companyKey: string): readonly string[] {
  const parsed = readJson("include-domains.json");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const hosts = (parsed as Record<string, unknown>)[companyKey];
  if (!Array.isArray(hosts)) return [];
  return hosts.filter((host): host is string => typeof host === "string" && host.trim().length > 0).map((host) => host.trim());
}

export function listedSources(): readonly string[] {
  const parsed = readJson("search-sources.json");
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((host): host is string => typeof host === "string" && host.trim().length > 0).map((host) => host.trim());
}

export function boardOverlay(companyKey: string): BoardRow | null {
  const parsed = readJson("board-rows.json");
  if (!Array.isArray(parsed)) return null;
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const key = typeof row.key === "string" ? row.key.trim().toLowerCase() : "";
    if (key !== companyKey) continue;
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const kind = typeof row.kind === "string" ? row.kind : "";
    const host = typeof row.host === "string" ? row.host.trim() : "";
    if (!name || !host || !isAtsKind(kind)) return null;
    return {
      name,
      kind,
      slug: typeof row.slug === "string" ? row.slug.trim() : "",
      host,
      site: typeof row.site === "string" ? row.site.trim() : "",
      endpoint: typeof row.endpoint === "string" ? row.endpoint.trim() : "",
    };
  }
  return null;
}

function numberIn(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

function readJson(name: string): unknown {
  try {
    return JSON.parse(readFileSync(join(harnessDataDir(), name), "utf8")) as unknown;
  } catch {
    return null;
  }
}
