import { boardOverlay } from "../harness/runtime-config.js";
import { employerKey } from "./employers.js";
import { BOARD_ROWS, type AtsKind, type BoardRow } from "./board-catalog.js";

export interface DetectedBoard {
  kind: AtsKind;
  slug: string;
  host: string;
  site: string;
  endpoint: string;
}

const KEY_ALIAS: Readonly<Record<string, string>> = {
  facebook: "meta",
  alphabet: "google",
  aws: "amazon",
  "ernst and young": "ey",
  "jp morgan": "jpmorgan",
  "j p morgan": "jpmorgan",
  "jpmorgan chase": "jpmorgan",
  "goldman": "goldman sachs",
};

const cache = new Map<string, BoardRow>();

const byKey = new Map<string, BoardRow>();
for (const row of BOARD_ROWS) {
  const key = canonicalKey(row.name);
  if (!byKey.has(key)) byKey.set(key, row);
}

export function canonicalKey(company: string): string {
  const key = employerKey(company);
  return KEY_ALIAS[key] ?? key;
}

/** Curated row for this company. First table row wins when names share a key. */
export function curatedBoard(company: string): BoardRow | null {
  return byKey.get(canonicalKey(company)) ?? null;
}

/** Curated row, or a board learned from a careers URL in this process. */
export function lookupBoard(company: string): BoardRow | null {
  const key = canonicalKey(company);
  return boardOverlay(key) ?? cache.get(key) ?? byKey.get(key) ?? null;
}

export function clearBoardCache(): void {
  cache.clear();
}

export function hostsForCompany(company: string): readonly string[] {
  const row = lookupBoard(company);
  if (!row) return [];
  return [row.host].filter((host) => host.length > 0);
}

export function allCuratedHosts(): readonly string[] {
  return BOARD_ROWS.map((row) => row.host);
}

/**
 * Remember an ATS discovered from search. A curated JSON board is kept.
 * A custom host can be upgraded when the URL is Greenhouse, Workday, or another ATS.
 */
export function learnBoards(company: string, hits: readonly { url: string }[]): BoardRow | null {
  const key = canonicalKey(company);
  const current = cache.get(key) ?? byKey.get(key) ?? null;
  let learned = current;
  for (const hit of hits) {
    const detected = detectBoard(hit.url);
    if (!detected) continue;
    if (current && current.kind !== "custom" && detected.kind !== current.kind) continue;
    if (current && current.kind !== "custom" && detected.kind === "custom") continue;
    learned = mergeBoard(company, current, detected);
    cache.set(key, learned);
    break;
  }
  return learned;
}

export function detectBoard(raw: string): DetectedBoard | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  if (!host || isAggregator(host, url.pathname)) return null;
  const path = url.pathname;
  const greenhouse = greenhouseSlug(host, path);
  if (greenhouse) return board("greenhouse", greenhouse, host);
  const lever = leverSlug(host, path);
  if (lever) return board("lever", lever, host);
  const ashby = ashbySlug(host, path);
  if (ashby) return board("ashby", ashby, host);
  const smart = smartRecruitersSlug(host, path);
  if (smart) return board("smartrecruiters", smart, host);
  const workday = workdayParts(host, path);
  if (workday) return { kind: "workday", slug: workday.tenant, host, site: workday.site, endpoint: "" };
  if (host.endsWith(".avature.net")) return board("avature", host.split(".")[0] ?? "", host);
  if (host.endsWith(".icims.com")) return board("icims", host.split(".")[0] ?? "", host);
  if (host.endsWith(".eightfold.ai") || path.includes("/api/apply/v2/jobs")) return board("eightfold", host.split(".")[0] ?? "", host);
  const oracle = oracleParts(host, path);
  if (oracle) return { kind: "oracle", slug: oracle.tenant, host, site: oracle.site, endpoint: "" };
  if (host.endsWith(".taleo.net")) return board("taleo", host.split(".")[0] ?? "", host);
  if (host.includes("successfactors.") || host.endsWith(".sapsf.com") || host.endsWith(".sapsf.eu")) {
    return board("successfactors", host.split(".")[0] ?? "", host);
  }
  if (host.includes("phenom")) return board("phenom", host.split(".")[0] ?? "", host);
  if (host === "careers.google.com") {
    return {
      kind: "custom",
      slug: "google",
      host,
      site: "",
      endpoint: "https://www.google.com/about/careers/applications/jobs/results/",
    };
  }
  if (host === "metacareers.com") return board("custom", "meta", host);
  return null;
}

function board(kind: AtsKind, slug: string, host: string): DetectedBoard {
  return { kind, slug, host, site: "", endpoint: "" };
}

function mergeBoard(company: string, current: BoardRow | null, detected: DetectedBoard): BoardRow {
  return {
    name: current?.name || company.trim(),
    kind: detected.kind === "custom" && current ? current.kind : detected.kind,
    slug: detected.slug || current?.slug || "",
    host: detected.host || current?.host || "",
    site: detected.site || current?.site || "",
    endpoint: detected.endpoint || current?.endpoint || "",
  };
}

function isAggregator(host: string, path: string): boolean {
  if (host === "careers.google.com" || host === "metacareers.com") return false;
  if (host === "google.com" || host.endsWith(".google.com")) return true;
  if (/(^|\.)linkedin\.com$/.test(host)) return true;
  if (host.includes("indeed.")) return true;
  if (host.includes("glassdoor.")) return true;
  if (host === "wellfound.com") return true;
  return /\/search\/?$/.test(path) && host === "google.com";
}

function greenhouseSlug(host: string, path: string): string {
  if (!host.endsWith("greenhouse.io")) return "";
  const parts = path.split("/").filter(Boolean);
  if (host.startsWith("boards-api.")) {
    const marker = parts.indexOf("boards");
    return parts[marker + 1] ?? "";
  }
  return parts[0] ?? "";
}

function leverSlug(host: string, path: string): string {
  if (host !== "jobs.lever.co" && host !== "jobs.eu.lever.co") return "";
  return path.split("/").filter(Boolean)[0] ?? "";
}

function ashbySlug(host: string, path: string): string {
  if (host !== "jobs.ashbyhq.com") return "";
  return path.split("/").filter(Boolean)[0] ?? "";
}

function smartRecruitersSlug(host: string, path: string): string {
  if (host !== "jobs.smartrecruiters.com" && host !== "careers.smartrecruiters.com") return "";
  return path.split("/").filter(Boolean)[0] ?? "";
}

function workdayParts(host: string, path: string): { tenant: string; site: string } | null {
  if (!host.endsWith(".myworkdayjobs.com")) return null;
  const tenant = host.split(".")[0] ?? "";
  const parts = path.split("/").filter(Boolean);
  const locale = /^[a-z]{2}-[A-Za-z]{2}$/;
  const first = parts[0] ?? "";
  const site = locale.test(first) ? (parts[1] ?? "") : first;
  if (!tenant || !site || /^job$/i.test(site)) return { tenant, site: "" };
  return { tenant, site };
}

function oracleParts(host: string, path: string): { tenant: string; site: string } | null {
  if (!host.endsWith(".oraclecloud.com")) return null;
  const tenant = host.split(".")[0] ?? "";
  const match = path.match(/\/sites\/([^/]+)/i);
  return { tenant, site: match?.[1] ?? "" };
}
