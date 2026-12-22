/**
 * BrowserAgentModel backed by the chat model.
 *
 * One call per decision: the model sees the goal, the page snapshot, and what it
 * already did, and answers with exactly one JSON action. Malformed output is a
 * give_up, never a guess.
 */

import type { ChatWireMessage } from "../chat/types.js";
import type { BrowserAction, BrowserAgentModel } from "./browser-agent.js";

export type CompleteFn = (input: { messages: ChatWireMessage[] }) => Promise<{ content: string }>;

const SYSTEM = [
  "You are driving a web browser one action at a time to fill a job application form.",
  "You see a compact snapshot: the URL, the page text, and numbered controls.",
  "Answer with ONE JSON object and nothing else, using one of these shapes:",
  '{"kind":"click","ref":"3"}',
  '{"kind":"fill","ref":"4","value":"ada@example.com"}',
  '{"kind":"select","ref":"5","value":"Nigeria"}',
  '{"kind":"press","value":"Enter"}',
  '{"kind":"done","why":"the form is filled and ready"}',
  '{"kind":"give_up","why":"why it cannot continue"}',
  "Rules:",
  "- ref is the number in brackets from the CONTROLS list. Never invent one.",
  "- Never click a button whose name is Submit, Apply, Send, or Continue-to-submit; a human confirms that.",
  "- Never type a password. If a login or captcha blocks the page, give_up and say so.",
  "- Prefer filling empty required fields from the goal's details, then done.",
  "- If the same action already failed in DID SO FAR, do not repeat it.",
].join("\n");

export class ChatBrowserModel implements BrowserAgentModel {
  constructor(private readonly complete: CompleteFn) {}

  async decide(input: { goal: string; history: readonly string[]; snapshot: string }): Promise<BrowserAction> {
    const messages: ChatWireMessage[] = [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content: [
          `GOAL: ${input.goal}`,
          "",
          "PAGE:",
          input.snapshot,
          "",
          "DID SO FAR:",
          input.history.length > 0 ? input.history.join("\n") : "(nothing)",
          "",
          "One action as JSON.",
        ].join("\n"),
      },
    ];
    const first = await this.complete({ messages });
    const action = parseAction(first.content);
    // A model that reasons past its token budget answers with no JSON at all. Ask once more, briefly.
    if (action.kind !== "give_up" || /\{[\s\S]*\}/.test(first.content)) return action;
    const second = await this.complete({
      messages: [
        ...messages,
        { role: "assistant", content: first.content.trim() || "(empty reply)" },
        { role: "user", content: "Return only one JSON object with a kind, like {\"kind\":\"fill\",\"ref\":\"1\",\"value\":\"Ada\"}." },
      ],
    });
    return parseAction(second.content);
  }
}

/** The first JSON object in the reply, validated into a BrowserAction. */
export function parseAction(text: string): BrowserAction {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { kind: "give_up", why: "The model did not return an action." };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(match[0]) as Record<string, unknown>;
  } catch {
    return { kind: "give_up", why: "The model returned invalid JSON." };
  }
  const ref = typeof raw.ref === "string" ? raw.ref.trim() : "";
  const value = typeof raw.value === "string" ? raw.value : "";
  const why = typeof raw.why === "string" ? raw.why.slice(0, 200) : undefined;
  switch (raw.kind) {
    case "click":
      return ref ? { kind: "click", ref, ...(why ? { why } : {}) } : { kind: "give_up", why: "No control ref." };
    case "fill":
    case "select":
      return ref && value ? { kind: raw.kind, ref, value, ...(why ? { why } : {}) } : { kind: "give_up", why: "No ref or value." };
    case "press":
      return value ? { kind: "press", value, ...(why ? { why } : {}) } : { kind: "give_up", why: "No key." };
    case "done":
      return { kind: "done", ...(why ? { why } : {}) };
    case "give_up":
      return { kind: "give_up", ...(why ? { why } : {}) };
    default:
      return { kind: "give_up", why: "Unknown action." };
  }
}
