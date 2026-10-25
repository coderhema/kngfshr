/**
 * Validates and saves profile edits from any source: "update city Abuja", a plain-language statement read
 * by rules or the model, a form answer, or the admin page. Passwords and other secrets are never saved.
 */
import { normalizeCvUrl, normalizeEmail, normalizeName, normalizePhone, normalizeSkills, parseGraduationYear } from "../commands/profile.js";
import { countryName, countryCodeFor } from "../opportunities/places.js";
import { educationLabel, parseEducation, parseRemotePreference, parseWorkAuth, remotePreferenceLabel, workAuthLabel } from "../opportunities/student.js";
import type { Store } from "../store.js";
import { fieldSpec, findField, isSecretLabel, type ProfileFieldKey, type ProfileSource } from "./fields.js";
import { factKey } from "./facts.js";

export type ProfileUpdate = { kind: "field"; key: ProfileFieldKey; value: string } | { kind: "fact"; label: string; value: string };

export type Normalized = { ok: true; value: string | number | null; shown: string } | { ok: false; problem: string };

const SECRET_VALUE = /\b(?:password|passcode|pwd|pin)\b\s*(?:is|:|=)?/i;

function plain(raw: string, max: number): string {
  return raw.replace(/\s+/g, " ").trim().replace(/^["'“”]+|["'“”.]+$/g, "").trim().slice(0, max);
}

function url(raw: string, host: RegExp | null, label: string): Normalized {
  let value = raw.trim();
  if (value && !/^https?:\/\//i.test(value) && /\./.test(value)) value = `https://${value.replace(/^\/+/, "")}`;
  const clean = normalizeCvUrl(value);
  if (!clean || (host && !host.test(new URL(clean).hostname))) return { ok: false, problem: `${label} needs a link like ${host ? "https://" + label.toLowerCase() + ".com/you" : "https://you.dev"}.` };
  return { ok: true, value: clean, shown: clean };
}

export function normalizeField(key: ProfileFieldKey, raw: string): Normalized {
  const value = raw.trim();
  if (!value) return { ok: false, problem: "That value is empty." };
  if (SECRET_VALUE.test(value)) return { ok: false, problem: "I never save passwords or PINs." };
  switch (key) {
    case "name": {
      const name = normalizeName(value);
      return name ? { ok: true, value: name, shown: name } : { ok: false, problem: "Name needs 2–80 letters." };
    }
    case "email": {
      const email = normalizeEmail(value);
      return email ? { ok: true, value: email, shown: email } : { ok: false, problem: "Email needs a valid address." };
    }
    case "phone": {
      const phone = normalizePhone(value);
      return phone ? { ok: true, value: phone, shown: maskPhone(phone) } : { ok: false, problem: "Phone needs 8–15 digits with country code." };
    }
    case "city": {
      const city = plain(value, 60);
      return city.length >= 2 ? { ok: true, value: city, shown: city } : { ok: false, problem: "Location needs a city or area." };
    }
    case "country": {
      const code = countryCodeFor(value) ?? (/^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : null);
      return code ? { ok: true, value: code, shown: countryName(code) || code } : { ok: false, problem: "I don't know that country." };
    }
    case "remote": {
      const lowered = value.toLowerCase();
      const parsed = /\b(?:remote|wfh|from home)\b/.test(lowered) && !/\bnot\b|\bno\b/.test(lowered)
        ? true
        : /\b(?:on-?site|office|in[- ]person|not remote)\b/.test(lowered)
          ? false
          : /\b(?:hybrid|either|any|both)\b/.test(lowered)
            ? null
            : parseRemotePreference(value);
      if (parsed === undefined) return { ok: false, problem: "Remote takes remote, onsite, or hybrid." };
      return { ok: true, value: parsed === null ? null : parsed ? 1 : 0, shown: remotePreferenceLabel(parsed) };
    }
    case "level": {
      const lowered = value.toLowerCase();
      const level = /intern/.test(lowered) ? "intern" : /entry|junior|first job|fresh/.test(lowered) ? "entry" : /grad/.test(lowered) ? "graduate" : "";
      return level ? { ok: true, value: level, shown: levelLabel(level) } : { ok: false, problem: "Level takes intern, entry, or graduate." };
    }
    case "education": {
      const level = parseEducation(value);
      return level ? { ok: true, value: level, shown: educationLabel(level) } : { ok: false, problem: "Education takes OND, HND, BSc, MSc, diploma, and so on." };
    }
    case "grad_year": {
      const year = parseGraduationYear(value);
      return year ? { ok: true, value: year, shown: String(year) } : { ok: false, problem: "Graduation needs a year like 2027." };
    }
    case "study_year": {
      const match = value.match(/\b([1-6])(?:st|nd|rd|th)?\b/);
      return match ? { ok: true, value: Number(match[1]), shown: match[1] ?? "" } : { ok: false, problem: "Year of study takes 1 to 6." };
    }
    case "skills": {
      const skills = normalizeSkills(value);
      return skills ? { ok: true, value: skills, shown: skills } : { ok: false, problem: "Skills need 2–300 characters." };
    }
    case "work_auth": {
      const auth = parseWorkAuth(value) ?? (/\b(?:no|don'?t|do not)\b.*\b(?:need|require)\b/i.test(value) ? "authorised" : null);
      return auth ? { ok: true, value: auth, shown: workAuthLabel(auth) } : { ok: false, problem: "Work authorisation takes authorised or needs sponsorship." };
    }
    case "nationality": {
      const code = countryCodeFor(value);
      return code ? { ok: true, value: code, shown: countryName(code) || code } : { ok: false, problem: "I don't know that nationality." };
    }
    case "linkedin":
      return url(value, /(^|\.)linkedin\.com$/i, "LinkedIn");
    case "github":
      return url(value, /(^|\.)github\.com$/i, "GitHub");
    case "portfolio":
      return url(value, null, "Portfolio");
    case "cv":
      return url(value, null, "CV link");
    case "experience": {
      const text = plain(value, 600);
      return text.length >= 2 ? { ok: true, value: text, shown: text.slice(0, 80) } : { ok: false, problem: "Experience is empty." };
    }
    case "roles":
    case "field":
    case "pay":
    case "availability":
    case "languages": {
      const text = plain(value, 200);
      return text.length >= 2 ? { ok: true, value: text, shown: text } : { ok: false, problem: `${fieldSpec(key).label} is empty.` };
    }
    default:
      return { ok: false, problem: "Unknown field." };
  }
}

export function levelLabel(level: string): string {
  if (level === "intern") return "Internship";
  if (level === "entry") return "Entry level";
  if (level === "graduate") return "Graduate programme";
  return level;
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 6) return "•••";
  return `+${digits.slice(0, 3)}•••••${digits.slice(-3)}`;
}

export interface AppliedUpdates {
  saved: string[];
  problems: string[];
}

/** Applies updates; returns "location Abuja"-style notes for the confirmation. */
export function applyProfileUpdates(input: {
  store: Pick<Store, "saveFact" | "setProfileField" | "getProfile">;
  userJid: string;
  updates: readonly ProfileUpdate[];
  source: ProfileSource;
  now: number;
}): AppliedUpdates {
  const saved: string[] = [];
  const problems: string[] = [];
  for (const update of input.updates) {
    if (update.kind === "fact") {
      const field = findField(update.label);
      if (field) {
        const result = applyProfileUpdates({ ...input, updates: [{ kind: "field", key: field.key, value: update.value }] });
        saved.push(...result.saved);
        problems.push(...result.problems);
        continue;
      }
      if (isSecretLabel(update.label) || SECRET_VALUE.test(update.value)) {
        problems.push("I never save passwords, PINs, or bank details.");
        continue;
      }
      const value = plain(update.value, 200);
      if (input.store.saveFact(input.userJid, { key: factKey(update.label), label: plain(update.label, 80), value }, input.source, input.now)) {
        saved.push(`${plain(update.label, 40).toLowerCase()} ${value}`);
      }
      continue;
    }
    const normalized = normalizeField(update.key, update.value);
    if (!normalized.ok) {
      problems.push(normalized.problem);
      continue;
    }
    const spec = fieldSpec(update.key);
    input.store.setProfileField(input.userJid, spec, normalized.value, input.source, input.now);
    saved.push(`${spec.label.toLowerCase()} ${normalized.shown}`);
    // A new city in a known country moves the country too.
    if (update.key === "city") {
      const code = countryCodeFor(String(normalized.value));
      const current = input.store.getProfile(input.userJid)?.basedCountry ?? "";
      if (code && code !== current) {
        input.store.setProfileField(input.userJid, fieldSpec("country"), code, input.source, input.now);
        saved.push(`country ${countryName(code) || code}`);
      }
    }
  }
  return { saved, problems };
}

export function savedLine(applied: AppliedUpdates): string {
  const lines: string[] = [];
  if (applied.saved.length > 0) lines.push(`Saved: ${applied.saved.join(", ")}.`);
  if (applied.problems.length > 0) lines.push(applied.problems.join(" "));
  return lines.join("\n");
}
