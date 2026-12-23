import { stripThink } from "../chat/client.js";
import type { ChatClient } from "../chat/types.js";
import { parseEducation } from "../opportunities/student.js";
import type { EducationLevel } from "../opportunities/types.js";
import { cleanCvText, extractCvFields, type CvFields } from "./extract.js";

const SYSTEM = [
  "Read this CV and fill the JSON schema. Use empty strings and empty arrays when the CV does not say.",
  "level is ond, hnd, bsc, fresh_grad, or empty. gradYear is a four-digit year or empty.",
  "Copy only what is written. Never invent a name, email, phone, school, course, or link.",
].join(" ");

const CV_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: { type: "string" },
    email: { type: "string" },
    phone: { type: "string" },
    location: { type: "string" },
    school: { type: "string" },
    course: { type: "string" },
    level: { type: "string", enum: ["", "ond", "hnd", "bsc", "fresh_grad"] },
    gradYear: { type: "string" },
    skills: { type: "array", items: { type: "string" } },
    experience: { type: "string" },
    links: { type: "array", items: { type: "string" } },
  },
  required: ["name", "email", "phone", "location", "school", "course", "level", "gradYear", "skills", "experience", "links"],
};

/** The chat model first, with a strict schema. Regex fills any email, phone, or link the model left blank. */
export async function interpretCvText(text: string, chat: ChatClient | null): Promise<CvFields> {
  const cleaned = cleanCvText(text);
  const local = extractCvFields(cleaned);
  if (!chat) return local;
  try {
    const completion = await chat.complete({
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: cleaned.slice(0, 12_000) },
      ],
      tools: [],
      responseFormat: { type: "json_schema", json_schema: { name: "cv_fields", strict: true, schema: CV_SCHEMA } },
    });
    return mergeFields(local, completion.content, cleaned);
  } catch {
    return local;
  }
}

export function mergeCvModel(local: CvFields, content: string, source: string): CvFields {
  return mergeFields(local, content, source);
}

function mergeFields(local: CvFields, content: string, source: string): CvFields {
  const record = jsonObject(content);
  if (!record) return local;
  const skills = groundedSkills(textList(record.skills), source);
  const links = groundedLinks(`${textList(record.links)} ${textOf(record.link)}`, source);
  return {
    name: groundedText(textOf(record.name), source) || local.name,
    email: groundedText(textOf(record.email).toLowerCase(), source) || local.email,
    phone: groundedPhone(textOf(record.phone), source) || local.phone,
    education: groundedLevel(textOf(record.level), source) ?? local.education,
    field: groundedText(textOf(record.course) || textOf(record.field), source) || local.field,
    skills: [...new Set([...local.skills, ...skills])].slice(0, 12),
    experience: groundedText(textOf(record.experience), source) || local.experience,
    school: groundedText(textOf(record.school), source) || local.school,
    city: groundedText(textOf(record.location) || textOf(record.city), source) || local.city,
    graduationYear: groundedYear(textOf(record.gradYear) || textOf(record.graduationYear) || textOf(record.graduation_year), source) ?? local.graduationYear,
    links: [...new Set([...local.links, ...links])].slice(0, 6),
  };
}

function jsonObject(content: string): Record<string, unknown> | null {
  const cleaned = stripThink(content);
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function textList(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => textOf(item)).filter(Boolean).join(", ");
  return textOf(value);
}

function groundedText(value: string, source: string): string | null {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.length > 500) return null;
  if (!source.toLowerCase().includes(text.toLowerCase())) return null;
  return text;
}

function groundedPhone(value: string, source: string): string | null {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  if (!source.replace(/\D/g, "").includes(digits)) return null;
  return value.startsWith("+") ? `+${digits}` : `+${digits}`;
}

function groundedLevel(value: string, source: string): EducationLevel | null {
  const parsed = parseEducation(value);
  if (!parsed) return null;
  const fromSource = educationHint(source);
  if (fromSource && fromSource !== parsed) return null;
  if (!fromSource && !source.toLowerCase().includes(value.trim().toLowerCase())) return null;
  return parsed;
}

function educationHint(source: string): EducationLevel | null {
  const value = source.toLowerCase();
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

function groundedYear(value: string, source: string): number | null {
  const match = value.match(/\b(20\d{2})\b/);
  if (!match?.[1] || !source.includes(match[1])) return null;
  const year = Number(match[1]);
  if (year < 1990 || year > 2100) return null;
  return year;
}

function groundedSkills(value: string, source: string): string[] {
  const lower = source.toLowerCase();
  const skills: string[] = [];
  for (const part of value.split(/[,;|/]+/)) {
    const skill = part.trim().toLowerCase();
    if (skill.length < 2 || skill.length > 40) continue;
    if (!lower.includes(skill)) continue;
    skills.push(skill);
  }
  return skills;
}

function groundedLinks(value: string, source: string): string[] {
  const lower = source.toLowerCase();
  const links: string[] = [];
  for (const match of value.matchAll(/https?:\/\/[^\s<>"')]+/gi)) {
    const url = (match[0] ?? "").replace(/[.,]+$/, "").replace(/\/$/, "");
    const path = url.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
    if (!path) continue;
    if (lower.includes(url.toLowerCase()) || lower.includes(path.toLowerCase())) links.push(url);
  }
  return links;
}
