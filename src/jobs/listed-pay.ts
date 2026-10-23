import type { PayPeriod } from "./pay.js";

/**
 * Pay a posting lists, as one short label: "₦300k–₦450k/month", "$25/hr", "$192k–$216k".
 * Structured source fields come first; posting text is read only when it plainly states pay.
 * Nothing here estimates pay. No listed pay gives "".
 */

const MARKS: Record<string, string> = {
  GBP: "£",
  USD: "$",
  EUR: "€",
  NGN: "₦",
  INR: "₹",
  JPY: "¥",
  KES: "KES ",
  GHS: "GHS ",
  ZAR: "R",
  CAD: "CA$",
  AUD: "A$",
  SGD: "S$",
  CHF: "CHF ",
};

const SYMBOL_CODES: Record<string, string> = {
  "£": "GBP",
  $: "USD",
  "€": "EUR",
  "₦": "NGN",
  "₹": "INR",
};

const WORD_CODES: Record<string, string> = {
  gbp: "GBP",
  usd: "USD",
  eur: "EUR",
  ngn: "NGN",
  naira: "NGN",
  inr: "INR",
  kes: "KES",
  ksh: "KES",
  ghs: "GHS",
  zar: "ZAR",
  cad: "CAD",
  aud: "AUD",
  sgd: "SGD",
  chf: "CHF",
};

const PERIOD_SUFFIX: Record<PayPeriod, string> = {
  year: "/year",
  month: "/month",
  week: "/week",
  day: "/day",
  hour: "/hr",
};

export interface PayRange {
  min: number | null;
  max: number | null;
  currency: string;
  period: PayPeriod | null;
}

function compact(amount: number): string {
  if (amount >= 1_000_000) return `${trim(amount / 1_000_000)}m`;
  if (amount >= 10_000 || (amount >= 1_000 && amount % 100 === 0)) return `${trim(amount / 1_000)}k`;
  return trim(amount);
}

function trim(value: number): string {
  const fixed = value >= 100 ? value.toFixed(0) : value.toFixed(value % 1 === 0 ? 0 : value >= 10 ? 1 : 2);
  return fixed.replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}

/** "₦300k–₦450k/month". Empty when neither end is a positive amount or the currency is unknown. */
export function formatPayRange(range: PayRange): string {
  const code = range.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return "";
  const mark = MARKS[code] ?? `${code} `;
  const low = range.min !== null && Number.isFinite(range.min) && range.min > 0 ? range.min : null;
  const high = range.max !== null && Number.isFinite(range.max) && range.max > 0 ? range.max : null;
  if (low === null && high === null) return "";
  const suffix = range.period ? PERIOD_SUFFIX[range.period] : "";
  if (low !== null && high !== null && high > low) return `${mark}${compact(low)}–${mark}${compact(high)}${suffix}`;
  if (low !== null && high !== null) return `${mark}${compact(low)}${suffix}`;
  if (low !== null) return `From ${mark}${compact(low)}${suffix}`;
  return `Up to ${mark}${compact(high ?? 0)}${suffix}`;
}

/** Interval words from ATS fields: "1 YEAR", "per-hour-wage", "hourly", "MONTHLY". */
export function periodWord(value: unknown): PayPeriod | null {
  if (typeof value !== "string") return null;
  const text = value.toLowerCase();
  if (/hour|hourly|\bhr\b/.test(text)) return "hour";
  if (/month/.test(text)) return "month";
  if (/week/.test(text)) return "week";
  if (/\bday\b|daily/.test(text)) return "day";
  if (/year|annual|annum|yearly/.test(text)) return "year";
  return null;
}

/** Greenhouse `pay_input_ranges` (cents). The period is set only when the range title says it. */
export function greenhousePay(value: unknown): string {
  if (!Array.isArray(value)) return "";
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const min = typeof row.min_cents === "number" ? row.min_cents / 100 : null;
    const max = typeof row.max_cents === "number" ? row.max_cents / 100 : null;
    const currency = typeof row.currency_type === "string" ? row.currency_type : "";
    const label = formatPayRange({ min, max, currency, period: periodWord(row.title) });
    if (label) return label;
  }
  return "";
}

/** Lever `salaryRange` {min, max, currency, interval}. */
export function leverPay(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as Record<string, unknown>;
  return formatPayRange({
    min: typeof row.min === "number" ? row.min : null,
    max: typeof row.max === "number" ? row.max : null,
    currency: typeof row.currency === "string" ? row.currency : "",
    period: periodWord(row.interval),
  });
}

/** Ashby `compensation` from `includeCompensation=true`. Only the salary or hourly component. */
export function ashbyPay(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as Record<string, unknown>;
  const parts = Array.isArray(row.summaryComponents) ? row.summaryComponents : [];
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const item = part as Record<string, unknown>;
    if (typeof item.compensationType !== "string" || !/salary|hourly|stipend|wage/i.test(item.compensationType)) continue;
    const label = formatPayRange({
      min: typeof item.minValue === "number" ? item.minValue : null,
      max: typeof item.maxValue === "number" ? item.maxValue : null,
      currency: typeof item.currencyCode === "string" ? item.currencyCode : "",
      period: periodWord(item.interval),
    });
    if (label) return label;
  }
  return "";
}

/** schema.org `baseSalary` (MonetaryAmount with a QuantitativeValue). */
export function schemaPay(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as Record<string, unknown>;
  const currency = typeof row.currency === "string" ? row.currency : "";
  const inner = row.value;
  if (typeof inner === "number") return formatPayRange({ min: inner, max: null, currency, period: null }).replace(/^From /, "");
  if (!inner || typeof inner !== "object") return "";
  const amount = inner as Record<string, unknown>;
  const num = (field: unknown) => (typeof field === "number" ? field : typeof field === "string" && /^\d+(?:\.\d+)?$/.test(field) ? Number(field) : null);
  const exact = num(amount.value);
  const min = num(amount.minValue) ?? exact;
  const max = num(amount.maxValue) ?? exact;
  return formatPayRange({ min, max, currency, period: periodWord(amount.unitText) });
}

/** RemoteOK lists `salary_min`/`salary_max` in USD per year; zero means not listed. */
export function remoteOkPay(min: unknown, max: unknown): string {
  const low = typeof min === "number" && min > 0 ? min : null;
  const high = typeof max === "number" && max > 0 ? max : null;
  return formatPayRange({ min: low, max: high, currency: "USD", period: "year" });
}

/** A free-text pay field from the source, such as Remotive's `salary`. Parsed when it can be, else kept short as written. */
export function sourcePayText(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || !/\d/.test(text) || /^(?:n\/?a|none|competitive|negotiable|tbd|doe)$/i.test(text)) return "";
  const parsed = payFromText(text, true);
  if (parsed) return parsed;
  return text.length <= 40 ? text : "";
}

const SYMBOL = "[£$€₦₹]";
const CODE = "(?:usd|gbp|eur|ngn|naira|inr|kes|ksh|ghs|zar|cad|aud|sgd|chf)";
const AMOUNT = "(\\d{1,3}(?:[,\\s]\\d{3})+|\\d+(?:\\.\\d+)?)\\s?(k|m|million)?";
const PERIOD_TEXT =
  "(?:\\s*(?:/|per|a|an|each)\\s*(hour|hr|month|mo|week|wk|day|year|yr|annum)\\b|\\s+(hourly|monthly|weekly|daily|annually|yearly|per\\s+annum|p\\.?a\\.?))?";
const SIDE = `(?:(${SYMBOL})\\s?|(${CODE})\\s?)?${AMOUNT}(?:\\s?(${CODE})\\b)?`;
const PAY_PATTERN = new RegExp(`${SIDE}(?:\\s*(?:-|–|—|to)\\s*${SIDE})?${PERIOD_TEXT}`, "giu");
const CONTEXT = /\b(?:salary|salaries|pay|paid|compensation|stipend|wage|wages|remuneration|base|ote|earn|earning|rate|allowance|gross|net)\b/i;
const NOT_PAY = /^\s*(?:\+|%|in\s+(?:funding|revenue|arr|assets|sales)|funding|raised|series|valuation|users|customers|revenue|arr|of\s+(?:funding|revenue|assets)|aum|seed|million\s+(?:users|people|customers)|transactions|merchants|businesses)/i;

/**
 * Pay a posting's own text states, such as "Stipend: ₦150,000 monthly" or "$25 - $30 per hour".
 * A figure needs a currency and either a pay word just before it or a pay period after it.
 * `loose` skips the pay-word check for a field that is already about pay.
 */
export function payFromText(text: string, loose = false): string {
  const flat = text.replace(/\s+/g, " ");
  for (const match of flat.matchAll(PAY_PATTERN)) {
    const index = match.index ?? 0;
    const [, sym1, code1, num1, mult1, codeAfter1, sym2, code2, num2, mult2, codeAfter2, period1, period2] = match;
    const currency = currencyOf(sym1 ?? sym2, code1 ?? codeAfter1 ?? code2 ?? codeAfter2);
    if (!currency || !num1) continue;
    const after = flat.slice(index + match[0].length, index + match[0].length + 30);
    if (NOT_PAY.test(after)) continue;
    const period = textPeriod(period1 ?? period2);
    const before = flat.slice(Math.max(0, index - 60), index);
    if (!loose && !period && !CONTEXT.test(before)) continue;
    const small = (digits: string) => Number(digits.replace(/[,\s]/g, "")) < 1000;
    const low = amountOf(num1, mult1 ?? (mult2 && num2 && small(num1) ? mult2 : undefined));
    const high = num2 ? amountOf(num2, mult2 ?? (mult1 && small(num2) ? mult1 : undefined)) : null;
    if (low === null) continue;
    if (high !== null && high < low) continue;
    const label = formatPayRange({ min: low, max: high ?? low, currency, period });
    if (label) return label;
  }
  return "";
}

function currencyOf(symbol: string | undefined, code: string | undefined): string | null {
  if (symbol) return SYMBOL_CODES[symbol] ?? null;
  if (code) return WORD_CODES[code.toLowerCase()] ?? null;
  return null;
}

function amountOf(digits: string | undefined, suffix: string | undefined): number | null {
  if (!digits) return null;
  const value = Number(digits.replace(/[,\s]/g, ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  const mult = suffix?.toLowerCase();
  if (mult === "k") return value * 1_000;
  if (mult === "m" || mult === "million") return value * 1_000_000;
  return value;
}

function textPeriod(word: string | undefined): PayPeriod | null {
  if (!word) return null;
  const key = word.toLowerCase().replace(/\s+/g, " ");
  if (["hour", "hr", "hourly"].includes(key)) return "hour";
  if (["month", "mo", "monthly"].includes(key)) return "month";
  if (["week", "wk", "weekly"].includes(key)) return "week";
  if (["day", "daily"].includes(key)) return "day";
  if (["year", "yr", "annum", "annually", "yearly", "per annum", "p.a.", "pa", "p.a", "pa."].includes(key)) return "year";
  return null;
}
