import type { SearchDraft, SearchTurn } from "../jobs/search-draft.js";
import { isSensitiveIntent, type IntentRoute } from "./intent.js";

/**
 * What the bot already knows about a free-text turn before any model call.
 * The bot computes every fact. planTurn only orders them, so the order lives in one place.
 */
export interface TurnFacts {
  /** "keep" after the delete warning. */
  keep: boolean;
  /** An application intake is waiting for this student's answers. */
  collecting: boolean;
  /** The message is only a job URL. */
  bareJobLink: boolean;
  /** A job URL, "check this job", or "apply to this". */
  jobLink: boolean;
  /** A long forwarded post in a private chat. */
  forwardedPost: boolean;
  blank: boolean;
  /** The remembered search widened the way the last miss offered, when this turn is a bare yes. */
  offer: SearchDraft | null;
  greeting: boolean;
  /** An interview or a new job, not a search. */
  moment: "interview" | "celebration" | null;
  /** The slot memory's answer: search now, ask once, show the function menu, or pass. */
  slots: SearchTurn;
  /** This student's search is still running. */
  searching: boolean;
}

export type TurnPlan =
  | { kind: "keep" }
  | { kind: "intake" }
  | { kind: "job_link" }
  | { kind: "check_post" }
  | { kind: "blank" }
  | { kind: "greet" }
  | { kind: "moment"; mood: "interview" | "celebration" }
  /** "Still waiting?" while their search runs. */
  | { kind: "still_searching" }
  | { kind: "search"; draft: SearchDraft }
  | { kind: "ask"; draft: SearchDraft; text: string }
  | { kind: "menu"; draft: SearchDraft; text: string }
  /** Nothing local matched. Route the intent, then the chat model or a command. */
  | { kind: "understand" };

/** The one ordered decision for a free-text student turn. */
export function planTurn(facts: TurnFacts): TurnPlan {
  if (facts.keep) return { kind: "keep" };
  if (facts.collecting && !facts.bareJobLink) return { kind: "intake" };
  if (facts.jobLink) return { kind: "job_link" };
  if (facts.forwardedPost) return { kind: "check_post" };
  if (facts.blank) return { kind: "blank" };
  if (facts.offer) {
    if (facts.offer.hold.trim()) {
      const text = facts.offer.hold;
      return { kind: "ask", draft: { ...facts.offer, hold: "" }, text };
    }
    return { kind: "search", draft: facts.offer };
  }
  if (facts.searching && facts.slots.action === "pass") return { kind: "still_searching" };
  if (facts.greeting) return { kind: "greet" };
  if (facts.moment) return { kind: "moment", mood: facts.moment };
  switch (facts.slots.action) {
    case "pass":
      return { kind: "understand" };
    case "search":
      return { kind: "search", draft: facts.slots.draft };
    case "ask":
      return { kind: "ask", draft: facts.slots.draft, text: facts.slots.text };
    case "menu":
      return { kind: "menu", draft: facts.slots.draft, text: facts.slots.text };
    default: {
      const never: never = facts.slots;
      return never;
    }
  }
}

export type UnderstoodPlan =
  /** A private action asked in a group. The command runs and moves the answer to a private chat. */
  | { kind: "private_intent" }
  | { kind: "chat"; route: IntentRoute }
  | { kind: "intent" }
  | { kind: "unknown" };

/** After routing: the chat model for open talk, a command for a confident intent, and "didn't catch" otherwise. */
export function planUnderstood(
  route: IntentRoute,
  facts: { isGroup: boolean; hasChat: boolean; rulesSaidChat: boolean; askAt: number },
): UnderstoodPlan {
  if (facts.isGroup && isSensitiveIntent(route.intent)) return { kind: "private_intent" };
  // Local rules leave unmatched text as "chat". A decision label must not skip the model for it.
  if (facts.hasChat && (route.needsLlm || route.intent === "chat" || facts.rulesSaidChat)) {
    return { kind: "chat", route: facts.rulesSaidChat ? { ...route, intent: "chat", needsLlm: true } : route };
  }
  if (route.intent !== "chat" && (route.confidence >= facts.askAt || !route.needsLlm)) return { kind: "intent" };
  return { kind: "unknown" };
}

/** Model text that says a search is happening. Only a real search_jobs call may say that. */
export function announcesSearch(text: string): boolean {
  if (/https?:\/\//i.test(text)) return false;
  return /\b(?:searching|i'?m\s+(?:looking|checking|searching)|let\s+me\s+(?:find|check|look|search|pull)|one\s+moment|hang\s+on|give\s+me\s+a\s+(?:sec|second|moment)|pulling\s+up|fetching|on\s+it)\b/i.test(text);
}

/** Model text that asks for a search slot: which role or place, internship or job, or a remote preference. */
export function asksForSlot(text: string): boolean {
  if (!text.includes("?")) return false;
  return [
    /\b(?:what|which)\s+(?:role|roles|city|country|location|field|company|kind|type)\b/i,
    /\bany\s+(?:city|country|location|place|remote)\b/i,
    /\bwhere\s+(?:should|do|would)\b/i,
    /\b(?:internships?|full[\s-]?time(?:\s+jobs?)?|jobs?)\s*,?\s*(?:or|vs\.?)\s+(?:internships?|full[\s-]?time|jobs?|both)\b/i,
    /\bremote\s+(?:preference|or\s+(?:on[\s-]?site|in[\s-]person|hybrid))\b/i,
  ].some((pattern) => pattern.test(text));
}
