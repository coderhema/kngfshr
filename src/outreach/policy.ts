export const NEW_EMAILS_PER_DAY = 5;
export const NEW_EMAILS_PER_WEEK = 20;
export const MAX_FOLLOWUPS = 1;
/** Reply checks per open thread: Gmail thread metadata, at most this often. */
export const REPLY_CHECK_MS = 30 * 60_000;
const DAY_MS = 86_400_000;

/** One follow-up, about four days after the send, and only when the student said yes. */
export function nextFollowUpAt(sentAt: number, followupsSent: number): number | null {
  if (followupsSent >= MAX_FOLLOWUPS) return null;
  return sentAt + 4 * DAY_MS;
}

export function canSendNew(sentToday: number, sentThisWeek = 0): boolean {
  return sentToday < NEW_EMAILS_PER_DAY && sentThisWeek < NEW_EMAILS_PER_WEEK;
}

/** Midnight in Africa/Lagos, which does not observe daylight saving. */
export function lagosDayStart(now: number): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const start = Date.parse(`${parts}T00:00:00+01:00`);
  return Number.isFinite(start) ? start : now - (now % DAY_MS);
}
