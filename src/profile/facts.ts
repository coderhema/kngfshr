/**
 * Which application-form answers are worth keeping on the profile and reusing on the next form.
 * Job-specific essays, consents, secrets, and sensitive demographic questions are never kept.
 */
import { fitAnswer } from "../jobs/missing-answers.js";
import type { NeededField } from "../jobs/form.js";
import type { Profile } from "../types.js";
import { isSecretLabel, type ProfileFieldKey } from "./fields.js";

const ESSAY =
  /\b(?:why|describe|tell us|tell me|explain|cover letter|motivation|motivates|about yourself|what (?:interests|excites|attracts|draws)|how would you|essay|additional (?:info|information|comments)|anything else|walk us|share an example|example of a time|in your own words)\b/i;
const JOB_SPECIFIC = /\b(?:this (?:role|position|job|opportunity|program(?:me)?|company)|our (?:company|team|mission|product)|join us|work (?:here|with us)|referr(?:ed|er) by)\b/i;
const CONSENT = /\b(?:i agree|agree to|consent|privacy|terms|gdpr|acknowledge|certify|confirm that|declare|accurate|truthful|signature|sign here)\b/i;
/** Special-category or high-risk data: answered per form, never stored for reuse. */
const SENSITIVE = /\b(?:ethnic|race\b|racial|religio|disab|veteran|criminal|convict|health|medical|sexual orientation|date of birth|birth ?date|dob\b|age\b|how old|marital|national id|passport number)/i;

export type AnswerTarget = { kind: "field"; key: ProfileFieldKey } | { kind: "fact"; key: string; label: string };

const FIELD_TARGETS: Array<[RegExp, ProfileFieldKey]> = [
  [/\blinked ?in\b/i, "linkedin"],
  [/\bgit ?hub\b/i, "github"],
  [/\b(?:portfolio|personal (?:website|site)|website url)\b/i, "portfolio"],
  [/\b(?:salary|compensation|pay expectation|expected pay|desired pay|stipend expectation)\b/i, "pay"],
  [/\b(?:start date|earliest start|when can you start|available to start|availability)\b/i, "availability"],
  [/\b(?:languages? (?:you )?speak|languages?)\b/i, "languages"],
];

const FACT_TARGETS: Array<[RegExp, string, string]> = [
  [/\b(?:hear about|hear of|find out about|learn about|how did you find)\b/i, "heard_about", "How did you hear about us"],
  [/\bpronouns?\b/i, "pronouns", "Pronouns"],
  [/\bgender\b/i, "gender", "Gender"],
  [/\byears? of (?:professional |relevant |work )?experience\b/i, "years_experience", "Years of experience"],
  [/\bnotice period\b/i, "notice_period", "Notice period"],
  [/\b(?:willing to relocate|relocat)/i, "relocate", "Willing to relocate"],
  [/\b(?:require|need|will you (?:now or in the future )?require)\b.*\bsponsor/i, "needs_sponsorship", "Needs visa sponsorship"],
  [/\btwitter|\bx handle\b/i, "x_profile", "X / Twitter"],
];

export function factKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/\*+/g, "")
    .replace(/\b(?:please|kindly|optional|required)\b/g, " ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
}

/** Null when the answer should not be kept. */
export function answerTarget(label: string): AnswerTarget | null {
  const clean = label.trim();
  if (!clean || clean.length > 160) return null;
  if (isSecretLabel(clean) || SENSITIVE.test(clean) || CONSENT.test(clean)) return null;
  for (const [pattern, key] of FIELD_TARGETS) if (pattern.test(clean)) return { kind: "field", key };
  for (const [pattern, key, name] of FACT_TARGETS) if (pattern.test(clean)) return { kind: "fact", key, label: name };
  if (ESSAY.test(clean) || JOB_SPECIFIC.test(clean)) return null;
  // Other short questions ("Preferred first name", "Current year of study") are kept under their own wording.
  const key = factKey(clean);
  if (!key || clean.split(/\s+/).length > 12) return null;
  return { kind: "fact", key, label: clean.replace(/\s*\*+\s*$/, "") };
}

/** A short reusable answer, not an essay or a URL to something job-specific. */
export function reusableValue(value: string): boolean {
  const clean = value.trim();
  if (!clean || clean.length > 150) return false;
  if ((clean.match(/[.!?](?:\s|$)/g) ?? []).length > 2) return false;
  if (/^(?:skip|n\/?a|none|-)$/i.test(clean)) return false;
  return true;
}

export interface KeptAnswer {
  target: AnswerTarget;
  value: string;
}

export function reusableAnswers(extras: Readonly<Record<string, string>>): KeptAnswer[] {
  const kept: KeptAnswer[] = [];
  for (const [label, value] of Object.entries(extras)) {
    if (typeof value !== "string" || !reusableValue(value)) continue;
    const target = answerTarget(label);
    if (target) kept.push({ target, value: value.trim() });
  }
  return kept;
}

export function profileFieldText(profile: Profile | null, key: ProfileFieldKey): string {
  if (!profile) return "";
  switch (key) {
    case "linkedin":
      return profile.linkedin ?? "";
    case "github":
      return profile.github ?? "";
    case "portfolio":
      return profile.portfolio ?? "";
    case "pay":
      return profile.payExpectation ?? "";
    case "availability":
      return profile.availability ?? "";
    case "languages":
      return profile.languages ?? "";
    default:
      return "";
  }
}

/**
 * Answers for this form's extra questions from the saved profile and facts. A question with choices is
 * filled only when the saved answer matches one of them, so nothing is invented. The student still
 * sees every value in the approval screenshot.
 */
export function prefillExtras(
  fields: readonly NeededField[],
  profile: Profile | null,
  facts: ReadonlyArray<{ key: string; value: string }>,
): Record<string, string> {
  const filled: Record<string, string> = {};
  for (const field of fields) {
    if (field.key !== "other") continue;
    const target = answerTarget(field.label);
    if (!target) continue;
    const saved =
      target.kind === "field" ? profileFieldText(profile, target.key) : (facts.find((fact) => fact.key === target.key)?.value ?? "");
    if (!saved.trim()) continue;
    const options = field.options ?? [];
    const fitted = fitAnswer(field.label, saved, options);
    if (!fitted) continue;
    if (options.length > 0 && !options.includes(fitted)) continue;
    filled[field.label] = fitted.slice(0, 500);
  }
  return filled;
}
