/**
 * One registry for every per-student profile field: the column it lives in, how students name it,
 * and how a typed value is cleaned. The profiles row (keyed by WhatsApp JID) is the single source of truth;
 * profile_facts holds other reusable answers, and profile_meta records when and where each field was set.
 */

export type ProfileSource = "chat" | "form" | "cv" | "admin" | "earlier";

export const PROFILE_SOURCES: readonly ProfileSource[] = ["chat", "form", "cv", "admin", "earlier"];

export type ProfileFieldKey =
  | "name"
  | "email"
  | "phone"
  | "city"
  | "country"
  | "remote"
  | "roles"
  | "field"
  | "level"
  | "education"
  | "school"
  | "grad_year"
  | "study_year"
  | "skills"
  | "experience"
  | "linkedin"
  | "github"
  | "portfolio"
  | "cv"
  | "pay"
  | "work_auth"
  | "nationality"
  | "availability"
  | "languages";

export interface ProfileFieldSpec {
  key: ProfileFieldKey;
  label: string;
  /** profiles column. */
  column: string;
  aliases: readonly string[];
  /** Value written by "forget". */
  blank: string | number | null;
  /** Shown and edited by students. CV is shown but replaced by sending a file. */
  editable: boolean;
}

export const PROFILE_FIELDS: readonly ProfileFieldSpec[] = [
  { key: "name", label: "Name", column: "name", aliases: ["name", "full name", "fullname"], blank: "", editable: true },
  { key: "email", label: "Email", column: "email", aliases: ["email", "e-mail", "mail", "email address"], blank: "", editable: true },
  { key: "phone", label: "Phone", column: "phone", aliases: ["phone", "phone number", "number", "mobile", "whatsapp"], blank: "", editable: true },
  { key: "city", label: "Location", column: "city", aliases: ["location", "city", "town", "where i live", "address"], blank: "", editable: true },
  { key: "country", label: "Country", column: "based_country", aliases: ["country", "based", "based country", "based in"], blank: "", editable: true },
  { key: "remote", label: "Remote", column: "wants_remote", aliases: ["remote", "remote preference", "work mode", "onsite", "hybrid"], blank: null, editable: true },
  { key: "roles", label: "Target roles", column: "target_roles", aliases: ["roles", "role", "target roles", "target role", "job", "jobs", "interests", "dream job"], blank: "", editable: true },
  { key: "field", label: "Course", column: "field", aliases: ["course", "field", "major", "programme", "program", "discipline", "study", "degree course"], blank: "", editable: true },
  { key: "level", label: "Level", column: "career_level", aliases: ["level", "career level", "seniority", "intern", "internship", "entry"], blank: "", editable: true },
  { key: "education", label: "Education", column: "education", aliases: ["education", "qualification", "degree", "education level"], blank: "bsc", editable: true },
  { key: "school", label: "School", column: "school", aliases: ["school", "university", "uni", "college", "institution"], blank: "", editable: true },
  { key: "grad_year", label: "Graduation", column: "graduation_year", aliases: ["graduation", "graduation year", "grad year", "grad", "graduating"], blank: null, editable: true },
  { key: "study_year", label: "Year of study", column: "study_year", aliases: ["year", "study year", "year of study", "level of study"], blank: null, editable: true },
  { key: "skills", label: "Skills", column: "skills", aliases: ["skills", "skill", "stack", "tools"], blank: "", editable: true },
  { key: "experience", label: "Experience", column: "experience", aliases: ["experience", "work experience"], blank: "", editable: true },
  { key: "linkedin", label: "LinkedIn", column: "linkedin", aliases: ["linkedin", "linked in"], blank: "", editable: true },
  { key: "github", label: "GitHub", column: "github", aliases: ["github", "git hub"], blank: "", editable: true },
  { key: "portfolio", label: "Portfolio", column: "portfolio", aliases: ["portfolio", "website", "site", "personal site"], blank: "", editable: true },
  { key: "cv", label: "CV", column: "cv_url", aliases: ["cv", "resume", "cv link"], blank: "", editable: true },
  { key: "pay", label: "Pay expectation", column: "pay_expectation", aliases: ["pay", "salary", "pay expectation", "salary expectation", "expected salary", "stipend"], blank: "", editable: true },
  { key: "work_auth", label: "Work authorisation", column: "work_auth", aliases: ["work auth", "work authorisation", "work authorization", "visa", "sponsorship", "right to work"], blank: "unknown", editable: true },
  { key: "nationality", label: "Nationality", column: "nationality", aliases: ["nationality", "citizenship"], blank: "", editable: true },
  { key: "availability", label: "Availability", column: "availability", aliases: ["availability", "start date", "start", "available", "notice period", "notice"], blank: "", editable: true },
  { key: "languages", label: "Languages", column: "languages", aliases: ["languages", "language", "spoken languages"], blank: "", editable: true },
];

export const NEW_PROFILE_COLUMNS: ReadonlyArray<[string, string]> = [
  ["target_roles", "TEXT NOT NULL DEFAULT ''"],
  ["career_level", "TEXT NOT NULL DEFAULT ''"],
  ["linkedin", "TEXT NOT NULL DEFAULT ''"],
  ["github", "TEXT NOT NULL DEFAULT ''"],
  ["portfolio", "TEXT NOT NULL DEFAULT ''"],
  ["pay_expectation", "TEXT NOT NULL DEFAULT ''"],
  ["availability", "TEXT NOT NULL DEFAULT ''"],
  ["languages", "TEXT NOT NULL DEFAULT ''"],
];

export function fieldSpec(key: ProfileFieldKey): ProfileFieldSpec {
  const spec = PROFILE_FIELDS.find((field) => field.key === key);
  if (!spec) throw new Error(`Unknown profile field ${key}`);
  return spec;
}

function aliasKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/^(?:my|the)\s+/, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "grad year" -> grad_year. Null when it is not a profile field (it may still be a saved fact). */
export function findField(name: string): ProfileFieldSpec | null {
  const wanted = aliasKey(name);
  if (!wanted) return null;
  return PROFILE_FIELDS.find((field) => field.key === wanted.replace(/ /g, "_") || field.aliases.includes(wanted)) ?? null;
}

/** Leading field name of "grad year 2027" -> [spec, "2027"]. Longest alias wins. */
export function splitFieldValue(text: string): { spec: ProfileFieldSpec; value: string } | null {
  const clean = text.trim().replace(/^(?:my|the)\s+/i, "");
  const lower = clean.toLowerCase();
  let best: { spec: ProfileFieldSpec; length: number } | null = null;
  for (const spec of PROFILE_FIELDS) {
    for (const alias of [...spec.aliases, spec.key.replace(/_/g, " ")]) {
      if (lower === alias || lower.startsWith(`${alias} `) || lower.startsWith(`${alias}:`) || lower.startsWith(`${alias}=`)) {
        if (!best || alias.length > best.length) best = { spec, length: alias.length };
      }
    }
  }
  if (!best) return null;
  const value = clean
    .slice(best.length)
    .replace(/^\s*(?:[:=]|(?:to|is|as)\b)\s*/i, "")
    .trim();
  return { spec: best.spec, value };
}

/** Labels that must never be stored, even as a fact. */
export const SECRET_LABEL = /pass(?:word|code|phrase)?|\bpin\b|\botp\b|one[- ]time|security (?:question|answer)|secret|token|api key|\bssn\b|social security|\bbvn\b|\bnin\b|bank|account number|card number|\bcvv\b|routing/i;

export function isSecretLabel(label: string): boolean {
  return SECRET_LABEL.test(label);
}
