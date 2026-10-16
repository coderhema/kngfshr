import { countryFromPhone } from "../phone/country.js";
import { splitSkills } from "../opportunities/student.js";
import type { Profile } from "../types.js";
import type { CvFields } from "./extract.js";
import type { StoredCv } from "./files.js";

export function buildProfileFromCv(input: {
  existing: Profile | null;
  fields: CvFields;
  captionName: string | null;
  stored: StoredCv;
}): Omit<Profile, "userJid" | "updatedAt"> {
  const existing = input.existing;
  return {
    name: input.captionName || input.fields.name || existing?.name || "",
    email: input.fields.email || existing?.email || "",
    phone: input.fields.phone || existing?.phone || "",
    cvUrl: existing?.cvUrl ?? "",
    skills: mergeSkillText(existing?.skills ?? "", input.fields.skills),
    education: input.fields.education ?? existing?.education ?? "bsc",
    studyYear: existing?.studyYear ?? null,
    field: input.fields.field || existing?.field || "",
    basedCountry: existing?.basedCountry || countryFromPhone(input.fields.phone || existing?.phone || "") || "",
    nationality: existing?.nationality || "",
    workAuth: existing?.workAuth ?? "unknown",
    wantsRemote: existing?.wantsRemote ?? null,
    experience: input.fields.experience || existing?.experience || "",
    school: input.fields.school || existing?.school || "",
    graduationYear: input.fields.graduationYear ?? existing?.graduationYear ?? null,
    city: input.fields.city || existing?.city || "",
    links: mergeLinks(existing?.links ?? "", input.fields.links),
    cvToken: input.stored.token,
    cvFileName: input.stored.fileName,
    cvMime: input.stored.mime,
  };
}

export function missingProfileFields(profile: Pick<Profile, "name" | "email" | "phone" | "skills" | "cvToken" | "cvUrl">): string[] {
  const missing: string[] = [];
  if (!profile.name.trim()) missing.push("name");
  if (!profile.email.trim()) missing.push("email");
  if (!profile.phone.trim()) missing.push("phone");
  if (!profile.skills.trim()) missing.push("skills");
  if (!profile.cvToken && !profile.cvUrl) missing.push("CV");
  return missing;
}

function mergeSkillText(existing: string, extracted: readonly string[]): string {
  return splitSkills(`${existing}, ${extracted.join(", ")}`).join(", ").slice(0, 300);
}

function mergeLinks(existing: string, extracted: readonly string[]): string {
  const found = new Set<string>();
  for (const part of `${existing}\n${extracted.join("\n")}`.split(/[\n,]+/)) {
    const link = part.trim();
    if (/^https?:\/\//i.test(link)) found.add(link);
  }
  return [...found].slice(0, 6).join("\n");
}
