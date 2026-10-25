/**
 * Lightweight product events for the admin report. One row per thing that happened:
 * no message bodies, no names, no phone numbers. The student is an HMAC hash.
 */
import type { Logger } from "../types.js";

export type EventType =
  | "turn"
  | "search"
  | "search_run"
  | "apply_started"
  | "apply_question"
  | "apply_answered"
  | "apply_screenshot"
  | "apply_approved"
  | "apply_submitted"
  | "apply_failed"
  | "people"
  | "log";

export interface EventInput {
  type: EventType;
  /** Raw JID; the store hashes it before saving. */
  student?: string;
  source?: string;
  outcome?: string;
  error?: string;
  ms?: number;
  /** Small JSON-safe object (counts only). */
  detail?: Record<string, unknown>;
}

let sink: ((event: EventInput) => void) | null = null;

export function setEventSink(next: ((event: EventInput) => void) | null): void {
  sink = next;
}

/** Never throws: reporting must not break a student's turn. */
export function recordEvent(event: EventInput): void {
  try {
    sink?.(event);
  } catch {
    // ignore
  }
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const JID = /\b\d{6,}(?::\d+)?@(?:s\.whatsapp\.net|g\.us|lid|c\.us)\b/g;
const PHONE = /\+?\d[\d\s().-]{6,}\d/g;
const SECRETISH = /\b(?:sk|pk|ctxt|ghp|gho|xox[bp]|eyJ)[A-Za-z0-9_.-]{8,}\b/g;
const QUERY = /(https?:\/\/[^\s?#]+)[?#][^\s]*/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** Strips contact details, ids, query strings, and anything key-shaped; clips to `max`. */
export function scrub(value: string, max = 160): string {
  return value
    .replace(QUERY, "$1")
    .replace(JID, "<jid>")
    .replace(EMAIL, "<email>")
    .replace(SECRETISH, "<secret>")
    .replace(UUID, "<id>")
    .replace(PHONE, "<number>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Groups messages that differ only in ids and numbers. */
export function messageShape(value: string): string {
  return scrub(value, 120)
    .replace(/\b\d+(?:\.\d+)?\b/g, "#")
    .replace(/"[^"]{20,}"/g, '"…"');
}

/** ATS or site behind an application URL. */
export function atsOf(url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "unknown";
  }
  const known: Array<[RegExp, string]> = [
    [/greenhouse\.io$/, "Greenhouse"],
    [/lever\.co$/, "Lever"],
    [/myworkdayjobs\.com$|workday\.com$/, "Workday"],
    [/ashbyhq\.com$/, "Ashby"],
    [/smartrecruiters\.com$/, "SmartRecruiters"],
    [/workable\.com$/, "Workable"],
    [/bamboohr\.com$/, "BambooHR"],
    [/linkedin\.com$/, "LinkedIn"],
    [/indeed\.com$/, "Indeed"],
    [/breezy\.hr$/, "Breezy"],
    [/recruitee\.com$/, "Recruitee"],
    [/teamtailor\.com$/, "Teamtailor"],
    [/jobvite\.com$/, "Jobvite"],
    [/icims\.com$/, "iCIMS"],
    [/google\.com$|forms\.gle$/, "Google Forms"],
    [/typeform\.com$/, "Typeform"],
    [/wellfound\.com$|angel\.co$/, "Wellfound"],
    [/ycombinator\.com$/, "YC"],
  ];
  for (const [pattern, name] of known) if (pattern.test(host)) return name;
  return host.split(".").slice(-2).join(".") || "unknown";
}

/** Copies warnings and errors into the events table so the report can count them. */
export function tapLogger(log: Logger): Logger {
  return {
    info: (message: string) => log.info(message),
    warn: (message: string) => {
      recordEvent({ type: "log", outcome: "warn", error: String(message) });
      log.warn(message);
    },
    error: (message: string) => {
      recordEvent({ type: "log", outcome: "error", error: String(message) });
      log.error(message);
    },
  };
}

/** Which part of the system a log line is about. */
export function errorCategory(message: string): string {
  if (/context\.dev|people search|recruiter/i.test(message)) return "Context.dev";
  if (/tinyfish/i.test(message)) return "TinyFish";
  if (/\btreg\b/i.test(message)) return "treg";
  if (/\b(?:llm|model|chat|openrouter|groq|openai|decision|jev|router|deepseek|gemini)\b/i.test(message)) return "LLM";
  if (/\b(?:whatsapp|baileys|socket|connection)\b/i.test(message)) return "WhatsApp";
  if (/\b(?:source|catalog|refresh|ats|board|fetch)\b/i.test(message)) return "Job sources";
  return "Other";
}
