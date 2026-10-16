import { assertNever } from "../assert-never.js";
import { JEV_SYSTEM, parseJevDecision, type JevAction, type JevDecision, type MissingField } from "./schema.js";

/** Below this, the turn asks one question instead of searching. */
export const CONFIDENCE_MIN = 0.6;

export interface JevOutcome {
  action: JevAction;
  missing: MissingField[];
  confidence: number;
  /** Invalid JSON or low confidence. The bot asks once and does not search. */
  clarified: boolean;
}

export type JevComplete = (system: string, user: string) => Promise<string>;

/** One model read, then a single retry. A second invalid reply asks for clarification. */
export async function decideJev(text: string, complete: JevComplete): Promise<JevOutcome> {
  const first = parseJevDecision(await complete(JEV_SYSTEM, text));
  if (first.ok) return settle(first.value);
  const retry = parseJevDecision(
    await complete(JEV_SYSTEM, `${text}\n\nThe previous reply was invalid (${first.reason}). Reply with one JSON object.`),
  );
  if (!retry.ok) return clarify(["title"], 0);
  return settle(retry.value);
}

export function settle(value: JevDecision): JevOutcome {
  if (value.confidence < CONFIDENCE_MIN) return clarify(value.missing_fields, value.confidence);
  if (value.action === "ask_clarification") return clarify(value.missing_fields, value.confidence);
  return {
    action: value.action,
    missing: value.missing_fields,
    confidence: value.confidence,
    clarified: false,
  };
}

function clarify(missing: readonly MissingField[], confidence: number): JevOutcome {
  return {
    action: "ask_clarification",
    missing: missing.length > 0 ? [...missing] : ["title"],
    confidence,
    clarified: true,
  };
}

const RANK_WORD: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
};

/** The apply action has no rank field. The number, when they gave one, is read here. */
export function applyRankFrom(text: string): number | null {
  const word = /\b(first|second|third|fourth|fifth)\b/i.exec(text);
  if (word?.[1]) return RANK_WORD[word[1].toLowerCase()] ?? null;
  const number = /\b(\d{1,2})\b/.exec(text);
  if (!number?.[1]) return null;
  const rank = Number(number[1]);
  if (!Number.isInteger(rank) || rank < 1) return null;
  return rank;
}

export function routeKind(action: JevAction): "search" | "show" | "apply" | "confirm" | "cancel" | "reminders" | "chat" | "ask" {
  switch (action) {
    case "new_search":
    case "refine_search":
      return "search";
    case "show_more":
      return "show";
    case "apply":
      return "apply";
    case "confirm_apply":
      return "confirm";
    case "cancel":
      return "cancel";
    case "manage_reminders":
      return "reminders";
    case "answer_question":
    case "chitchat":
      return "chat";
    case "ask_clarification":
      return "ask";
    default:
      return assertNever(action);
  }
}
