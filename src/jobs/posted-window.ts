/**
 * "today", "latest", "last 24 hours", "this week": a posted-date window for one search.
 * The window is rolling (now minus the span), so it does not depend on the student's timezone.
 */
export interface PostedWindow {
  /** Rolling span in hours. */
  hours: number;
  /** "in the last 24 hours", shown in the reply. */
  label: string;
}

const HOUR = 60 * 60 * 1000;

const UNIT_HOURS: Record<string, number> = {
  hour: 1,
  hours: 1,
  hr: 1,
  hrs: 1,
  h: 1,
  day: 24,
  days: 24,
  week: 24 * 7,
  weeks: 24 * 7,
  month: 24 * 30,
  months: 24 * 30,
};

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  ten: 10,
  fourteen: 14,
  thirty: 30,
};

interface Rule {
  pattern: RegExp;
  window: (match: RegExpMatchArray) => PostedWindow | null;
}

const DAY: PostedWindow = { hours: 24, label: "in the last 24 hours" };
const WEEK: PostedWindow = { hours: 24 * 7, label: "in the last 7 days" };

const RULES: readonly Rule[] = [
  {
    // "last 24 hours", "past 3 days", "posted in the last two weeks", "within 48 hrs"
    pattern: /\b(?:(?:posted|added|listed|published)\s+)?(?:in\s+the\s+|within\s+(?:the\s+)?|from\s+the\s+|over\s+the\s+)?(?:last|past|within)\s+(\d{1,3}|an?|one|two|three|four|five|six|seven|ten|fourteen|thirty)\s+(hours?|hrs?|h|days?|weeks?|months?)\b/giu,
    window: (match) => spanWindow(match[1] ?? "", match[2] ?? ""),
  },
  {
    // "past day", "last week", "past month"
    pattern: /\b(?:(?:posted|added|listed|published)\s+)?(?:in\s+the\s+|within\s+the\s+|from\s+the\s+)?(?:last|past)\s+(day|week|month)\b/giu,
    window: (match) => spanWindow("1", match[1] ?? ""),
  },
  {
    // "this week", "posted this week"
    pattern: /\b(?:(?:posted|added|listed|published)\s+)?this\s+week(?:'s)?\b/giu,
    window: () => WEEK,
  },
  {
    // "this month"
    pattern: /\b(?:(?:posted|added|listed|published)\s+)?this\s+month(?:'s)?\b/giu,
    window: () => ({ hours: 24 * 30, label: "in the last 30 days" }),
  },
  {
    // "since yesterday", "yesterday's jobs"
    pattern: /\b(?:(?:posted|added|listed|published)\s+)?(?:since\s+)?yesterday(?:'s|s)?\b/giu,
    window: () => ({ hours: 48, label: "since yesterday" }),
  },
  {
    // "today", "today's jobs", "posted today", "for today", "just posted", "latest", "newest", "most recent", "recently posted"
    pattern: /\b(?:(?:posted|added|listed|published|for|from)\s+)?(?:today(?:'s|s|’s)?|just\s+posted|brand[-\s]new|(?:the\s+)?(?:latest|newest|freshest)|(?:the\s+)?most\s+recent(?:ly\s+posted)?|recently\s+posted|posted\s+recently)\b/giu,
    window: () => DAY,
  },
];

function spanWindow(count: string, unit: string): PostedWindow | null {
  const amount = /^\d+$/.test(count) ? Number(count) : (NUMBER_WORDS[count.toLowerCase()] ?? NaN);
  const per = UNIT_HOURS[unit.toLowerCase()];
  if (!Number.isFinite(amount) || amount <= 0 || !per) return null;
  const hours = Math.min(amount * per, 24 * 90);
  return { hours, label: `in the last ${spanLabel(amount, unit.toLowerCase())}` };
}

function spanLabel(amount: number, unit: string): string {
  const base = unit.startsWith("h") ? "hour" : unit.startsWith("d") ? "day" : unit.startsWith("w") ? "week" : "month";
  if (amount === 1) return base === "hour" ? "hour" : base;
  return `${amount} ${base}s`;
}

export interface PostedMatch {
  window: PostedWindow;
  /** Every phrase that set it, so the slot parser can take them out of the sentence. */
  texts: string[];
}

/** The first date-window phrase in a message. Null when the student named none. */
export function parsePostedWindow(text: string): PostedMatch | null {
  for (const rule of RULES) {
    const matches = [...text.matchAll(rule.pattern)];
    for (const match of matches) {
      const window = rule.window(match);
      if (window) return { window, texts: matches.map((item) => item[0]) };
    }
  }
  return null;
}

/** Earliest posted time inside the window. */
export function windowStart(window: PostedWindow, now: number): number {
  return now - window.hours * HOUR;
}

export function storedPostedWindow(value: unknown): PostedWindow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<PostedWindow>;
  if (typeof row.hours !== "number" || !Number.isFinite(row.hours) || row.hours <= 0 || row.hours > 24 * 90) return null;
  if (typeof row.label !== "string" || !row.label.trim()) return null;
  return { hours: row.hours, label: row.label.slice(0, 40) };
}

export interface PostedSplit<T> {
  /** Posted inside the window, newest first. */
  inWindow: T[];
  /** Dated but older than the window, newest first. */
  older: T[];
  /** No known posted date. */
  undated: T[];
}

/** Splits hits by a known posted date. A missing date never counts as inside the window. */
export function splitByPosted<T>(items: readonly T[], window: PostedWindow, now: number, postedOf: (item: T) => number | null): PostedSplit<T> {
  const since = windowStart(window, now);
  const inWindow: T[] = [];
  const older: T[] = [];
  const undated: T[] = [];
  for (const item of items) {
    const posted = postedOf(item);
    if (posted === null || !Number.isFinite(posted)) undated.push(item);
    else if (posted >= since && posted <= now + HOUR) inWindow.push(item);
    else older.push(item);
  }
  const newest = (left: T, right: T) => (postedOf(right) ?? 0) - (postedOf(left) ?? 0);
  return { inWindow: inWindow.sort(newest), older: older.sort(newest), undated };
}

/** Newest first; undated rows keep their order after every dated one. */
export function newestFirst<T>(items: readonly T[], postedOf: (item: T) => number | null): T[] {
  return items
    .map((item, index) => ({ item, index, posted: postedOf(item) }))
    .sort((left, right) => {
      if (left.posted !== null && right.posted !== null && left.posted !== right.posted) return right.posted - left.posted;
      if (left.posted === null && right.posted !== null) return 1;
      if (left.posted !== null && right.posted === null) return -1;
      return left.index - right.index;
    })
    .map((entry) => entry.item);
}
