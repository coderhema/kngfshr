import { assertNever } from "../assert-never.js";
import { parseProfileFields } from "../commands/parse.js";
import type { Profile, ProfileDraft } from "../types.js";
import { fitAnswer, isOpenQuestion, isSkipAnswer, splitListAnswers } from "./missing-answers.js";

export const FORM_FIELD_KEYS = [
  "name",
  "email",
  "phone",
  "cv",
  "school",
  "course",
  "level",
  "graduation_year",
  "location",
  "skills",
] as const;

export type FormFieldKey = (typeof FORM_FIELD_KEYS)[number];

export type Blocker = "none" | "login" | "captcha" | "account";

export interface NeededField {
  key: FormFieldKey | "other";
  label: string;
  /** Choices the form offers, when known. An answer is fitted to the closest one. */
  options?: string[];
  /** Checkbox group or multi-select: more than one option may be picked. */
  multi?: boolean;
}

const APPLY_PHRASE = /\bapply(?:\s+to|\s+for)?\s+(?:this|that|it|here)\b/i;

const FIELD_ALIASES: Record<string, FormFieldKey> = {
  name: "name",
  full_name: "name",
  fullname: "name",
  email: "email",
  phone: "phone",
  mobile: "phone",
  tel: "phone",
  cv: "cv",
  resume: "cv",
  curriculum: "cv",
  school: "school",
  university: "school",
  uni: "school",
  college: "school",
  course: "course",
  major: "course",
  field: "course",
  programme: "course",
  program: "course",
  level: "level",
  education: "level",
  degree: "level",
  qualification: "level",
  graduation_year: "graduation_year",
  graduation: "graduation_year",
  grad_year: "graduation_year",
  location: "location",
  city: "location",
  based: "location",
  skills: "skills",
  skill: "skills",
};

export function wantsToApply(text: string): boolean {
  return APPLY_PHRASE.test(text);
}

const CV_DECLINE =
  /^(?:no cv|no resume|none|skip)$|^(?:i )?(?:don't|do not|dont) have(?: a| one)? (?:cv|resume)\b|\b(?:no|without)(?: a)? (?:cv|resume)\b|\bhave no (?:cv|resume)\b/i;

/** True when the student says they have no CV file. A bare "no" is cancel, not this. */
export function declinesCv(text: string): boolean {
  const cleaned = text.trim().replace(/[.!]+$/g, "").replace(/^\*+|\*+$/g, "").trim();
  return CV_DECLINE.test(cleaned);
}

const CV_REVIEW_OK =
  /^(?:ok|okay|okey|yep|yes|continue|go ahead|looks good|looks right|that's right|thats right|all good|correct)[.!]*$/i;

/** The summary looks right. "yes" is also confirm, so the student-facing line says "ok". */
export function acceptsCvReview(text: string): boolean {
  return CV_REVIEW_OK.test(text.trim());
}

export function normalizeBlocker(value: string): Blocker {
  switch (value.trim().toLowerCase()) {
    case "login":
    case "sign-in":
    case "signin":
      return "login";
    case "captcha":
    case "recaptcha":
      return "captcha";
    case "account":
    case "signup":
    case "sign-up":
    case "register":
      return "account";
    default:
      return "none";
  }
}

export function normalizeFields(value: unknown): NeededField[] {
  if (!Array.isArray(value)) return [];
  const fields: NeededField[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const record = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
    const rawKey = typeof item === "string" ? item : textOf(record?.key);
    const label = typeof item === "string" ? labelFor(rawKey) : textOf(record?.label) || labelFor(rawKey);
    const required = record?.required;
    if (required === false || required === "false") continue;
    const key = FIELD_ALIASES[rawKey.trim().toLowerCase().replace(/[\s-]+/g, "_")] ?? "other";
    // A country/nationality/location list is matched from the student's typed answer (name or dial
    // code); keep every option so an entry deep in alphabetical order (e.g. "Nigeria") matches.
    const keepFull = /\b(country|nationality|citizenship|residence|location)\b/i.test(label);
    const options = Array.isArray(record?.options)
      ? record.options.map((option) => textOf(option).trim()).filter(Boolean).slice(0, keepFull ? 5_000 : 20)
      : [];
    const kind = `${textOf(record?.type)} ${textOf(record?.kind)}`.toLowerCase();
    const multi = options.length > 0 && (record?.multi === true || /\b(?:checkbox|multi)/.test(kind));
    const field: NeededField = {
      key,
      label: label || labelFor(key),
      ...(options.length > 0 ? { options } : {}),
      ...(multi ? { multi: true } : {}),
    };
    const id = field.key === "other" ? `other:${field.label.toLowerCase()}` : field.key;
    if (seen.has(id)) continue;
    seen.add(id);
    fields.push(field);
  }
  return fields;
}

export function remainingFields(
  before: readonly NeededField[],
  profile: Profile | null,
  draft: ProfileDraft,
  extras: Readonly<Record<string, string>>,
  problems: readonly string[],
): NeededField[] {
  return before.filter((field) => {
    if (field.key === "level") {
      const accepted = Boolean(draft.education?.trim()) && !problems.some((problem) => problem.startsWith("Education"));
      return !accepted;
    }
    return !fieldFilled(profile, field, extras);
  });
}

export function missingFields(
  profile: Profile | null,
  fields: readonly NeededField[],
  extras: Readonly<Record<string, string>>,
): NeededField[] {
  return fields.filter((field) => !fieldFilled(profile, field, extras));
}

export function answersFrom(
  text: string,
  missing: readonly NeededField[],
): { draft: ProfileDraft; extras: Record<string, string> } {
  const draft = parseProfileFields(text);
  const extras: Record<string, string> = {};
  const parts = text
    .replace(/\n+/g, " | ")
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    const sep = part.indexOf(":");
    if (sep === -1) continue;
    const label = part.slice(0, sep).trim();
    const value = part.slice(sep + 1).trim();
    const other = missing.find((field) => field.key === "other" && field.label.toLowerCase() === label.toLowerCase());
    if (other && value) extras[other.label] = fitAnswer(other.label, value, other.options ?? []).slice(0, 500);
  }
  const labeled = Object.values(draft).some((value) => value && value.trim()) || Object.keys(extras).length > 0;
  if (!labeled && missing.length === 1) {
    const only = missing[0];
    const value = text.trim().slice(0, 500);
    if (only && value && !isSkipAnswer(value)) applyAnswer(only, value, draft, extras);
    return { draft, extras };
  }
  const items = splitListAnswers(text);
  if (missing.length > 1 && items.length >= 2) {
    // A dash list, numbered list, or one answer per line: item i answers question i.
    items.slice(0, missing.length).forEach((item, index) => {
      const field = missing[index];
      if (!field || answeredField(field, draft, extras)) return;
      if (labeledItem(item, missing)) return;
      const value = item.slice(0, 500);
      if (!value || isSkipAnswer(value)) return;
      applyAnswer(field, value, draft, extras);
    });
  }
  return { draft, extras };
}

/** Writes one answer onto the draft (profile fields) or extras (form-only questions). */
export function applyAnswer(field: NeededField, value: string, draft: ProfileDraft, extras: Record<string, string>): void {
  if (field.key === "other") extras[field.label] = fitAnswer(field.label, value, field.options ?? []).slice(0, 500);
  else Object.assign(draft, singleDraft(field.key, value));
}

export function answeredField(field: NeededField, draft: ProfileDraft, extras: Readonly<Record<string, string>>): boolean {
  if (field.key === "other") return Boolean(extras[field.label]?.trim());
  const slot = Object.keys(singleDraft(field.key, "x"))[0] as keyof ProfileDraft | undefined;
  const value = slot ? draft[slot] : undefined;
  return typeof value === "string" && value.trim().length > 0;
}

/** "Label: value" where the label names one of the questions. answersFrom already read those. */
function labeledItem(item: string, missing: readonly NeededField[]): boolean {
  const sep = item.indexOf(":");
  if (sep <= 0) return false;
  const label = item.slice(0, sep).trim().toLowerCase();
  return missing.some((field) => field.label.toLowerCase() === label || fieldLabel(field).toLowerCase() === label);
}

export function askForFields(
  job: { title: string; company: string },
  missing: readonly NeededField[],
  eligibilityNote: string,
): string {
  const lines = [
    `To apply to *${job.title}* at ${job.company} I still need:`,
    ...missing.map((field, index) => `${index + 1}. ${fieldLabel(field)}`),
    "",
    missing.length > 1
      ? `Reply in one message with one answer per line, in the same order, or like: ${exampleLine(missing)}`
      : `Reply in one message, like: ${exampleLine(missing)}`,
  ];
  if (missing.some((field) => field.key === "cv")) lines.push("Or send your CV here as a PDF, Word file, or photo.");
  const body = lines.join("\n").trim();
  return eligibilityNote ? `${eligibilityNote}\n\n${body}` : body;
}

/**
 * One form question. A choice question goes out as a poll with the form's own options (the
 * prompt is built by the caller); a text question is just the question.
 */
export function askOneField(
  job: { title: string; company: string },
  field: NeededField,
  left: number,
  eligibilityNote: string,
  opening: boolean,
): string {
  const lines: string[] = [];
  if (opening) {
    const at = job.company ? ` at ${job.company}` : "";
    lines.push(
      left > 1
        ? `To apply to *${job.title || "this job"}*${at} I need ${left} answers. I'll ask one at a time.`
        : `To apply to *${job.title || "this job"}*${at} I need one more answer.`,
      "",
    );
  }
  const raw = fieldLabel(field);
  const label = raw.charAt(0).toUpperCase() + raw.slice(1);
  lines.push(left > 1 && !opening ? `*${label}* (${left} left)` : `*${label}*`);
  if (field.key === "cv") lines.push("Send your CV here as a PDF, Word file, or photo.");
  else if ((field.options?.length ?? 0) > 12) lines.push("Type your answer and I'll find it in the form's list (for a country, the name or a code like +234 works).");
  else if ((field.options?.length ?? 0) >= 2) lines.push(field.multi ? "Pick every answer that applies in the poll." : "Pick one answer in the poll.");
  else if (isOpenQuestion(label)) lines.push("Reply with your answer in your own words. A few sentences is fine.");
  else lines.push("Reply with your answer.");
  if (opening && left > 1) lines.push("", "Tip: you can also send several answers at once as a numbered list.");
  const body = lines.join("\n").trim();
  return opening && eligibilityNote ? `${eligibilityNote}\n\n${body}` : body;
}

/**
 * A typed reply to a choice question, matched to the form's real options. Null when it does not
 * fit, so the same question is asked again instead of guessing.
 */
export function matchFieldOption(field: NeededField, text: string): string | null {
  const options = field.options ?? [];
  if (options.length === 0) return null;
  const answer = text.trim().replace(/[.!]+$/g, "").trim();
  if (!answer) return null;
  const fits = (part: string): string | null => {
    const fitted = fitAnswer(field.label, part, options);
    return options.includes(fitted) ? fitted : null;
  };
  const whole = fits(answer);
  if (whole) return whole;
  if (!field.multi) return null;
  const parts = answer.split(/\s*(?:,|;|\/|\band\b|\n)\s*/i).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const picked = parts.map(fits);
  if (picked.some((item) => !item)) return null;
  return [...new Set(picked as string[])].join(", ");
}

/** The one line every preview ends with. "good", "yes", "confirm", or "1" submit; only "cancel" or "2" cancel. */
export const CONFIRM_LINE = "Reply *good* to submit or *cancel*.";

export function applyPreview(input: {
  title: string;
  company: string;
  url: string;
  eligibilityNote: string;
  lines: readonly string[];
  /** Short application id, shown small above the one reply line. */
  reference?: string;
}): string {
  const body = [
    `I'll apply to *${input.title}* at ${input.company}.`,
    input.url,
    "",
    "I'll enter:",
    ...(input.lines.length > 0 ? input.lines.map((line) => `- ${line}`) : ["- the details already on file"]),
    ...(input.reference ? ["", `Ref ${input.reference}`] : []),
    "",
    CONFIRM_LINE,
  ].join("\n");
  return input.eligibilityNote ? `${input.eligibilityNote}\n\n${body}` : body;
}

export function enteredLines(
  profile: Profile,
  fields: readonly NeededField[],
  extras: Readonly<Record<string, string>>,
): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const field of fields) {
    const label = fieldLabel(field);
    const key = label.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    if (field.key === "other") {
      const value = cleanEnteredValue(extras[field.label] ?? "");
      if (!value) continue;
      seen.add(key);
      lines.push(`${label}: ${value}`);
      continue;
    }
    const value = cleanEnteredValue(displayValue(profile, field.key));
    if (!value) continue;
    seen.add(key);
    lines.push(`${label}: ${value}`);
  }
  return lines;
}

export function blockerText(input: {
  title: string;
  blocker: Exclude<Blocker, "none">;
  blockerNote: string;
  applyUrl: string;
  eligibilityNote: string;
}): string {
  const reason = blockerReason(input.blocker);
  const body = [`*${input.title}* needs ${reason}, so I can't fill it in for you.`, input.applyUrl, input.blockerNote]
    .filter(Boolean)
    .join("\n");
  return input.eligibilityNote ? `${input.eligibilityNote}\n\n${body}` : body;
}

export function fieldLabel(field: NeededField): string {
  if (field.key === "other") return field.label;
  return labelFor(field.key);
}

function blockerReason(blocker: Exclude<Blocker, "none">): string {
  switch (blocker) {
    case "login":
      return "a login";
    case "captcha":
      return "a captcha";
    case "account":
      return "an account";
    default:
      return assertNever(blocker);
  }
}

function fieldFilled(profile: Profile | null, field: NeededField, extras: Readonly<Record<string, string>>): boolean {
  if (field.key === "other") return Boolean(extras[field.label]?.trim());
  if (!profile) return false;
  switch (field.key) {
    case "name":
      return profile.name.trim().length >= 2;
    case "email":
      return profile.email.includes("@");
    case "phone":
      return profile.phone.replace(/\D/g, "").length >= 8;
    case "cv":
      return Boolean(profile.cvToken || profile.cvUrl);
    case "school":
      return (profile.school ?? "").trim().length >= 2;
    case "course":
      return profile.field.trim().length >= 2;
    case "level":
      return Boolean(profile.education);
    case "graduation_year":
      return typeof profile.graduationYear === "number";
    case "location":
      return (profile.city ?? "").trim().length >= 2;
    case "skills":
      return profile.skills.trim().length >= 2;
    default:
      return assertNever(field.key);
  }
}

/** A value stops at the next `email:` / `phone:` label so a collapsed newline cannot glue two fields. */
function cleanEnteredValue(value: string): string {
  const cut = value.search(
    /\s+(?:e-?mail|email|mail|phone|mobile|whatsapp|full\s*name|name|school|course|skills?)\s*:/i,
  );
  return (cut === -1 ? value : value.slice(0, cut)).replace(/\s+/g, " ").trim();
}

function displayValue(profile: Profile, key: FormFieldKey): string {
  switch (key) {
    case "name":
      return profile.name;
    case "email":
      return profile.email;
    case "phone":
      return profile.phone;
    case "cv":
      if (profile.cvFileName) return `${profile.cvFileName} (I'll upload it)`;
      return profile.cvUrl ? "CV on file" : "";
    case "school":
      return profile.school ?? "";
    case "course":
      return profile.field;
    case "level":
      return profile.education;
    case "graduation_year":
      return profile.graduationYear ? String(profile.graduationYear) : "";
    case "location":
      return profile.city ?? "";
    case "skills":
      return profile.skills;
    default:
      return assertNever(key);
  }
}

function singleDraft(key: FormFieldKey, value: string): ProfileDraft {
  switch (key) {
    case "name":
      return { name: value };
    case "email":
      return { email: value };
    case "phone":
      return { phone: value };
    case "cv":
      return { cvUrl: value };
    case "school":
      return { school: value };
    case "course":
      return { field: value };
    case "level":
      return { education: value };
    case "graduation_year":
      return { graduationYear: value };
    case "location":
      return { city: value };
    case "skills":
      return { skills: value };
    default:
      return assertNever(key);
  }
}

function exampleLine(missing: readonly NeededField[]): string {
  return missing
    .slice(0, 3)
    .map((field) => `${exampleKey(field)}: ${exampleValue(field)}`)
    .join(" | ");
}

function exampleKey(field: NeededField): string {
  if (field.key === "other") return field.label;
  switch (field.key) {
    case "name":
      return "name";
    case "email":
      return "email";
    case "phone":
      return "phone";
    case "cv":
      return "cv";
    case "school":
      return "school";
    case "course":
      return "course";
    case "level":
      return "level";
    case "graduation_year":
      return "graduation";
    case "location":
      return "location";
    case "skills":
      return "skills";
    default:
      return assertNever(field.key);
  }
}

function exampleValue(field: NeededField): string {
  if (field.key === "other") return "your answer";
  switch (field.key) {
    case "name":
      return "Ada Lovelace";
    case "email":
      return "ada@university.edu";
    case "phone":
      return "+2348012345678";
    case "cv":
      return "https://example.com/cv.pdf";
    case "school":
      return "Unilag";
    case "course":
      return "Computer Science";
    case "level":
      return "bsc";
    case "graduation_year":
      return "2026";
    case "location":
      return "Lagos";
    case "skills":
      return "excel, writing";
    default:
      return assertNever(field.key);
  }
}

function labelFor(key: string): string {
  switch (key) {
    case "name":
      return "name";
    case "email":
      return "email";
    case "phone":
      return "phone";
    case "cv":
      return "CV";
    case "school":
      return "school";
    case "course":
      return "course";
    case "level":
      return "level";
    case "graduation_year":
      return "graduation year";
    case "location":
      return "location";
    case "skills":
      return "skills";
    default:
      return key.replace(/[_-]+/g, " ").trim() || "that field";
  }
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
