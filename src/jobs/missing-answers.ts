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
    return [stripBullet(lines[0] ?? "")];
  }
  return lines.map((line) => stripBullet(line)).filter(Boolean);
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
