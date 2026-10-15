import { assertNever } from "../assert-never.js";
import type { ChoiceAnswer, DecisionAnswer, NoulAnswer, ScoreAnswer } from "./types.js";

export type DecisionErrorCode = "auth" | "unavailable" | "budget" | "invalid" | "transport";

export class DecisionError extends Error {
  readonly code: DecisionErrorCode;

  constructor(message: string, code: DecisionErrorCode = "unavailable") {
    super(message);
    this.name = "DecisionError";
    this.code = code;
  }
}

export function isDecisionAuthError(error: unknown): boolean {
  return error instanceof DecisionError && error.code === "auth";
}

export function readAnswers(payload: unknown): Record<string, DecisionAnswer> {
  const root = asRecord(payload);
  const answers = root ? asRecord(root.answers) : null;
  if (!answers) throw new DecisionError("The decision API returned no answers.");
  const parsed: Record<string, DecisionAnswer> = {};
  for (const [key, value] of Object.entries(answers)) {
    parsed[key] = readAnswer(value);
  }
  return parsed;
}

export function requireNoul(answers: Record<string, DecisionAnswer>, name: string): NoulAnswer {
  const answer = answers[name];
  if (!answer || answer.type !== "noul") throw new DecisionError(`Missing noul answer ${name}.`);
  return answer;
}

export function requireChoice(
  answers: Record<string, DecisionAnswer>,
  name: string,
  allowed: readonly string[],
): ChoiceAnswer {
  const answer = answers[name];
  if (!answer || answer.type !== "choice" || !allowed.includes(answer.choice)) {
    throw new DecisionError(`Missing choice answer ${name}.`);
  }
  return answer;
}

export function requireScore(answers: Record<string, DecisionAnswer>, name: string): ScoreAnswer {
  const answer = answers[name];
  if (!answer || answer.type !== "score") throw new DecisionError(`Missing score answer ${name}.`);
  return answer;
}

export function answerConfidence(answer: DecisionAnswer): number {
  switch (answer.type) {
    case "noul":
      return Math.max(answer.noul, 1 - answer.noul);
    case "choice":
    case "score":
      return answer.confidence ?? peak(answer.probabilities);
    default:
      return assertNever(answer);
  }
}

function readAnswer(value: unknown): DecisionAnswer {
  const record = asRecord(value);
  const type = record?.type;
  if (type === "noul") {
    const noul = numberField(record?.noul) ?? numberField(record?.probability);
    if (noul === null) throw new DecisionError("A noul answer had no probability.");
    return { type: "noul", noul: clamp01(noul) };
  }
  if (type === "choice") {
    const choice = typeof record?.choice === "string" ? record.choice : typeof record?.answer === "string" ? record.answer : "";
    if (!choice) throw new DecisionError("A choice answer had no option.");
    return {
      type: "choice",
      choice,
      probabilities: probabilityMap(record?.probabilities),
      confidence: optional01(record?.confidence),
    };
  }
  if (type === "score") {
    const score = numberField(record?.score);
    if (score === null) throw new DecisionError("A score answer had no score.");
    return {
      type: "score",
      score,
      probabilities: probabilityMap(record?.probabilities),
      confidence: optional01(record?.confidence),
      legend: legendMap(record?.legend),
    };
  }
  throw new DecisionError("The decision API returned an unknown answer type.");
}

function peak(probabilities: Record<string, number>): number {
  const values = Object.values(probabilities);
  if (values.length === 0) return 0;
  return Math.max(...values);
}

function probabilityMap(value: unknown): Record<string, number> {
  const record = asRecord(value);
  if (!record) return {};
  const parsed: Record<string, number> = {};
  for (const [key, item] of Object.entries(record)) {
    const number = numberField(item);
    if (number !== null) parsed[key] = clamp01(number);
  }
  return parsed;
}

function legendMap(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) return {};
  const parsed: Record<string, string> = {};
  for (const [key, item] of Object.entries(record)) {
    if (typeof item === "string") parsed[key] = item;
  }
  return parsed;
}

function optional01(value: unknown): number | null {
  const number = numberField(value);
  return number === null ? null : clamp01(number);
}

function numberField(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}
