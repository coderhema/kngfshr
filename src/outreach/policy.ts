export const NEW_EMAILS_PER_DAY = 5;
export const MAX_FOLLOWUPS = 2;
const DAY_MS = 86_400_000;

/** First follow-up about four days after the send, second about eight. */
export function nextFollowUpAt(sentAt: number, followupsSent: number): number | null {
  if (followupsSent >= MAX_FOLLOWUPS) return null;
  if (followupsSent <= 0) return sentAt + 4 * DAY_MS;
  return sentAt + 8 * DAY_MS;
}

export function canSendNew(sentToday: number): boolean {
  return sentToday < NEW_EMAILS_PER_DAY;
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
