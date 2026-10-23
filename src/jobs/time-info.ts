/**
 * The time facts at the start of a result: "Posted 2 min ago", "Posted 3 days ago · Deadline Oct 31 (8 days left)".
 * Only dates the source gave. A missing posted date says so instead of guessing.
 */
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const POSTED_UNKNOWN = "Posted date unknown";

function shortDate(at: number, now: number): string {
  const date = new Date(at);
  const month = SHORT_MONTHS[date.getUTCMonth()] ?? "";
  const sameYear = date.getUTCFullYear() === new Date(now).getUTCFullYear();
  return sameYear ? `${month} ${date.getUTCDate()}` : `${month} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

/** A date-only source stores UTC midnight; showing "17 hours ago" for it would claim a time it never gave. */
function dateOnly(at: number): boolean {
  return at % DAY === 0;
}

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** "Posted 2 min ago", "Posted 3 hours ago", "Posted yesterday", "Posted 3 days ago", "Posted Aug 4". */
export function postedAgo(postedAt: number | null, now: number): string {
  if (postedAt === null || !Number.isFinite(postedAt)) return POSTED_UNKNOWN;
  const diff = now - postedAt;
  if (diff < -HOUR) return `Posted ${shortDate(postedAt, now)}`;
  if (dateOnly(postedAt)) {
    const days = Math.floor((Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate()) - postedAt) / DAY);
    if (days <= 0) return "Posted today";
    if (days === 1) return "Posted yesterday";
    if (days < 14) return `Posted ${days} days ago`;
    if (days < 60) return `Posted ${plural(Math.round(days / 7), "week")} ago`;
    return `Posted ${shortDate(postedAt, now)}`;
  }
  if (diff < MINUTE) return "Posted just now";
  if (diff < HOUR) return `Posted ${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return `Posted ${plural(Math.floor(diff / HOUR), "hour")} ago`;
  const days = Math.floor(diff / DAY);
  if (days === 1) return "Posted yesterday";
  if (days < 14) return `Posted ${days} days ago`;
  if (days < 60) return `Posted ${plural(Math.round(days / 7), "week")} ago`;
  return `Posted ${shortDate(postedAt, now)}`;
}

/** Saved listing deadlines are YYYY-MM-DD text. */
export function deadlineAt(deadline: string): number | null {
  const match = deadline.trim().match(/^(20\d{2})-(\d{2})-(\d{2})$/);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** "Deadline Oct 31 (8 days left)", "Deadline Oct 23 (closes today)". Raw text when it is not a date. */
export function deadlineLabel(deadline: string, now: number): string {
  const text = deadline.trim();
  if (!text) return "";
  const at = deadlineAt(text);
  if (at === null) return `Deadline ${text}`;
  const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const days = Math.round((at - today) / DAY);
  const when = shortDate(at, now);
  if (days < 0) return `Deadline ${when} (closed)`;
  if (days === 0) return `Deadline ${when} (closes today)`;
  if (days <= 60) return `Deadline ${when} (${plural(days, "day")} left)`;
  return `Deadline ${when}`;
}

/** The line that leads each result. */
export function timeInfo(listing: { postedAt: number | null; deadline: string }, now: number): string {
  return [postedAgo(listing.postedAt, now), deadlineLabel(listing.deadline, now)].filter(Boolean).join(" · ");
}
