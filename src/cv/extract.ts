import { normalizePhone } from "../commands/profile.js";
import type { EducationLevel } from "../opportunities/types.js";

const SECTION =
  /^(?:skills|technical skills|core skills|experience|work experience|professional experience|employment|education|academic background|projects|summary|profile|contact|objective|references|certifications)\b/i;

const SKILL_WORDS = [
  "python", "sql", "javascript", "typescript", "excel", "react", "java", "figma",
  "accounting", "writing", "research", "communication", "cad", "aws", "salesforce",
  "html", "css", "nursing", "matlab", "canva", "powerpoint",
];

export interface CvFields {
  name: string | null;
  email: string | null;
  phone: string | null;
  education: EducationLevel | null;
  field: string | null;
  skills: string[];
  experience: string | null;
  school: string | null;
  city: string | null;
  graduationYear: number | null;
  links: string[];
}

export function emptyCvFields(): CvFields {
  return {
    name: null,
    email: null,
    phone: null,
    education: null,
    field: null,
    skills: [],
    experience: null,
    school: null,
    city: null,
    graduationYear: null,
    links: [],
  };
}

export function textIsReadable(text: string): boolean {
  return text.replace(/[^A-Za-z]/g, "").length >= 40;
}

/** Collapse PDF/Word noise before the model and the regex read. */
export function cleanCvText(text: string): string {
  return text
    .replace(/\u0000/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/(\p{L})-\n(\p{L})/gu, "$1$2")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function cvFieldStatus(fields: CvFields): { found: string[]; missing: string[] } {
  const checks: Array<[string, boolean]> = [
    ["name", Boolean(fields.name)],
    ["email", Boolean(fields.email)],
    ["phone", Boolean(fields.phone)],
    ["location", Boolean(fields.city)],
    ["school", Boolean(fields.school)],
    ["course", Boolean(fields.field)],
    ["level", Boolean(fields.education)],
    ["gradYear", fields.graduationYear !== null],
    ["skills", fields.skills.length > 0],
    ["experience", Boolean(fields.experience)],
    ["links", fields.links.length > 0],
  ];
  const found: string[] = [];
  const missing: string[] = [];
  for (const [label, present] of checks) {
    if (present) found.push(label);
    else missing.push(label);
  }
  return { found, missing };
}

export function nameFromCaption(text: string, prefix: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(prefix)) {
    const rest = trimmed.slice(prefix.length).trim();
    if (!/^cv\b/i.test(rest)) return null;
    return parsePersonName(rest.replace(/^cv\b/i, "").trim());
  }
  return parsePersonName(trimmed);
}

export function extractCvFields(text: string): CvFields {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]?.toLowerCase() ?? null;
  const phone = phoneFrom(text);
  const education = educationFrom(text);
  const field = fieldFrom(text);
  const skills = skillsFrom(lines, text);
  const experience = sectionText(lines, /^(experience|work experience|professional experience|employment)\b/i);
  return {
    name: nameFromLines(lines),
    email,
    phone,
    education,
    field,
    skills,
    experience: experience ? experience.slice(0, 500) : null,
    school: schoolFrom(text),
    city: cityFrom(text),
    graduationYear: graduationYearFrom(text),
    links: linksFrom(text),
  };
}

export function cvKind(fileName: string, mimetype: string): "pdf" | "docx" | "image" | null {
  const name = fileName.trim().toLowerCase();
  const mime = mimeIsOpaque(mimetype) ? mimeFromName(fileName) ?? "" : mimetype.trim().toLowerCase();
  if (mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    name.endsWith(".docx")
  ) {
    return "docx";
  }
  if (mime === "image/jpeg" || mime === "image/jpg" || mime === "image/png" || /\.(?:jpe?g|png)$/.test(name)) return "image";
  return null;
}

/** WhatsApp often labels a PDF or photo as a generic binary stream. */
export function mimeIsOpaque(mimetype: string): boolean {
  const mime = mimetype.trim().toLowerCase();
  return mime === "" || mime === "application/octet-stream" || mime === "binary/octet-stream";
}

export function mimeFromName(fileName: string): string | null {
  const name = fileName.trim().toLowerCase();
  if (name.endsWith(".pdf")) return "application/pdf";
  if (name.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  return null;
}

export function kindFromMagic(bytes: Uint8Array): "pdf" | "docx" | "image" | null {
  if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "pdf";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image";
  if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && containsAscii(bytes, "word/document.xml")) return "docx";
  return null;
}

function nameFromLines(lines: string[]): string | null {
  for (const line of lines.slice(0, 8)) {
    if (SECTION.test(line) || line.includes("@") || /\d/.test(line)) continue;
    const name = parsePersonName(line.replace(/[,|].*$/, "").trim());
    if (name) return name;
  }
  return null;
}

function parsePersonName(value: string): string | null {
  const name = value.replace(/\s+/g, " ").trim();
  if (!name || name.length < 2 || name.length > 80) return null;
  if (SECTION.test(name)) return null;
  const words = name.split(" ");
  if (words.length < 1 || words.length > 4) return null;
  if (!words.every((word) => /^[\p{L}][\p{L}'.-]{1,30}$/u.test(word))) return null;
  return name;
}

function phoneFrom(text: string): string | null {
  const match = text.match(/\+?\d[\d\s().-]{7,}\d/);
  if (!match) return null;
  let digits = match[0].replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 11) digits = `234${digits.slice(1)}`;
  return normalizePhone(digits);
}

function educationFrom(text: string): EducationLevel | null {
  const value = text.toLowerCase();
  if (/fresh graduate|recent graduate|\bnysc\b/.test(value)) return "fresh_grad";
  if (/\bmaster(?:'s|s)\b|\bmaster of\b|\bm\.?\s?sc\b|\bmba\b/.test(value)) return "masters";
  if (/\bb\.?\s?sc\b|bachelor|undergraduate/.test(value)) return "bsc";
  if (/\bboot\s?camps?\b/.test(value)) return "bootcamp";
  if (/\bassociate(?:'s)? degree\b/.test(value)) return "associate";
  if (/\bhigh school\b|\bsecondary school\b|\ba-?levels?\b/.test(value)) return "high_school";
  if (/\bhnd\b|higher national diploma/.test(value)) return "hnd";
  if (/\bond\b|ordinary national diploma|\bnational diploma\b/.test(value)) return "ond";
  if (/\bdiploma\b/.test(value)) return "diploma";
  return null;
}

function fieldFrom(text: string): string | null {
  const labelled = text.match(/\b(?:field of study|major|course)\s*[:\-]\s*([A-Za-z][A-Za-z &/-]{1,60})/i);
  if (labelled?.[1]) return cleanField(labelled[1]);
  const degree = text.match(
    /\b(?:b\.?\s?sc|bachelor(?:'s)?(?:\s+of)?|hnd|ond|higher national diploma|ordinary national diploma)\s+(?:in\s+|of\s+)?([A-Za-z][A-Za-z &/-]{1,60})/i,
  );
  if (degree?.[1]) return cleanField(degree[1]);
  return null;
}

function cleanField(value: string): string | null {
  const field = value.replace(/\s+/g, " ").replace(/\b(from|at|university|polytechnic)\b.*$/i, "").trim();
  if (field.length < 2 || field.length > 80) return null;
  return field;
}

function skillsFrom(lines: string[], text: string): string[] {
  const section = sectionText(lines, /^(skills|technical skills|core skills)\b/i);
  const source = section || text;
  const found = new Set<string>();
  for (const part of source.split(/[,;|•·\n/]+/)) {
    const skill = part.trim().toLowerCase().replace(/^skills?\s*[:\-]\s*/, "");
    if (SKILL_WORDS.includes(skill)) found.add(skill);
  }
  if (found.size === 0) {
    const lower = text.toLowerCase();
    for (const skill of SKILL_WORDS) {
      if (lower.includes(skill)) found.add(skill);
    }
  }
  return [...found].slice(0, 12);
}

function schoolFrom(text: string): string | null {
  const labelled = text.match(/\b(?:school|university|polytechnic|college)\s*[:\-]\s*([A-Za-z][A-Za-z0-9 &'.,-]{1,80})/i);
  if (labelled?.[1]) return clipPlace(labelled[1]);
  const named = text.match(
    /\b((?:university|polytechnic|college) of [A-Za-z][A-Za-z &'.,-]{1,60}|[A-Za-z][A-Za-z &'.,-]{1,40} university)\b/i,
  );
  return named?.[1] ? clipPlace(named[1]) : null;
}

function cityFrom(text: string): string | null {
  const labelled = text.match(/\b(?:location|based in|city)\s*[:\-]\s*([A-Za-z][A-Za-z .'-]{1,40})/i);
  return labelled?.[1] ? clipPlace(labelled[1]) : null;
}

function graduationYearFrom(text: string): number | null {
  const labelled = text.match(/\b(?:graduat\w*|class of)\s*[:\-]?\s*(20\d{2})\b/i);
  if (!labelled?.[1]) return null;
  const year = Number(labelled[1]);
  if (year < 1990 || year > 2100) return null;
  return year;
}

function linksFrom(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s<>"')]+/gi)) {
    const url = trimUrl(match[0] ?? "");
    if (isProfileLink(url)) found.add(url);
  }
  for (const match of text.matchAll(/(?:^|[\s(])((?:www\.)?(?:linkedin\.com\/in\/|github\.com\/)[A-Za-z0-9][A-Za-z0-9._/-]*)/gi)) {
    const raw = (match[1] ?? "").replace(/^www\./i, "").replace(/[.,)]+$/, "");
    if (!raw) continue;
    const url = trimUrl(`https://${raw}`);
    if (isProfileLink(url)) found.add(url);
  }
  return [...found].slice(0, 6);
}

function trimUrl(value: string): string {
  return value.replace(/[.,)]+$/, "").replace(/\/$/, "");
}

function isProfileLink(url: string): boolean {
  return /linkedin\.com|github\.com|gitlab\.com|behance\.net|dribbble\.com|portfolio/i.test(url);
}

function containsAscii(bytes: Uint8Array, needle: string): boolean {
  const pattern = new TextEncoder().encode(needle);
  if (pattern.length === 0 || bytes.length < pattern.length) return false;
  const last = bytes.length - pattern.length;
  for (let index = 0; index <= last; index += 1) {
    let matched = true;
    for (let offset = 0; offset < pattern.length; offset += 1) {
      if (bytes[index + offset] !== pattern[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function clipPlace(value: string): string | null {
  const place = value.replace(/\s+/g, " ").replace(/[,.]$/, "").trim();
  if (place.length < 2 || place.length > 80) return null;
  return place;
}

function sectionText(lines: string[], heading: RegExp): string | null {
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return null;
  const body: string[] = [];
  const first = lines[start]?.replace(heading, "").replace(/^[\s:\-]+/, "").trim() ?? "";
  if (first) body.push(first);
  for (const line of lines.slice(start + 1)) {
    if (SECTION.test(line)) break;
    body.push(line);
  }
  const text = body.join("\n").trim();
  return text || null;
}
