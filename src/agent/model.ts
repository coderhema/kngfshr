/**
 * BrowserAgentModel backed by the chat model.
 *
 * One call per decision: the model sees the goal, the page snapshot, and what it
 * already did, and answers with exactly one JSON action. Malformed output is a
 * give_up, never a guess.
 */

import type { ChatWireMessage } from "../chat/types.js";
import type { BrowserAction, BrowserAgentModel } from "./browser-agent.js";

export type CompleteFn = (input: { messages: ChatWireMessage[]; thinking?: boolean }) => Promise<{ content: string }>;

const SYSTEM = [
  "You are driving a web browser one action at a time to fill a job application form.",
  "You see a compact snapshot: the URL, the page text, and numbered controls with their kind, label, value, required/disabled/checked flags, and select options.",
  "Think first about what the form still needs and which single action makes the most progress, then answer with ONE JSON object and nothing else, using one of these shapes:",
  '{"kind":"click","ref":"3"}',
  '{"kind":"fill","ref":"4","value":"ada@example.com"}',
  '{"kind":"select","ref":"5","value":"Nigeria"}',
  '{"kind":"check","ref":"6"}',
  '{"kind":"uncheck","ref":"7"}',
  '{"kind":"press","value":"Enter"}',
  '{"kind":"done","why":"the form is filled and ready"}',
  '{"kind":"give_up","why":"why it cannot continue"}',
  "Rules:",
  "- ref is the number in brackets from the CONTROLS list. Never invent one.",
  "- Fill every empty required field whose answer is in the student details. Use the details exactly; never invent a name, date, degree, or contact.",
  "- Match the control to its label. Email goes in email fields, phone in tel fields, full name in name fields, and long answers in textareas.",
  "- For a select or radio group, pick the option that matches the details, spelling it as the form offers it.",
  "- Tick consent, terms, or privacy checkboxes when they are required. Never tick newsletter, marketing, or job-alert boxes.",
  "- Open a collapsed section or accordion when the form fields are hidden inside it, then read the page again.",
  "- Multi-step forms may use Next or Continue; a human still confirms the final Submit, Apply, or Send click. Never click a Submit, Apply, Send, or Continue-to-submit button.",
  "- Do not overwrite a field that already holds the right value. Skip optional fields you cannot answer, and give_up if a required fact is missing rather than guessing.",
  "- Every fill, select, check, and uncheck is read back from the page. If DID SO FAR reports a read-back mismatch, do not repeat the same value blindly; try a value the form accepts or give_up.",
  "- Never type a password. If a login, account, or captcha blocks the page, give_up and say so.",
  "- If the same action already failed in DID SO FAR, do not repeat it.",
].join("\n");

export class ChatBrowserModel implements BrowserAgentModel {
  constructor(
    private readonly complete: CompleteFn,
    private readonly options: { thinking?: boolean } = {},
  ) {}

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
    const first = await this.complete({ messages, thinking: this.options.thinking });
    const action = parseAction(first.content);
    // A model that reasons past its token budget answers with no JSON at all. Ask once more, briefly.
    if (action.kind !== "give_up" || /\{[\s\S]*\}/.test(first.content)) return action;
    const second = await this.complete({
      thinking: this.options.thinking,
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
    case "check":
    case "uncheck":
      return ref ? { kind: raw.kind, ref, ...(why ? { why } : {}) } : { kind: "give_up", why: "No control ref." };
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
