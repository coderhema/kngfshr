export interface FounderDraftInput {
  studentName: string;
  school: string;
  field: string;
  skills: string;
  graduationYear: number | null;
  company: string;
  role: string;
  founder: string;
  /** Posting snippet. */
  news: string;
  /** A real recent headline about the company (from Exa), or empty. Never invented. */
  companyNews?: string;
}

export const MAX_DRAFT_WORDS = 120;

export function draftFounderEmail(input: FounderDraftInput): { subject: string; body: string } {
  const student = clean(input.studentName) || "A student";
  const company = clean(input.company) || "your company";
  const role = clean(input.role) || "open role";
  const founder = founderName(input.founder);
  const study = studyLine(input);
  const skills = clean(input.skills);
  const headline = clean(input.companyNews ?? "").replace(/[.\s]+$/, "").slice(0, 160);
  const news = headline ? `I read "${headline}" and saw the ${role} role at ${company}.` : newsLine(input.news, role, company);
  const subject = `${student} — ${role} at ${company}`.slice(0, 120);
  const skillLine = skills ? `I've worked with ${skills.slice(0, 120)}. ` : "";
  const body = [
    `Hi ${founder},`,
    "",
    `I'm ${student}${study}. ${news}`,
    "",
    `${skillLine}I'd like to help with the ${role} role.`,
    "",
    "Would you be open to a short reply on whether it's still open?",
    "",
    student,
  ].join("\n");
  return { subject, body: capWords(body, MAX_DRAFT_WORDS) };
}

/** First two sentences, so the student can ask for a shorter note. */
export function shortenEmail(body: string): string {
  const sentences = body
    .replace(/\s+/g, " ")
    .split(/(?<=[.?!])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (sentences.length <= 2) return body.trim();
  return sentences.slice(0, 2).join(" ");
}

/** Keeps the greeting, the ask and the sign-off; trims the middle when the note runs long. */
export function capWords(body: string, max: number): string {
  if (body.split(/\s+/).filter(Boolean).length <= max) return body;
  const lines = body.split("\n");
  while (lines.join(" ").split(/\s+/).filter(Boolean).length > max) {
    const index = lines.findIndex((line, i) => i > 1 && line.startsWith("I've worked"));
    if (index > 0) {
      lines[index] = lines[index]!.replace(/^I've worked with [^.]*\. /, "");
      continue;
    }
    const words = lines[2]!.split(" ");
    if (words.length <= 8) break;
    lines[2] = `${words.slice(0, words.length - 5).join(" ")}.`;
  }
  return lines.join("\n");
}

function studyLine(input: FounderDraftInput): string {
  const field = clean(input.field);
  const school = clean(input.school);
  const year = input.graduationYear && input.graduationYear > 1990 ? `, graduating ${input.graduationYear}` : "";
  if (field && school) return `, studying ${field} at ${school}${year}`;
  if (school) return `, at ${school}${year}`;
  if (field) return `, studying ${field}${year}`;
  return year;
}

function newsLine(news: string, role: string, company: string): string {
  const extra = clean(news)
    .replace(/open on the yc jobs page\.?/i, "")
    .replace(EMAIL, "")
    .trim();
  const base = `I saw the ${role} role at ${company}.`;
  if (!extra || extra.length < 8) return base;
  return `${base} The posting mentions ${extra.slice(0, 160)}.`;
}

function founderName(value: string): string {
  const cleaned = clean(value).replace(/\s*[·•|]\s*.*$/, "").trim();
  const first = cleaned.split(" ")[0] ?? "";
  if (!first || first.length < 2 || EMAIL.test(first)) return "there";
  return first;
}

function clean(value: string): string {
  return value.replace(EMAIL, "").replace(/\s+/g, " ").trim();
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
