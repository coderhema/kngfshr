import { assertNever } from "../assert-never.js";

export type Currency = "GBP" | "USD" | "EUR" | "NGN" | "INR" | "KES" | "GHS" | "ZAR" | "CAD" | "AUD";
export type PayPeriod = "year" | "month" | "week" | "day" | "hour";

/** Pay a student asked for. `strict` drops postings that state no pay; otherwise only stated pay below it is dropped. */
export interface PayAsk {
  amount: number;
  currency: Currency;
  period: PayPeriod | null;
  strict: boolean;
}

export interface StatedPay {
  amount: number;
  currency: Currency;
  period: PayPeriod | null;
}

const SYMBOLS: ReadonlyArray<[string, Currency]> = [
  ["£", "GBP"],
  ["$", "USD"],
  ["€", "EUR"],
  ["₦", "NGN"],
  ["₹", "INR"],
];

const CODES: Record<string, Currency> = {
  gbp: "GBP",
  pounds: "GBP",
  pound: "GBP",
  usd: "USD",
  dollars: "USD",
  dollar: "USD",
  eur: "EUR",
  euro: "EUR",
  euros: "EUR",
  ngn: "NGN",
  naira: "NGN",
  inr: "INR",
  rupees: "INR",
  kes: "KES",
  ksh: "KES",
  ghs: "GHS",
  cedis: "GHS",
  zar: "ZAR",
  rand: "ZAR",
  cad: "CAD",
  aud: "AUD",
};

const CODE_WORDS = Object.keys(CODES).join("|");
const SYMBOL_CLASS = "[£$€₦₹]";
const NUMBER = "(\\d[\\d,]*(?:\\.\\d+)?)(?:\\s?(k|m)(?![\\p{L}]))?";
const PERIOD = "(?:\\s*(?:\\/|per|a|an|p\\.?|par|al|por|pro|ao)\\s*(year|yr|annum|an|año|ano|jahr|month|mo|mth|mois|mes|monat|mês|week|wk|semaine|semana|woche|day|jour|día|dia|tag|hour|hr|h|heure|hora|stunde)\\b)?";
const FLOOR = "(?:(at\\s+least|minimum|min\\.?|no\\s+less\\s+than|over|above|from|more\\s+than|au\\s+moins|mínimo|minimo|al\\s+menos|mindestens|pelo\\s+menos)\\s+)?";

const BEFORE = new RegExp(`${FLOOR}(?:(${SYMBOL_CLASS})|\\b(${CODE_WORDS})\\s?)${NUMBER}${PERIOD}`, "giu");
const AFTER = new RegExp(`${FLOOR}\\b${NUMBER}\\s?(?:(${SYMBOL_CLASS})|(${CODE_WORDS})\\b)${PERIOD}`, "giu");
const INSIST = /\b(?:only|must\s+(?:pay|be\s+paid)|strictly|paid\s+only|has\s+to\s+pay|seulement|solo|nur|apenas)\b/iu;
const PAID_ONLY = /\bpaid\s+(?:roles?|jobs?|internships?)\s+only\b|\bonly\s+paid\b/iu;

export interface PayMatch {
  pay: PayAsk;
  /** The matched text, so the slot parser can take it out of the sentence. */
  text: string;
}

/** "£40k", "$5000/month", "₦500k a month", "at least 30k GBP". Null when they named no amount. */
export function parsePayAsk(text: string): PayMatch | null {
  const found = firstPay(text);
  if (!found) return null;
  const strict = INSIST.test(text) || PAID_ONLY.test(text);
  return { pay: { ...found.pay, strict }, text: found.text };
}

/** Pay a posting states in its own text. Null when it states none. */
export function statedPay(text: string): StatedPay | null {
  return firstPay(text)?.pay ?? null;
}

function firstPay(text: string): { pay: StatedPay; text: string } | null {
  const candidates: Array<{ index: number; text: string; pay: StatedPay }> = [];
  for (const match of text.matchAll(BEFORE)) {
    const currency = currencyOf(match[2], match[3]);
    const amount = amountOf(match[4], match[5]);
    if (!currency || amount === null) continue;
    candidates.push({ index: match.index ?? 0, text: match[0], pay: { amount, currency, period: periodOf(match[6]) } });
  }
  for (const match of text.matchAll(AFTER)) {
    const currency = currencyOf(match[4], match[5]);
    const amount = amountOf(match[2], match[3]);
    if (!currency || amount === null) continue;
    candidates.push({ index: match.index ?? 0, text: match[0], pay: { amount, currency, period: periodOf(match[6]) } });
  }
  candidates.sort((left, right) => left.index - right.index);
  const first = candidates[0];
  return first ? { pay: first.pay, text: first.text } : null;
}

function currencyOf(symbol: string | undefined, code: string | undefined): Currency | null {
  if (symbol) return SYMBOLS.find(([mark]) => mark === symbol)?.[1] ?? null;
  if (code) return CODES[code.toLowerCase()] ?? null;
  return null;
}

function amountOf(digits: string | undefined, suffix: string | undefined): number | null {
  if (!digits) return null;
  const value = Number(digits.replaceAll(",", ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  switch (suffix?.toLowerCase()) {
    case "k":
      return value * 1_000;
    case "m":
      return value * 1_000_000;
    default:
      return value;
  }
}

function periodOf(word: string | undefined): PayPeriod | null {
  if (!word) return null;
  const key = word.toLowerCase();
  if (["year", "yr", "annum", "an", "año", "ano", "jahr"].includes(key)) return "year";
  if (["month", "mo", "mth", "mois", "mes", "monat", "mês"].includes(key)) return "month";
  if (["week", "wk", "semaine", "semana", "woche"].includes(key)) return "week";
  if (["day", "jour", "día", "dia", "tag"].includes(key)) return "day";
  if (["hour", "hr", "h", "heure", "hora", "stunde"].includes(key)) return "hour";
  return null;
}

/** Yearly amount. When neither side named a period, both figures compare as written. */
function yearly(amount: number, period: PayPeriod | null): number {
  switch (period) {
    case "year":
      return amount;
    case "month":
      return amount * 12;
    case "week":
      return amount * 52;
    case "day":
      return amount * 260;
    case "hour":
      return amount * 2_080;
    case null:
      return amount;
    default:
      return assertNever(period);
  }
}

export type PayFit = "meets" | "below" | "unstated" | "other_currency";

/** How a posting's stated pay compares with what the student asked for. */
export function payFit(postingText: string, ask: PayAsk): PayFit {
  const stated = statedPay(postingText);
  if (!stated) return "unstated";
  if (stated.currency !== ask.currency) return "other_currency";
  const askPeriod = ask.period ?? stated.period;
  const statedPeriod = stated.period ?? ask.period;
  return yearly(stated.amount, statedPeriod) >= yearly(ask.amount, askPeriod) ? "meets" : "below";
}

/** Postings that state pay below the ask go. Unstated pay stays unless the student insisted. Stated, meeting pay ranks first. */
export function applyPayAsk<T>(items: readonly T[], ask: PayAsk | null | undefined, textOf: (item: T) => string): T[] {
  if (!ask) return [...items];
  const meets: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    const fit = payFit(textOf(item), ask);
    switch (fit) {
      case "meets":
        meets.push(item);
        break;
      case "below":
        break;
      case "unstated":
      case "other_currency":
        if (!ask.strict) rest.push(item);
        break;
      default:
        return assertNever(fit);
    }
  }
  return [...meets, ...rest];
}

const CURRENCY_MARK: Record<Currency, string> = {
  GBP: "£",
  USD: "$",
  EUR: "€",
  NGN: "₦",
  INR: "₹",
  KES: "KES ",
  GHS: "GHS ",
  ZAR: "R",
  CAD: "CA$",
  AUD: "A$",
};

export function storedPay(value: unknown): PayAsk | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<PayAsk>;
  if (typeof row.amount !== "number" || !Number.isFinite(row.amount) || row.amount <= 0) return null;
  const currency = Object.values(CODES).find((code) => code === row.currency);
  if (!currency) return null;
  const period = PERIODS.find((item) => item === row.period) ?? null;
  return { amount: row.amount, currency, period, strict: row.strict === true };
}

const PERIODS: readonly PayPeriod[] = ["year", "month", "week", "day", "hour"];

/** "£40k+/year" for the filter echo. */
export function payLabel(ask: PayAsk): string {
  const amount = ask.amount >= 1_000_000 && ask.amount % 100_000 === 0
    ? `${ask.amount / 1_000_000}m`
    : ask.amount >= 1_000 && ask.amount % 1_000 === 0
      ? `${ask.amount / 1_000}k`
      : String(ask.amount);
  const period = ask.period ? `/${ask.period}` : "";
  return `${CURRENCY_MARK[ask.currency]}${amount}+${period}${ask.strict ? " (pay listed)" : ""}`;
}
