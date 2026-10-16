import { ChatError, stripThink } from "../chat/client.js";
import type { ChatClient } from "../chat/types.js";

/** Reads answers to the listed questions from a free-form reply. Null when it could not read any. */
export type AnswerReader = (text: string, labels: readonly string[]) => Promise<Record<string, string> | null>;

export const ANSWER_READ_TIMEOUT_MS = 5_000;

const BULLET = /^\s*(?:[-*•–—]|\(?\d{1,2}[.):]|\(?[a-z][.)])\s+/i;
const INLINE_NUMBER = /(?:^|\s)\(?(\d{1,2})[.)]\s+/g;

/**
 * Splits a reply into one answer per question: a dash list, a numbered list (on separate lines or
 * inline like "1. x 2. y"), or one answer per line. A single plain line comes back as one item.
 */
export function splitListAnswers(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  if (lines.length === 1) {
    const inline = inlineNumbered(lines[0] ?? "");
    if (inline.length >= 2) return inline;
    const dashed = collapsedDashes(lines[0] ?? "");
    if (dashed.length >= 2) return dashed;
    return [stripBullet(lines[0] ?? "")];
  }
  return lines.map((line) => stripBullet(line)).filter(Boolean);
}

/** "- a - b - c": a dash list whose line breaks were lost. Only when it opens with a dash. */
function collapsedDashes(line: string): string[] {
  if (!/^\s*[-•]\s+/.test(line)) return [];
  return line
    .replace(/^\s*[-•]\s+/, "")
    .split(/\s+[-•]\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function stripBullet(line: string): string {
  return line.replace(BULLET, "").trim();
}

/** "1. Lagos 2. 2 weeks 3) N/A" -> three answers. Only when the numbers run 1, 2, 3... in order. */
function inlineNumbered(line: string): string[] {
  const marks = [...line.matchAll(INLINE_NUMBER)];
  if (marks.length < 2) return [];
  if (!marks.every((mark, index) => Number(mark[1]) === index + 1)) return [];
  const items: string[] = [];
  for (let index = 0; index < marks.length; index += 1) {
    const mark = marks[index];
    const next = marks[index + 1];
    if (!mark || mark.index === undefined) return [];
    const start = mark.index + mark[0].length;
    const end = next?.index ?? line.length;
    items.push(line.slice(start, end).trim());
  }
  return items.filter(Boolean);
}

/**
 * True when a reply is clearly several answers: a dash or numbered list, or exactly one plain
 * line per open question. A two-line answer to one text question is not a list.
 */
export function looksLikeAnswerList(text: string, questions: number): boolean {
  if (questions < 2) return false;
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length >= 2 && lines.filter((line) => BULLET.test(line)).length >= 2) return true;
  if (lines.length === 1) return splitListAnswers(lines[0] ?? "").length >= 2;
  return lines.length === questions;
}

/** Answers that mean "not now", so the question stays open. */
export function isSkipAnswer(value: string): boolean {
  return /^(?:skip|pass|\?+|-+|later|idk|i don'?t know)$/i.test(value.trim());
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["answers"],
  properties: {
    answers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["question", "answer"],
        properties: {
          question: { type: "integer", description: "1-based number of the question being answered." },
          answer: { type: "string", description: "The student's answer, copied from their message. Empty when not answered." },
        },
      },
    },
  },
};

const SYSTEM = [
  "A student is answering numbered job-application questions in one WhatsApp message.",
  "Match each answer in the message to its question number.",
  "Copy the student's own words. Never invent, guess, or fill in an answer they did not give.",
  "Leave out questions they did not answer.",
].join(" ");

/** Chat-model fallback for replies the list parser can't line up. Keeps only answers grounded in the message. */
export function modelAnswerReader(client: ChatClient, timeoutMs = ANSWER_READ_TIMEOUT_MS): AnswerReader {
  return async (text, labels) => {
    if (labels.length === 0 || !text.trim()) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref?.();
    });
    try {
      const questions = labels.map((label, index) => `${index + 1}. ${label}`).join("\n");
      const completion = await Promise.race([
        client.complete({
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content: `Questions:\n${questions}\n\nStudent message:\n${text.slice(0, 1500)}` },
          ],
          tools: [],
          responseFormat: { type: "json_schema", json_schema: { name: "missing_answers", strict: true, schema: SCHEMA } },
        }),
        timeout,
      ]);
      return completion ? validateModelAnswers(completion.content, text, labels) : null;
    } catch (error) {
      if (error instanceof ChatError) return null;
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Label -> answer, keeping only answers whose words appear in the student's message. */
export function validateModelAnswers(content: string, utterance: string, labels: readonly string[]): Record<string, string> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripThink(content));
  } catch {
    return null;
  }
  const answers = parsed && typeof parsed === "object" ? (parsed as { answers?: unknown }).answers : null;
  if (!Array.isArray(answers)) return null;
  const haystack = squash(utterance);
  const out: Record<string, string> = {};
  for (const item of answers) {
    if (!item || typeof item !== "object") continue;
    const record = item as { question?: unknown; answer?: unknown };
    const index = typeof record.question === "number" ? record.question - 1 : -1;
    const label = labels[index];
    const answer = typeof record.answer === "string" ? record.answer.trim().slice(0, 500) : "";
    if (!label || !answer || isSkipAnswer(answer)) continue;
    if (!haystack.includes(squash(answer))) continue;
    out[label] = answer;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function squash(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const YES = /^(?:yes|yeah|yep|yup|sure|of course|definitely|absolutely|correct|true|i do|i am|i have|i accept|i agree|i can|i will|accept|agree)\b/i;
const NO = /^(?:no|nope|nah|not|never|false|i don'?t|i do not|i am not|i haven'?t|i have not|i can'?t|i cannot|i won'?t)\b/i;
const YES_NO_QUESTION = /^(?:do|does|did|are|is|was|were|have|has|had|can|could|will|would|should|may)\b/i;

function yearsIn(text: string): { years: number; plus: boolean } | null {
  const match = text.match(/(\d+(?:\.\d+)?)\s*(\+)?\s*(?:years?|yrs?)\b/i);
  return match ? { years: Number(match[1]), plus: Boolean(match[2]) } : null;
}

/** Yes or No for a yes/no question, using a "3+ years" bar when the question sets one. Empty when unclear. */
export function yesNoAnswer(label: string, answer: string): "Yes" | "No" | "" {
  const value = answer.trim().replace(/^[-*•\s]+/, "");
  const bar = yearsIn(label);
  const have = yearsIn(value);
  if (bar && have) return have.years >= bar.years ? "Yes" : "No";
  if (NO.test(value)) return "No";
  if (YES.test(value)) return "Yes";
  return "";
}

/**
 * Fits a student's answer to the question: the closest listed option when there are options,
 * Yes/No for a yes/no question, otherwise their words as given.
 */
export function fitAnswer(label: string, value: string, options: readonly string[] = []): string {
  // "2. Yes": the number is the student's question number, not part of the answer.
  const answer = value.trim().replace(/^\(?\d{1,2}[.)]\s+(?=\S)/, "").trim();
  if (!answer) return "";
  if (options.length > 0) return listOptions(label, answer, options) || closestOption(label, answer, options) || plainYesNo(answer) || answer;
  if (YES_NO_QUESTION.test(label.trim())) return yesNoAnswer(label, answer) || answer;
  return plainYesNo(answer) || answer;
}

const OPEN_QUESTION = /^(?:what|which|why|how|describe|tell|list|explain|share|please describe|please list)\b/i;

/**
 * "Yes I accept GDPR" -> "Yes". Only when the words after yes/no just restate it
 * ("I accept", "I agree", "I do"). "Yes (H-1B)" keeps its qualifier. Never adds a claim.
 */
function plainYesNo(answer: string): string {
  const match = answer.match(/^(yes|no)\b[\s,.!:;—–-]*(.*)$/i);
  if (!match) return "";
  const word = (match[1] ?? "").toLowerCase() === "yes" ? "Yes" : "No";
  const rest = (match[2] ?? "").trim();
  if (!rest) return word;
  if (/^(?:i\s+)?(?:accept|agree|consent|confirm|acknowledge|do|am|have|can|will|understand)\b/i.test(rest) && rest.split(/\s+/).length <= 8) return word;
  return "";
}

/** "TigerQL, Databricks" against a list of options: each part to its option, only when every part fits. */
function listOptions(label: string, answer: string, options: readonly string[]): string {
  const parts = answer.split(/\s*(?:,|;|\/|\band\b)\s*/i).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return "";
  const fitted = parts.map((part) => closestOption(label, part, options));
  if (fitted.some((option) => !option)) return "";
  return [...new Set(fitted)].join(", ");
}

export function isOpenQuestion(label: string): boolean {
  return OPEN_QUESTION.test(label.trim());
}

function closestOption(label: string, answer: string, options: readonly string[]): string {
  const folded = squash(answer);
  const exact = options.find((option) => squash(option) === folded);
  if (exact) return exact;
  const polarity = yesNoAnswer(label, answer);
  if (polarity) {
    // Pick a Yes/No option only when exactly one fits. Two "Yes — ..." options make different
    // claims (lives nearby vs willing to relocate); choosing one for a bare "Yes" would invent it.
    const matches = options.filter((option) => new RegExp(`^${polarity}\\b`, "i").test(option.trim()));
    if (matches.length === 1) {
      const only = matches[0] ?? "";
      if (squash(only) === polarity.toLowerCase() || !/^(?:yes|no)$/i.test(squash(answer))) return only;
      if (only.trim().split(/\s+/).length <= 4) return only;
      return "";
    }
    if (matches.length > 1) return "";
  }
  const have = yearsIn(answer) ?? (/^\d+(?:\.\d+)?$/.test(answer) ? { years: Number(answer), plus: false } : null);
  if (have) {
    const ranged = options
      .map((option) => ({ option, range: optionRange(option) }))
      .filter((item): item is { option: string; range: { low: number; high: number } } => item.range !== null);
    const fit = ranged.find((item) => have.years >= item.range.low && have.years <= item.range.high);
    if (fit) return fit.option;
  }
  const words = new Set(folded.split(" ").filter((word) => word.length > 2));
  let best = "";
  let bestScore = 0;
  for (const option of options) {
    const optionWords = squash(option).split(" ").filter((word) => word.length > 2);
    const shared = optionWords.filter((word) => words.has(word) || [...words].some((own) => own.startsWith(word) || word.startsWith(own))).length;
    const score = optionWords.length > 0 ? shared / optionWords.length : 0;
    if (score > bestScore) {
      bestScore = score;
      best = option;
    }
  }
  return bestScore >= 0.5 ? best : "";
}

/** "1-2 years" -> 1..2, "3+ years" -> 3..inf, "Less than 1 year" -> 0..0.99, "None" -> 0..0. */
function optionRange(option: string): { low: number; high: number } | null {
  const text = option.toLowerCase();
  if (/\b(none|no experience)\b/.test(text)) return { low: 0, high: 0 };
  const less = text.match(/(?:less than|under|<)\s*(\d+)/);
  if (less) return { low: 0, high: Number(less[1]) - 0.01 };
  const span = text.match(/(\d+)\s*(?:-|–|to)\s*(\d+)/);
  if (span) return { low: Number(span[1]), high: Number(span[2]) };
  const plus = text.match(/(\d+)\s*\+|(\d+)\s*(?:or more|and above)/);
  if (plus) return { low: Number(plus[1] ?? plus[2]), high: Number.POSITIVE_INFINITY };
  return null;
}
