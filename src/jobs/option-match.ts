/**
 * Matching a typed answer against a long list of a form's real options (country lists with
 * dial codes, universities, and so on). WhatsApp polls take at most 12 options, so a long list
 * is asked as text and the reply is matched here.
 */

/** Poll limit. Longer lists are asked as text. */
export const LONG_OPTION_LIST = 12;

const ALIASES: Record<string, string> = {
  uk: "united kingdom",
  "u.k": "united kingdom",
  britain: "united kingdom",
  "great britain": "united kingdom",
  england: "united kingdom",
  usa: "united states",
  us: "united states",
  "u.s": "united states",
  "u.s.a": "united states",
  america: "united states",
  uae: "united arab emirates",
  naija: "nigeria",
  drc: "congo",
};

function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9+ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function words(text: string): string {
  return fold(text).replace(/\+?\d+/g, " ").replace(/\s+/g, " ").trim();
}

/** "+234", "234", "00234" -> "234". Empty when the text is not a dial code. */
function dialCode(text: string): string {
  const match = text.trim().match(/^(?:\+|00)?\s*(\d{1,4})$/);
  return match ? (match[1] ?? "") : "";
}

function optionDial(option: string): string {
  const match = option.match(/\+\s*(\d{1,4})\b/);
  return match ? (match[1] ?? "") : "";
}

/** "Other", "Other (please specify)" — a real option that takes any answer. */
export function isOtherOption(option: string): boolean {
  return /^other\b/i.test(option.trim());
}

/**
 * Every option that fits the answer, best first. Exact text, then the option's own words
 * ("Nigeria" -> "Nigeria +234", never "Niger +227"), then a dial code ("+234"), then options
 * that start with the answer, then options that contain it as a whole word.
 */
export function matchOptions(answer: string, options: readonly string[]): string[] {
  const raw = answer.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").replace(/[.!]+$/, "");
  if (!raw) return [];
  const real = options.filter((option) => option.trim() && !isOtherOption(option));
  const folded = fold(raw);
  const exact = real.filter((option) => fold(option) === folded);
  if (exact.length > 0) return exact;
  const dial = dialCode(raw);
  if (dial) return real.filter((option) => optionDial(option) === dial);
  const wanted = ALIASES[words(raw)] ?? words(raw);
  if (!wanted) return [];
  const sameWords = real.filter((option) => words(option) === wanted);
  if (sameWords.length > 0) return sameWords;
  // "Yes I am" or "No, I finish in June" against a one-word Yes/No option.
  const first = wanted.split(" ")[0] ?? "";
  if (first) {
    const leading = real.filter((option) => words(option) === first);
    if (leading.length === 1) return leading;
  }
  // "Nigeria +234" typed in full, or "Nigeria (+234)".
  const typedDial = optionDial(raw);
  if (typedDial) {
    const both = real.filter((option) => optionDial(option) === typedDial && words(option).includes(wanted));
    if (both.length > 0) return both;
  }
  if (wanted.length < 2) return [];
  const starts = real.filter((option) => words(option).startsWith(`${wanted} `) || words(option).startsWith(wanted));
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const whole = new RegExp(`(?:^| )${escaped}(?: |$)`);
  const contains = real.filter((option) => !starts.includes(option) && whole.test(words(option)));
  return [...starts, ...contains];
}

/** Dial code from a saved phone number: "+2348012345678" -> "234" when a listed option has it. */
export function dialFromPhone(phone: string, options: readonly string[]): string {
  const digits = phone.trim();
  if (!digits.startsWith("+")) return "";
  const codes = [...new Set(options.map(optionDial).filter(Boolean))].sort((left, right) => right.length - left.length);
  const number = digits.replace(/[^\d]/g, "");
  return codes.find((code) => number.startsWith(code)) ?? "";
}

/**
 * The option the student's saved profile points to, when exactly one fits: their country, or
 * the dial code of their saved phone number on a "Country +NNN" list. Empty when unsure.
 */
export function profileOption(
  label: string,
  options: readonly string[],
  profile: { phone?: string; basedCountry?: string; nationality?: string } | null,
): string {
  if (!profile || options.length === 0) return "";
  if (!/\b(country|nationality|citizenship|dial|code|location)\b/i.test(label)) return "";
  const nationality = /\b(nationality|citizenship)\b/i.test(label);
  const country = countryName((nationality ? profile.nationality : profile.basedCountry || profile.nationality) ?? "");
  if (country) {
    const hits = matchOptions(country, options);
    if (hits.length === 1) return hits[0] ?? "";
  }
  if (!nationality && profile.phone) {
    const dial = dialFromPhone(profile.phone, options);
    if (dial) {
      const hits = options.filter((option) => optionDial(option) === dial);
      if (hits.length === 1) return hits[0] ?? "";
      // +1 is shared by the US and Canada: only a saved country can decide.
      if (country) {
        const named = hits.filter((option) => matchOptions(country, [option]).length === 1);
        if (named.length === 1) return named[0] ?? "";
      }
    }
  }
  return "";
}

/** "NG" -> "Nigeria". Saved profile countries are ISO codes. */
export function countryName(value: string): string {
  const trimmed = value.trim();
  if (!/^[A-Za-z]{2}$/.test(trimmed)) return trimmed;
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(trimmed.toUpperCase()) ?? trimmed;
  } catch {
    return trimmed;
  }
}
