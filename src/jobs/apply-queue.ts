import { assertNever } from "../assert-never.js";

export type ApplyProviderName = "tinyfish" | "browser";

export interface ProviderScore {
  success: number;
  failure: number;
}

export function chooseProvider(
  scores: Record<ApplyProviderName, ProviderScore>,
  available: readonly ApplyProviderName[],
): ApplyProviderName | null {
  if (available.length === 0) return null;
  const first = available[0];
  if (available.length === 1) return first ?? null;
  const ranked = [...available].sort((left, right) => compareProviders(scores, left, right));
  return ranked[0] ?? null;
}

export function fallbackProvider(primary: ApplyProviderName, available: readonly ApplyProviderName[]): ApplyProviderName | null {
  const other = available.find((name) => name !== primary);
  return other ?? null;
}

/** How long a waiting student should expect to wait, in whole minutes. */
export function etaMinutes(position: number, concurrency: number, sessionMinutes: number): number {
  const slots = Math.max(1, concurrency);
  const place = Math.max(1, position);
  return Math.ceil(place / slots) * Math.max(1, sessionMinutes);
}

export function queueNotice(title: string, position: number, minutes: number): string {
  const noun = minutes === 1 ? "minute" : "minutes";
  return `You're #${position} in line for ${title}. About ${minutes} ${noun}. I'll message you when it starts.`;
}

export function busyApplyMessage(title: string): string {
  return `You already have an application going for ${title}. I do one at a time. Reply cancel to stop it, or wait until I message you.`;
}

export function quotaMessage(limit: number, place = "Lagos"): string {
  const noun = limit === 1 ? "application" : "applications";
  const where = place.trim() || "UTC";
  return `You've used today's ${limit} ${noun}. ${triesLeftLine(limit, limit)}. Try again after midnight in ${where}. Nothing new was submitted.`;
}

/** Remaining confirmed submissions, such as "1 of 2 left today". */
export function triesLeftLine(used: number, limit: number): string {
  const left = Math.max(0, limit - Math.max(0, used));
  return `${left} of ${limit} left today`;
}

export function unconfirmedText(title: string): string {
  return `I finished the run for ${title}, but I didn't see a confirmation page, so this one doesn't count.`;
}

export function submittingText(title: string): string {
  return `Submitting your application for ${title}. I'll message you here when it finishes. Reply cancel if you need to stop it.`;
}

/** The browser opens the form and stops before the final submit. */
export function fillingText(title: string): string {
  return `I'm opening the application for ${title} and filling it from your profile. I'll stop before submit and send a screenshot. Reply cancel to stop.`;
}

export function startOfUtcDay(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Africa/Lagos is UTC+1 all year. The daily quota resets at midnight there. */
const LAGOS_OFFSET_MS = 60 * 60 * 1000;

export function startOfLagosDay(now: number): number {
  const shifted = new Date(now + LAGOS_OFFSET_MS);
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - LAGOS_OFFSET_MS;
}

export function lagosStamp(now: number): string {
  return zonedStamp(now, "Africa/Lagos");
}

/** Midnight in an IANA zone. Africa/Lagos uses the fixed UTC+1 boundary. Unknown zones use UTC. */
export function startOfZonedDay(now: number, timeZone: string): number {
  const zone = canonicalZone(timeZone);
  if (zone === "Africa/Lagos") return startOfLagosDay(now);
  if (zone === "UTC") return startOfUtcDay(now);
  const parts = zonedParts(now, zone);
  const elapsed = ((parts.hour * 60 + parts.minute) * 60 + parts.second) * 1000 + (now % 1000);
  return now - elapsed;
}

export function zonedStamp(now: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: canonicalZone(timeZone),
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(now));
}

export function proofCaption(input: { title: string; company: string; now: number; timeZone?: string }): string {
  const title = input.title.trim() || "Application";
  const company = input.company.trim();
  const stamp = input.timeZone ? zonedStamp(input.now, input.timeZone) : lagosStamp(input.now);
  return [title, company, stamp].filter((line) => line.length > 0).join("\n");
}

function canonicalZone(timeZone: string): string {
  const zone = timeZone.trim() || "UTC";
  try {
    Intl.DateTimeFormat("en-GB", { timeZone: zone }).format(0);
    return zone;
  } catch {
    return "UTC";
  }
}

function zonedParts(now: number, timeZone: string): { hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(now));
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const hour = pick("hour");
  return {
    hour: hour === 24 ? 0 : hour,
    minute: pick("minute"),
    second: pick("second"),
  };
}

function compareProviders(
  scores: Record<ApplyProviderName, ProviderScore>,
  left: ApplyProviderName,
  right: ApplyProviderName,
): number {
  const leftRate = rate(scores[left]);
  const rightRate = rate(scores[right]);
  if (leftRate !== rightRate) return rightRate - leftRate;
  const leftTries = tries(scores[left]);
  const rightTries = tries(scores[right]);
  if (leftTries !== rightTries) return rightTries - leftTries;
  return tieBreak(left, right);
}

function rate(score: ProviderScore): number {
  const total = tries(score);
  return total === 0 ? 0 : score.success / total;
}

function tries(score: ProviderScore): number {
  return score.success + score.failure;
}

/** With no evidence, the agent stays first. The browser filler does not jump ahead until it wins more often. */
function tieBreak(left: ApplyProviderName, right: ApplyProviderName): number {
  if (left === right) return 0;
  if (left === "tinyfish") return -1;
  if (right === "tinyfish") return 1;
  if (left === "browser") return 0;
  return assertNever(left);
}
