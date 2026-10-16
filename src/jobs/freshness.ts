import { searchThresholds } from "../harness/runtime-config.js";
import { isApplyUrl } from "./search.js";

/** Openings posted before this instant are stale unless an ATS updated them afterwards. */
export const FRESH_FLOOR = Date.UTC(2026, 0, 1);

/** A posting date inside this window is current. An ATS that still lists the role is current even without a date. */
export const FRESH_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;

const ATS_SOURCE = /^(?:greenhouse|lever|ashby|workable|smartrecruiters|bamboohr|jsonfeed|ats):/;

function freshWindowMs(): number {
  return searchThresholds().recencyDays * 24 * 60 * 60 * 1000;
}

/**
 * Keep a role posted within 60 days, or any role an employer ATS still lists as open.
 * A missing date is fine when the row came from an ATS API or an ATS posting URL.
 * An aggregator hit with no date, or a date older than 60 days, is dropped.
 */
export function isRecentOpening(
  input: {
    postedAt: number | null;
    url: string;
    sourceId: string;
    deadlineAt: number | null;
    atsOpen?: boolean;
    atsUpdatedAt?: number | null;
  },
  now: number,
): boolean {
  if (input.deadlineAt !== null && input.deadlineAt < now) return false;
  if (input.atsOpen === true || ATS_SOURCE.test(input.sourceId)) return true;
  const posted = input.postedAt;
  if (posted !== null && posted >= now - freshWindowMs()) return true;
  if (posted !== null) return false;
  return isLiveBoardUrl(input.url) || isCatalogBoard(input);
}

/** An undated row from a curated board stays when the URL is one posting, not a board homepage. */
function isCatalogBoard(input: { url: string; sourceId: string }): boolean {
  return input.sourceId.startsWith("board:") && isApplyUrl(input.url);
}

/** A specific ATS or employer careers URL, not a board homepage. */
function isLiveBoardUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return false;
  const last = parts[parts.length - 1] ?? "";
  if (isLandingSegment(last)) return false;
  if (
    isAtsHost(host) ||
    host.endsWith(".avature.net") ||
    host.endsWith(".oraclecloud.com") ||
    host.endsWith(".icims.com") ||
    host.endsWith(".eightfold.ai") ||
    host.endsWith(".taleo.net") ||
    host.includes("successfactors.") ||
    host.includes("phenom") ||
    host === "careers.google.com" ||
    host === "metacareers.com" ||
    host === "higher.gs.com" ||
    host.endsWith(".higher.gs.com")
  ) {
    return true;
  }
  return false;
}

function isAtsHost(host: string): boolean {
  return (
    host.endsWith(".greenhouse.io") ||
    host === "greenhouse.io" ||
    host.endsWith(".lever.co") ||
    host === "lever.co" ||
    host.endsWith(".ashbyhq.com") ||
    host.endsWith(".smartrecruiters.com") ||
    host.endsWith(".myworkdayjobs.com") ||
    host.endsWith(".workable.com")
  );
}

function isLandingSegment(value: string): boolean {
  return /^(?:careers?|jobs?|early-?careers?|university|students?|campus|graduates?|internships?|programmes?|programs?|search|locations?)$/i.test(
    value,
  );
}
