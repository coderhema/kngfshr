import { countryFromPhone } from "../phone/country.js";
import type { Profile } from "../types.js";
import { countryCodeFor } from "./places.js";
import type { EducationLevel, StudentSignals, WorkAuth } from "./types.js";

export function parseEducation(value: string): EducationLevel | null {
  const key = value.trim().toLowerCase().replace(/[._]/g, "").replace(/\s+/g, " ");
  switch (key) {
    case "highschool":
    case "high school":
    case "secondary":
    case "secondary school":
    case "secondaryschool":
    case "alevel":
    case "a level":
    case "alevels":
    case "ss3":
    case "waec":
      return "high_school";
    case "ond":
    case "nd":
    case "national diploma":
    case "ordinary national diploma":
      return "ond";
    case "diploma":
      return "diploma";
    case "associate":
    case "associates":
    case "associate degree":
      return "associate";
    case "hnd":
    case "higher national diploma":
      return "hnd";
    case "bsc":
    case "bs":
    case "bachelor":
    case "bachelors":
    case "undergraduate":
    case "undergrad":
    case "uni":
      return "bsc";
    case "masters":
    case "master":
    case "master's":
    case "msc":
    case "mba":
    case "postgraduate":
    case "postgrad":
      return "masters";
    case "bootcamp":
    case "boot camp":
      return "bootcamp";
    case "fresh":
    case "freshgrad":
    case "freshgraduate":
    case "graduate":
    case "grad":
    case "nysc":
      return "fresh_grad";
    default:
      return null;
  }
}

export function knownEducation(value: string): EducationLevel | null {
  switch (value) {
    case "high_school":
    case "diploma":
    case "associate":
    case "ond":
    case "hnd":
    case "bsc":
    case "masters":
    case "bootcamp":
    case "fresh_grad":
      return value;
    default:
      return null;
  }
}

export function parseWorkAuth(value: string): WorkAuth | null {
  const key = value.trim().toLowerCase();
  if (/needs?\s*visa|sponsorship|sponsor|no right|not authorised|not authorized/.test(key)) return "needs_sponsorship";
  if (/authoris|authoriz|citizen|right to work|no visa|local/.test(key)) return "authorised";
  if (key === "unknown" || key === "unset") return "unknown";
  return null;
}

export function parseRemotePreference(value: string): boolean | null | undefined {
  const key = value.trim().toLowerCase();
  if (["yes", "remote", "true", "only"].includes(key)) return true;
  if (["no", "onsite", "on-site", "office", "false"].includes(key)) return false;
  if (["either", "any", "both", "hybrid"].includes(key)) return null;
  return undefined;
}

export function parseStudyYear(value: string): number | null | undefined {
  const match = value.trim().match(/^([1-6])$/);
  if (!match?.[1]) return undefined;
  return Number(match[1]);
}

export function signalsFromProfile(profile: Profile | null): StudentSignals {
  return {
    education: profile?.education ?? "bsc",
    studyYear: profile?.studyYear ?? null,
    field: profile?.field ?? "",
    basedCountry: profile?.basedCountry || countryFromPhone(profile?.phone ?? "") || "",
    nationality: profile?.nationality ?? "",
    workAuth: profile?.workAuth ?? "unknown",
    wantsRemote: profile?.wantsRemote ?? null,
    skills: splitSkills(profile?.skills ?? ""),
    experience: profile?.experience ?? "",
  };
}

export function splitSkills(value: string): string[] {
  const seen = new Set<string>();
  for (const part of value.split(/[,;/|]/)) {
    const skill = part.trim().toLowerCase();
    if (skill.length < 2 || skill.length > 40) continue;
    seen.add(skill);
  }
  return [...seen];
}

export function countryFromProfileValue(value: string): string | null {
  return countryCodeFor(value) ?? null;
}

export function educationLabel(level: EducationLevel): string {
  switch (level) {
    case "high_school":
      return "high school";
    case "diploma":
      return "diploma";
    case "associate":
      return "associate";
    case "ond":
      return "OND";
    case "hnd":
      return "HND";
    case "bsc":
      return "bachelor's";
    case "masters":
      return "master's";
    case "bootcamp":
      return "bootcamp";
    case "fresh_grad":
      return "fresh graduate";
    default: {
      const neverLevel: never = level;
      return neverLevel;
    }
  }
}

export function workAuthLabel(auth: WorkAuth): string {
  switch (auth) {
    case "authorised":
      return "authorised to work where you are based";
    case "needs_sponsorship":
      return "needs visa sponsorship";
    case "unknown":
      return "not set";
    default: {
      const neverAuth: never = auth;
      return neverAuth;
    }
  }
}

export function remotePreferenceLabel(value: boolean | null): string {
  if (value === true) return "prefers remote";
  if (value === false) return "prefers onsite";
  return "either";
}
