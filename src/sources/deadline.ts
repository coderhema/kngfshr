/**
 * Closing dates the posting states: a structured `validThrough` or `application_deadline`,
 * or text such as "Apply by 31 October 2026" or "Closing date: Nov 5, 2026".
 * A date without a year is not guessed, so it stays null.
 */

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4,
  jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const YEAR = "(20\\d{2})";

const ISO = /\b(20\d{2})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?/;
const DAY_MONTH_YEAR = new RegExp(`\\b${DAY}\\s+(?:of\\s+)?${MONTH},?\\s+${YEAR}\\b`, "i");
const MONTH_DAY_YEAR = new RegExp(`\\b${MONTH}\\s+${DAY},?\\s+${YEAR}\\b`, "i");

function utcDate(year: number, month: number, day: number): number | null {
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const value = Date.UTC(year, month, day);
  const check = new Date(value);
  if (check.getUTCMonth() !== month) return null;
  return value;
}

/** Epoch ms (UTC midnight, or the exact time when an ISO timestamp carries one). Null when no full date. */
export function parseDeadlineDate(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const iso = text.match(ISO);
  if (iso?.[1] && iso[2] && iso[3]) {
    if (iso[4] && iso[7]) {
      const exact = Date.parse(iso[0]);
      if (Number.isFinite(exact)) return exact;
    }
    return utcDate(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  }
  const dmy = text.match(DAY_MONTH_YEAR);
  if (dmy?.[1] && dmy[2] && dmy[3]) {
    const month = MONTHS[dmy[2].toLowerCase().replace(/\.$/, "")];
    if (month !== undefined) return utcDate(Number(dmy[3]), month, Number(dmy[1]));
  }
  const mdy = text.match(MONTH_DAY_YEAR);
  if (mdy?.[1] && mdy[2] && mdy[3]) {
    const month = MONTHS[mdy[1].toLowerCase().replace(/\.$/, "")];
    if (month !== undefined) return utcDate(Number(mdy[3]), month, Number(mdy[2]));
  }
  return null;
}

const CUE =
  /\b(?:apply\s+(?:by|before|no\s+later\s+than)|application\s+deadline|deadline(?:\s+(?:to|for)\s+(?:apply|applications?))?|closing\s+date|applications?\s+(?:close|closes|are\s+due|due)(?:\s+on)?|closes\s+on|submission\s+deadline|last\s+date\s+to\s+apply)\s*(?:is|:|-|–)?\s*(?:on\s+)?/gi;

/** The date after a deadline cue in posting text, as YYYY-MM-DD. Empty when the text names none with a year. */
export function deadlineFromText(text: string): string {
  const flat = text.replace(/\s+/g, " ");
  for (const match of flat.matchAll(CUE)) {
    const start = (match.index ?? 0) + match[0].length;
    const window = flat.slice(start, start + 40).replace(/^(?:[A-Za-z]+day,?\s+)/, "");
    const at = parseDeadlineDate(window);
    if (at === null) continue;
    return new Date(at).toISOString().slice(0, 10);
  }
  return "";
}
