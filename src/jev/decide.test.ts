import { describe, expect, it } from "vitest";

import { decideJev, routeKind, settle, CONFIDENCE_MIN } from "./decide.js";
import { jevOwnsPlan } from "./turn.js";
import { parseJevDecision, type JevAction } from "./schema.js";

function decision(action: JevAction, confidence = 0.9, missing: string[] = []): string {
  return JSON.stringify({ action, missing_fields: missing, confidence });
}

const MESSAGES: { text: string; replies: string[]; action: JevAction; clarified: boolean }[] = [
  { text: "SWE internships in London", replies: [decision("new_search")], action: "new_search", clarified: false },
  { text: "show me more", replies: [decision("show_more")], action: "show_more", clarified: false },
  { text: "apply to the first one", replies: [decision("apply")], action: "apply", clarified: false },
  { text: "confirm", replies: [decision("confirm_apply")], action: "confirm_apply", clarified: false },
  { text: "cancel that", replies: [decision("cancel")], action: "cancel", clarified: false },
  { text: "what reminders do I have", replies: [decision("manage_reminders")], action: "manage_reminders", clarified: false },
  { text: "how does this bot work", replies: [decision("answer_question")], action: "answer_question", clarified: false },
  { text: "hey how's it going", replies: [decision("chitchat")], action: "chitchat", clarified: false },
  { text: "jobs", replies: [decision("ask_clarification", 0.8, ["title"])], action: "ask_clarification", clarified: true },
  { text: "maybe something in tech", replies: [decision("new_search", 0.4)], action: "ask_clarification", clarified: true },
  { text: "only remote from now on", replies: ["nope", decision("refine_search")], action: "refine_search", clarified: false },
  { text: "at Bloomberg", replies: ["{", "{"], action: "ask_clarification", clarified: true },
  { text: "senior backend in NYC", replies: [decision("new_search", 0.92)], action: "new_search", clarified: false },
  { text: "thanks!", replies: [decision("chitchat", 0.7)], action: "chitchat", clarified: false },
  { text: "what salary is typical for this", replies: [decision("answer_question")], action: "answer_question", clarified: false },
  { text: "more like the last list", replies: [decision("show_more")], action: "show_more", clarified: false },
  { text: "never mind the application", replies: [decision("cancel", 0.88)], action: "cancel", clarified: false },
  { text: "intern or full-time in Berlin", replies: [decision("new_search", 0.2, ["seniority"])], action: "ask_clarification", clarified: true },
  {
    text: "product roles at Kuda",
    replies: [JSON.stringify({ action: "new_search", missing_fields: [], confidence: 0.9, query: "kuda" }), decision("new_search")],
    action: "new_search",
    clarified: false,
  },
  { text: "turn reminders off", replies: [decision("manage_reminders", 0.95)], action: "manage_reminders", clarified: false },
];

describe("Jev decisions", () => {
  it("routes 20 messages, retries invalid JSON once, and asks when confidence is low", async () => {
    expect(MESSAGES).toHaveLength(20);
    expect(CONFIDENCE_MIN).toBe(0.6);
    for (const item of MESSAGES) {
      const replies = [...item.replies];
      const outcome = await decideJev(item.text, async () => replies.shift() ?? "");
      expect(outcome.action, item.text).toBe(item.action);
      expect(outcome.clarified, item.text).toBe(item.clarified);
      expect(replies).toHaveLength(0);
    }
  });

  it("rejects extra fields and keeps chat off the search path", () => {
    expect(parseJevDecision('{"action":"chitchat","missing_fields":[],"confidence":0.9,"query":"x"}').ok).toBe(false);
    const thought = parseJevDecision('<think>secret plan</think>{"action":"chitchat","missing_fields":[],"confidence":0.9}');
    expect(thought.ok).toBe(true);
    if (thought.ok) expect(thought.value.action).toBe("chitchat");
    expect(routeKind("chitchat")).toBe("chat");
    expect(routeKind("answer_question")).toBe("chat");
    expect(routeKind("show_more")).toBe("show");
    expect(routeKind("new_search")).toBe("search");
    const low = settle({ action: "new_search", missing_fields: [], confidence: 0.59 });
    expect(low.clarified).toBe(true);
    expect(low.action).toBe("ask_clarification");
  });

  it("leaves polls, offers, greetings, and commands off the model path", () => {
    expect(jevOwnsPlan("search", true)).toBe(false);
    expect(jevOwnsPlan("greet", false)).toBe(false);
    expect(jevOwnsPlan("job_link", false)).toBe(false);
    expect(jevOwnsPlan("understand", false)).toBe(true);
    expect(jevOwnsPlan("search", false)).toBe(true);
  });
});
