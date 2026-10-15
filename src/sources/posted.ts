const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type RelativeUnit = "hour" | "day" | "week" | "month" | "year";

const EARLIEST = Date.UTC(1990, 0, 1);
const LATEST = Date.UTC(2100, 0, 1);

/**
 * Epoch milliseconds for a date the source actually provided.
 * Empty, garbage, and unrelated sentences stay null. Nothing here defaults to now.
 */
export function parsePostedAt(value: unknown, now = Date.now()): number | null {
  if (typeof value === "number") return epochFromNumber(value);
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  if (/^\d{10,13}$/.test(text)) return epochFromNumber(Number(text));
  return matchIso(text) ?? matchNamed(text) ?? matchRelative(text, now);
}

/** A board line that is itself a posted date, not a sentence that merely mentions one. */
export function postedFromLine(line: string, now = Date.now()): number | null {
  const text = line.trim();
  if (!text || text.length > 80) return null;
  if (/^(?:posted|published)\b/i.test(text)) return parsePostedAt(text, now);
  if (/^(?:today|yesterday|(?:an?|\d+)\s+(?:hour|day|week|month|year)s?\s+ago|20\d{2}-\d{2}-\d{2})$/i.test(text)) {
    return parsePostedAt(text, now);
  }
  return null;
}

/** The posted phrase inside a snippet or a page window. Empty when the page did not say. */
export function postedPhrase(text: string): string {
  const value = text.replace(/\s+/g, " ").trim();
  if (!value) return "";
  const labeled = value.match(
    /\b(?:posted|published)\s*:?\s+(?:on\s+)?(?:today|yesterday|(?:an?|\d+)\s+(?:hour|day|week|month|year)s?\s+ago|\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s+20\d{2}|[A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?,?\s+20\d{2}|20\d{2}-\d{2}-\d{2})/i,
  );
  if (labeled?.[0]) return labeled[0];
  if (
    value.length <= 40 &&
    /^(?:today|yesterday|(?:an?|\d+)\s+(?:hour|day|week|month|year)s?\s+ago)$/i.test(value)
  ) {
    return value;
  }
  return "";
}

/** `Posted 3 days ago (Oct 11)`, or `Posted: unknown` when the source had no date. */
export function formatPostedLabel(postedAt: number | null, now: number): string {
  if (postedAt === null || !Number.isFinite(postedAt)) return "Posted: unknown";
  const posted = new Date(postedAt);
  const day = Date.UTC(posted.getUTCFullYear(), posted.getUTCMonth(), posted.getUTCDate());
  const today = utcDay(now);
  const diffDays = Math.round((today - day) / 86_400_000);
  const sameYear = posted.getUTCFullYear() === new Date(now).getUTCFullYear();
  const month = SHORT_MONTHS[posted.getUTCMonth()] ?? "";
  const date = sameYear
    ? `${month} ${posted.getUTCDate()}`
    : `${month} ${posted.getUTCDate()}, ${posted.getUTCFullYear()}`;
  if (diffDays < 0) return `Posted ${date}`;
  if (diffDays === 0) return `Posted today (${date})`;
  if (diffDays === 1) return `Posted yesterday (${date})`;
  if (diffDays < 14) return `Posted ${diffDays} days ago (${date})`;
  if (diffDays < 60) {
    const weeks = Math.max(1, Math.round(diffDays / 7));
    return `Posted ${weeks} ${weeks === 1 ? "week" : "weeks"} ago (${date})`;
  }
  if (diffDays < 365) {
    const months = Math.max(1, Math.round(diffDays / 30));
    return `Posted ${months} ${months === 1 ? "month" : "months"} ago (${date})`;
  }
  const years = Math.max(1, Math.round(diffDays / 365));
  return `Posted ${years} ${years === 1 ? "year" : "years"} ago (${date})`;
}

/** First real sentence from a description. Boilerplate and a copy of the title are dropped. */
export function oneLineSummary(description: string, title = ""): string {
  const text = description
    .replace(/<[^>]+>/g, " ")
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  const titleKey = title.replace(/\s+/g, " ").trim().toLowerCase();
  const sentences = text.split(/(?<=[.!?])\s+/);
  for (const sentence of sentences) {
    const line = sentence.replace(/[.!?]+$/, "").trim();
    if (line.length < 12) continue;
    if (isBoilerplate(line)) continue;
    if (titleKey && line.toLowerCase() === titleKey) continue;
    return clipLine(line);
  }
  return "";
}

/** Sort comparator: fresher timestamps first. Null sorts after every known date. */
export function fresherFirst(left: number | null, right: number | null): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (left === right) return 0;
  return right - left;
}

function epochFromNumber(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const ms = value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  if (ms < EARLIEST || ms > LATEST) return null;
  return ms;
}

function matchIso(text: string): number | null {
  const match = text.match(
    /\b(20\d{2})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/,
  );
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (match[4]) {
    const parsed = Date.parse(match[0]);
    if (!Number.isFinite(parsed)) return null;
    return parsed;
  }
  return Date.UTC(year, month - 1, day);
}

function matchNamed(text: string): number | null {
  const monthName = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
  const dmy = text.match(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(${monthName})\s+(20\d{2})\b`, "i"));
  if (dmy?.[1] && dmy[2] && dmy[3]) return namedEpoch(Number(dmy[3]), dmy[2], Number(dmy[1]));
  const mdy = text.match(new RegExp(String.raw`\b(${monthName})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b`, "i"));
  if (mdy?.[1] && mdy[2] && mdy[3]) return namedEpoch(Number(mdy[3]), mdy[1], Number(mdy[2]));
  return null;
}

function namedEpoch(year: number, monthName: string, day: number): number | null {
  const month = MONTHS[monthName.toLowerCase()];
  if (month === undefined || day < 1 || day > 31) return null;
  return Date.UTC(year, month, day);
}

function matchRelative(text: string, now: number): number | null {
  const value = text.replace(/\s+/g, " ").trim();
  const labeled = value.match(
    /\b(?:posted|published)\s*:?\s+(?:on\s+)?(today|yesterday|(?:an?|\d+)\s+(?:hour|day|week|month|year)s?\s+ago)\b/i,
  );
  if (labeled?.[1]) return relativeAmount(labeled[1], now);
  if (value.length > 60) return null;
  const bare = value.match(/^(?:posted|published)?\s*(today|yesterday|(?:an?|\d+)\s+(?:hour|day|week|month|year)s?\s+ago)$/i);
  if (!bare?.[1]) return null;
  return relativeAmount(bare[1], now);
}

function relativeAmount(phrase: string, now: number): number | null {
  const value = phrase.toLowerCase().trim();
  if (value === "today") return utcDay(now);
  if (value === "yesterday") return addUtcDays(now, -1);
  const match = value.match(/^(an?|\d+)\s+(hour|day|week|month|year)s?\s+ago$/);
  if (!match?.[1] || !match[2]) return null;
  const unit = asUnit(match[2]);
  if (!unit) return null;
  const count = match[1] === "a" || match[1] === "an" ? 1 : Number(match[1]);
  if (!Number.isFinite(count) || count < 0 || count > 5000) return null;
  switch (unit) {
    case "hour":
      return now - count * 3_600_000;
    case "day":
      return addUtcDays(now, -count);
    case "week":
      return addUtcDays(now, -count * 7);
    case "month":
      return addUtcMonths(now, -count);
    case "year":
      return addUtcYears(now, -count);
    default: {
      const neverUnit: never = unit;
      return neverUnit;
    }
  }
}

function asUnit(value: string): RelativeUnit | null {
  switch (value) {
    case "hour":
    case "day":
    case "week":
    case "month":
    case "year":
      return value;
    default:
      return null;
  }
}

function utcDay(ms: number): number {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function addUtcDays(ms: number, days: number): number {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days);
}

function addUtcMonths(ms: number, months: number): number {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, date.getUTCDate());
}

function addUtcYears(ms: number, years: number): number {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear() + years, date.getUTCMonth(), date.getUTCDate());
}

function isBoilerplate(line: string): boolean {
  return /^(?:entry-level|open to international applicants|bachelor degree|apply today(?: in [a-z ]+)?)$/i.test(line);
}

function clipLine(line: string): string {
  if (line.length <= 120) return line;
  const cut = line.slice(0, 117);
  const space = cut.lastIndexOf(" ");
  const kept = (space > 60 ? cut.slice(0, space) : cut).trim();
  return `${kept}…`;
}
