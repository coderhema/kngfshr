import { parseProfileFields } from "./parse.js";
import { countryFromPhone } from "../phone/country.js";
import { countryFromProfileValue, parseEducation, parseRemotePreference, parseStudyYear, parseWorkAuth } from "../opportunities/student.js";
import type { EducationLevel, WorkAuth } from "../opportunities/types.js";
import type { Profile, ProfileDraft } from "../types.js";

export interface StoredFacts {
  school: string;
  graduationYear: number | null;
  city: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ProfileValue {
  name: string;
  email: string;
  phone: string;
  cvUrl: string;
  skills: string;
  education: EducationLevel;
  studyYear: number | null;
  field: string;
  basedCountry: string;
  nationality: string;
  workAuth: WorkAuth;
  wantsRemote: boolean | null;
  school: string;
  graduationYear: number | null;
  city: string;
}

export type ProfileMerge =
  | { ok: true; value: ProfileValue }
  | { ok: false; message: string };

export function mergeProfile(existing: Profile | null, fields: ProfileDraft): ProfileMerge {
  const problems: string[] = [];
  const name = pick(fields.name, existing?.name ?? null, normalizeName, "Name", "use 2–80 letters", problems);
  const email = pick(fields.email, existing?.email ?? null, normalizeEmail, "Email", "needs a valid address", problems);
  const phone = pick(fields.phone, existing?.phone ?? null, normalizePhone, "Phone", "needs 8–15 digits with country code", problems);
  const cvUrl = resolveCvUrl(existing, fields, problems);
  const skills = pick(fields.skills, existing?.skills ?? null, normalizeSkills, "Skills", "need 2–300 characters", problems);
  const academic = mergeAcademic(existing, fields, phone ?? existing?.phone ?? "", problems);
  const facts = mergeFacts(existing, fields, problems);
  if (!name || !email || !phone || cvUrl === null || !skills || !academic || !facts) {
    return { ok: false, message: problems.join(" ") };
  }
  return { ok: true, value: { name, email, phone, cvUrl, skills, ...academic, ...facts } };
}

export function draftIsEmpty(fields: ProfileDraft): boolean {
  return (
    !fields.name &&
    !fields.email &&
    !fields.phone &&
    !fields.cvUrl &&
    !fields.skills &&
    !fields.education &&
    !fields.studyYear &&
    !fields.field &&
    !fields.basedCountry &&
    !fields.nationality &&
    !fields.workAuth &&
    !fields.wantsRemote &&
    !fields.school &&
    !fields.graduationYear &&
    !fields.city
  );
}

/** Saves whatever valid answers are present. Missing fields stay blank instead of rejecting the rest. */
export function rememberFields(existing: Profile | null, fields: ProfileDraft): { value: ProfileValue; problems: string[] } {
  const problems: string[] = [];
  const value: ProfileValue = {
    name: existing?.name ?? "",
    email: existing?.email ?? "",
    phone: existing?.phone ?? "",
    cvUrl: existing?.cvUrl ?? "",
    skills: existing?.skills ?? "",
    education: existing?.education ?? "bsc",
    studyYear: existing?.studyYear ?? null,
    field: existing?.field ?? "",
    basedCountry: existing?.basedCountry || countryFromPhone(existing?.phone ?? "") || "",
    nationality: existing?.nationality || "",
    workAuth: existing?.workAuth ?? "unknown",
    wantsRemote: existing?.wantsRemote ?? null,
    school: existing?.school ?? "",
    graduationYear: existing?.graduationYear ?? null,
    city: existing?.city ?? "",
  };
  if (fields.name !== undefined) {
    const split = sanitizeIdentity({ name: fields.name, email: fields.email ?? value.email, phone: fields.phone ?? value.phone });
    const name = normalizeName(split.name);
    if (name) value.name = name;
    else problems.push("Name needs 2–80 letters.");
    if (fields.email === undefined && split.email && !value.email) {
      const email = normalizeEmail(split.email);
      if (email) value.email = email;
    }
    if (fields.phone === undefined && split.phone && !value.phone) {
      const phone = normalizePhone(split.phone);
      if (phone) value.phone = phone;
    }
  }
  if (fields.email !== undefined) {
    const email = normalizeEmail(fields.email);
    if (email) value.email = email;
    else problems.push("Email needs a valid address.");
  }
  if (fields.phone !== undefined) {
    const phone = normalizePhone(fields.phone);
    if (phone) value.phone = phone;
    else problems.push("Phone needs 8–15 digits with country code.");
  }
  if (fields.cvUrl !== undefined) {
    const cvUrl = normalizeCvUrl(fields.cvUrl);
    if (cvUrl) value.cvUrl = cvUrl;
    else problems.push("CV link needs an http(s) URL.");
  }
  if (fields.skills !== undefined) {
    const skills = normalizeSkills(fields.skills);
    if (skills) value.skills = skills;
    else problems.push("Skills need 2–300 characters.");
  }
  if (fields.education !== undefined) {
    const education = parseEducation(fields.education);
    if (education) value.education = education;
    else problems.push(LEVEL_HINT);
  }
  if (fields.studyYear !== undefined) {
    const studyYear = parseStudyYear(fields.studyYear);
    if (studyYear !== undefined) value.studyYear = studyYear;
    else problems.push("Year needs to be 1–6.");
  }
  if (fields.field !== undefined) {
    const field = normalizeField(fields.field);
    if (field) value.field = field;
    else problems.push("Field needs 2–80 characters.");
  }
  if (fields.basedCountry !== undefined) {
    const country = countryFromProfileValue(fields.basedCountry);
    if (country) value.basedCountry = country;
    else problems.push("Country needs a country or city we recognise.");
  }
  if (fields.nationality !== undefined) {
    const nationality = countryFromProfileValue(fields.nationality);
    if (nationality) value.nationality = nationality;
    else problems.push("Nationality needs a country or city we recognise.");
  }
  if (fields.workAuth !== undefined) {
    const workAuth = parseWorkAuth(fields.workAuth);
    if (workAuth) value.workAuth = workAuth;
    else problems.push("Work authorisation needs authorised, sponsorship, or unknown.");
  }
  if (fields.wantsRemote !== undefined) {
    const wantsRemote = parseRemotePreference(fields.wantsRemote);
    if (wantsRemote !== undefined) value.wantsRemote = wantsRemote;
    else problems.push("Remote needs yes, no, or either.");
  }
  if (fields.school !== undefined) {
    const school = normalizeField(fields.school);
    if (school) value.school = school;
    else problems.push("School needs 2–80 characters.");
  }
  if (fields.graduationYear !== undefined) {
    const year = parseGraduationYear(fields.graduationYear);
    if (year) value.graduationYear = year;
    else problems.push("Graduation year needs a year like 2026.");
  }
  if (fields.city !== undefined) {
    const city = normalizeField(fields.city);
    if (city) {
      value.city = city;
      const country = countryFromProfileValue(city);
      if (country && fields.basedCountry === undefined) value.basedCountry = country;
    } else problems.push("Location needs 2–80 characters.");
  }
  if (!value.basedCountry) {
    const inferred = countryFromPhone(value.phone);
    if (inferred) value.basedCountry = inferred;
  }
  return { value, problems };
}

const LEVEL_HINT = "Education level needs to be high school, diploma, associate, OND, HND, bachelor's, master's, bootcamp, or fresh.";

export function parseGraduationYear(value: string): number | null {
  const match = value.match(/\b(19|20)\d{2}\b/);
  if (!match) return null;
  const year = Number(match[0]);
  if (year < 1990 || year > 2040) return null;
  return year;
}

function mergeAcademic(
  existing: Profile | null,
  fields: ProfileDraft,
  phone: string,
  problems: string[],
): Omit<ProfileValue, "name" | "email" | "phone" | "cvUrl" | "skills" | "school" | "graduationYear" | "city"> | null {
  let failed = false;
  let education = existing?.education ?? "bsc";
  if (fields.education !== undefined) {
    const parsed = parseEducation(fields.education);
    if (!parsed) {
      problems.push(LEVEL_HINT);
      failed = true;
    } else {
      education = parsed;
    }
  }
  let studyYear = existing?.studyYear ?? null;
  if (fields.studyYear !== undefined) {
    const parsed = parseStudyYear(fields.studyYear);
    if (parsed === undefined) {
      problems.push("Year needs to be 1–6.");
      failed = true;
    } else {
      studyYear = parsed;
    }
  }
  let field = existing?.field ?? "";
  if (fields.field !== undefined) {
    const parsed = normalizeField(fields.field);
    if (parsed === null) {
      problems.push("Field needs 2–80 characters.");
      failed = true;
    } else {
      field = parsed;
    }
  }
  const basedCountry = mergeCountry(
    fields.basedCountry,
    existing?.basedCountry || countryFromPhone(phone) || "",
    "Country",
    problems,
  );
  const nationality = mergeCountry(fields.nationality, existing?.nationality || "", "Nationality", problems);
  if (basedCountry === null || nationality === null) failed = true;
  let workAuth = existing?.workAuth ?? "unknown";
  if (fields.workAuth !== undefined) {
    const parsed = parseWorkAuth(fields.workAuth);
    if (!parsed) {
      problems.push("Work authorisation needs authorised, sponsorship, or unknown.");
      failed = true;
    } else {
      workAuth = parsed;
    }
  }
  let wantsRemote = existing?.wantsRemote ?? null;
  if (fields.wantsRemote !== undefined) {
    const parsed = parseRemotePreference(fields.wantsRemote);
    if (parsed === undefined) {
      problems.push("Remote needs yes, no, or either.");
      failed = true;
    } else {
      wantsRemote = parsed;
    }
  }
  if (failed || basedCountry === null || nationality === null) return null;
  return { education, studyYear, field, basedCountry, nationality, workAuth, wantsRemote };
}

function mergeFacts(existing: Profile | null, fields: ProfileDraft, problems: string[]): StoredFacts | null {
  let failed = false;
  let school = existing?.school ?? "";
  if (fields.school !== undefined) {
    const parsed = normalizeField(fields.school);
    if (!parsed) {
      problems.push("School needs 2–80 characters.");
      failed = true;
    } else school = parsed;
  }
  let graduationYear = existing?.graduationYear ?? null;
  if (fields.graduationYear !== undefined) {
    const parsed = parseGraduationYear(fields.graduationYear);
    if (!parsed) {
      problems.push("Graduation year needs a year like 2026.");
      failed = true;
    } else graduationYear = parsed;
  }
  let city = existing?.city ?? "";
  if (fields.city !== undefined) {
    const parsed = normalizeField(fields.city);
    if (!parsed) {
      problems.push("Location needs 2–80 characters.");
      failed = true;
    } else city = parsed;
  }
  if (failed) return null;
  return { school, graduationYear, city };
}

function mergeCountry(
  provided: string | undefined,
  existing: string,
  label: string,
  problems: string[],
): string | null {
  if (provided === undefined) return existing;
  const code = countryFromProfileValue(provided);
  if (!code) {
    problems.push(`${label} needs a country or city we recognise.`);
    return null;
  }
  return code;
}

function resolveCvUrl(existing: Profile | null, fields: ProfileDraft, problems: string[]): string | null {
  if (fields.cvUrl !== undefined) {
    const normalized = normalizeCvUrl(fields.cvUrl);
    if (!normalized) {
      problems.push("CV link needs an http(s) URL.");
      return null;
    }
    return normalized;
  }
  if (existing?.cvUrl) return existing.cvUrl;
  if (existing?.cvToken) return "";
  problems.push("CV link is missing.");
  return null;
}

function pick(
  provided: string | undefined,
  existing: string | null,
  normalize: (value: string) => string | null,
  label: string,
  hint: string,
  problems: string[],
): string | null {
  if (provided === undefined) {
    if (existing) return existing;
    problems.push(`${label} is missing.`);
    return null;
  }
  const normalized = normalize(provided);
  if (!normalized) {
    problems.push(`${label} ${hint}.`);
    return null;
  }
  return normalized;
}

/**
 * A stored name can still be `Tolulope Olugbemi email: ada@uni.edu` from before labels were split.
 * The words before `email:` or `phone:` are the name. Empty email and phone take the split values.
 */
export function sanitizeIdentity(input: { name: string; email: string; phone: string }): {
  name: string;
  email: string;
  phone: string;
} {
  const parsed = parseProfileFields(input.name);
  const name = (parsed.name ?? cutInlineLabel(input.name)).replace(/\s+/g, " ").trim();
  return {
    name,
    email: input.email.trim() || parsed.email || "",
    phone: input.phone.trim() || parsed.phone || "",
  };
}

function cutInlineLabel(value: string): string {
  const cut = value.search(/\s+(?:e-?mail|email|mail|phone|mobile|whatsapp)\s*[:：]/i);
  return cut === -1 ? value : value.slice(0, cut);
}

export function normalizeName(input: string): string | null {
  const name = sanitizeIdentity({ name: input, email: "", phone: "" }).name.replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 80) return null;
  if (/[\r\n]/.test(name)) return null;
  return name;
}

export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 200) return null;
  return email;
}

export function normalizePhone(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

export function normalizeCvUrl(input: string): string | null {
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const serialized = url.toString();
    if (serialized.length > 500) return null;
    return serialized;
  } catch {
    return null;
  }
}

export function normalizeSkills(input: string): string | null {
  const skills = input.replace(/\s+/g, " ").trim();
  if (skills.length < 2 || skills.length > 300) return null;
  return skills;
}

function normalizeField(input: string): string | null {
  const field = input.replace(/\s+/g, " ").trim();
  if (field.length < 2 || field.length > 80) return null;
  return field;
}
