import { DecisionError } from "./parse.js";
import type { DecisionQuestion, DecisionRequest, DecisionState } from "./types.js";

/** Jev's input window: state plus every question, and state plus the longest question. */
export const JEV_TOTAL_TOKENS = 64_000;
export const JEV_QUESTION_TOKENS = 32_000;

const CHARS_PER_TOKEN = 4;

export function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / CHARS_PER_TOKEN);
}

export function fitsJevBudget(state: DecisionState, questions: Record<string, DecisionQuestion>): boolean {
  if (estimateTokens({ state, questions }) > JEV_TOTAL_TOKENS) return false;
  for (const question of Object.values(questions)) {
    if (estimateTokens({ state, question }) > JEV_QUESTION_TOKENS) return false;
  }
  return true;
}

/** Shorten long state text until the request fits Jev's token budgets. */
export function fitJevBudget(request: DecisionRequest): DecisionRequest {
  let state = request.state;
  if (fitsJevBudget(state, request.questions)) return request;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const next = shrinkState(state);
    if (JSON.stringify(next).length >= JSON.stringify(state).length) break;
    state = next;
    if (fitsJevBudget(state, request.questions)) return { state, questions: request.questions };
  }
  throw new DecisionError("The decision request exceeded the 64k token budget.", "budget");
}

function shrinkState(state: DecisionState): DecisionState {
  if (typeof state === "string") return state.slice(0, Math.floor(state.length * 0.7));
  if (Array.isArray(state)) {
    if (state.length > 1) return state.slice(0, state.length - 1);
    const only = state[0];
    return only === undefined ? state : [shrinkUnknown(only)];
  }
  if (state && typeof state === "object") return shrinkRecord(state);
  return state;
}

function shrinkRecord(record: Record<string, unknown>): Record<string, unknown> {
  let longestKey = "";
  let longest = 0;
  for (const [key, value] of Object.entries(record)) {
    const size = typeof value === "string" ? value.length : JSON.stringify(value).length;
    if (size > longest) {
      longest = size;
      longestKey = key;
    }
  }
  if (!longestKey) return record;
  const value = record[longestKey];
  return { ...record, [longestKey]: shrinkUnknown(value) };
}

function shrinkUnknown(value: unknown): unknown {
  if (typeof value === "string") return value.slice(0, Math.floor(value.length * 0.7));
  if (Array.isArray(value)) return shrinkState(value);
  if (value && typeof value === "object") return shrinkRecord(value as Record<string, unknown>);
  return value;
}
