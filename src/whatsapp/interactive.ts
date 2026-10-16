import { createHash, randomBytes } from "node:crypto";

import type { Choice, Reply, ReplyPrompt } from "../types.js";

export type InteractiveMode = "auto" | "on" | "off";
export type Surface = "text" | "buttons" | "list" | "poll";

const CHOICE_TTL_MS = 30 * 60_000;
const LIST_MAX = 10;
const BUTTON_MAX = 3;
const POLL_MAX = 12;
const POLL_NAME_MAX = 200;
const POLL_OPTION_MAX = 80;
const BUTTON_LABEL_MAX = 20;
const LIST_TITLE_MAX = 24;
const LIST_DESCRIPTION_MAX = 72;
const BODY_MAX = 1024;

const UNSUPPORTED_NOTICES = new Set([
  "this message can't be displayed",
  "this message cannot be displayed",
  "waiting for this message. this may take a while.",
  "message type not supported",
]);

export class RenderBook {
  private readonly blocked = new Set<string>();
  private readonly warned = new Set<string>();

  block(jid: string): void {
    this.blocked.add(jid);
  }

  isBlocked(jid: string): boolean {
    return this.blocked.has(jid);
  }

  /** First failure for this chat returns true so the log line is not repeated. */
  noteFailure(jid: string): boolean {
    this.blocked.add(jid);
    if (this.warned.has(jid)) return false;
    this.warned.add(jid);
    return true;
  }
}

interface Remembered {
  at: number;
  choices: Choice[];
}

export class ChoiceBook {
  private readonly rows = new Map<string, Remembered>();

  remember(chatJid: string, senderJid: string, choices: readonly Choice[], now: number): void {
    if (!chatJid || !senderJid || choices.length === 0) return;
    this.rows.set(key(chatJid, senderJid), { at: now, choices: choices.map((choice) => ({ ...choice })) });
  }

  resolve(chatJid: string, senderJid: string, text: string, now: number): string | null {
    const row = this.rows.get(key(chatJid, senderJid));
    if (!row) return null;
    if (now - row.at > CHOICE_TTL_MS) {
      this.rows.delete(key(chatJid, senderJid));
      return null;
    }
    return matchChoice(text, row.choices);
  }
}

export function matchChoice(text: string, choices: readonly Choice[]): string | null {
  const trimmed = text.trim();
  if (!trimmed || choices.length === 0) return null;
  const number = /^#?\s*(\d{1,4})[.)]?$/.exec(trimmed);
  if (number) {
    const index = Number(number[1]) - 1;
    return choices[index]?.id ?? null;
  }
  const folded = trimmed.toLowerCase();
  const byId = choices.find((choice) => choice.id.toLowerCase() === folded);
  if (byId) return byId.id;
  const byLabel = choices.filter((choice) => choice.label.toLowerCase() === folded);
  if (byLabel.length === 1) return byLabel[0]?.id ?? null;
  return null;
}

export function flattenChoices(prompt: ReplyPrompt): Choice[] {
  return prompt.sections.flatMap((section) => section.choices).filter((choice) => choice.id && choice.label);
}

export function withNumbers(body: string, choices: readonly Choice[]): string {
  const lines = choices.map((choice, index) => `• *${index + 1}. ${choice.label}*`);
  const tail = "Reply with a number or a keyword.";
  if (lines.length === 0 || body.includes("Reply with a number to apply")) return body;
  if (lines.every((line) => body.includes(line))) {
    return body.includes(tail) ? body : `${body}\n\n${tail}`;
  }
  return `${body}\n\n${lines.join("\n")}\n${tail}`;
}

export function isUnsupportedNotice(text: string): boolean {
  return UNSUPPORTED_NOTICES.has(text.trim().toLowerCase());
}

export const GROUP_POLL_NOTE = "Votes on this poll are visible to everyone in this chat.";

const PINNED_POLL_IDS = new Set(["more like this", "new search"]);

export function withPollNote(text: string, isGroup: boolean): string {
  if (!isGroup || text.includes(GROUP_POLL_NOTE)) return text;
  const body = text.trimEnd();
  return body ? `${body}\n\n${GROUP_POLL_NOTE}` : GROUP_POLL_NOTE;
}

export function chooseSurface(input: {
  mode: InteractiveMode;
  isGroup: boolean;
  prompt: ReplyPrompt | undefined;
  unsupported: boolean;
  /** False is numbers only. Omitted means polls are allowed. */
  pollsEnabled?: boolean;
}): Surface {
  const choices = input.prompt ? flattenChoices(input.prompt) : [];
  if (!input.prompt || choices.length === 0) return "text";
  const pollsOn = input.pollsEnabled !== false;
  const pollsBlocked = input.mode === "auto" && input.unsupported;
  if (pollsOn && input.prompt.allowPoll && choices.length <= POLL_MAX && !pollsBlocked) return "poll";
  if (input.mode === "off" || (input.mode === "auto" && input.unsupported)) return "text";
  if (input.isGroup && input.mode === "auto") return "text";
  if (input.prompt.kind === "buttons" && choices.length <= BUTTON_MAX) return "buttons";
  if (choices.length <= LIST_MAX) return "list";
  return "text";
}

export interface PollOption {
  name: string;
  id: string;
}

export interface PollPayload {
  name: string;
  values: string[];
  /** 1 = single choice; 0 = any number (WhatsApp multi-select). */
  selectableCount: 0 | 1;
  messageSecret: Uint8Array;
  options: PollOption[];
}

export function pollPayload(reply: Reply): PollPayload | null {
  if (!reply.prompt) return null;
  const choices = pollChoices(flattenChoices(reply.prompt));
  if (choices.length === 0) return null;
  const mention = /^@\d+/.exec(reply.text)?.[0] ?? "";
  const name = [mention, reply.prompt.title].filter(Boolean).join(" ").slice(0, POLL_NAME_MAX);
  const options = choices.map((choice) => ({
    name: choice.label.slice(0, POLL_OPTION_MAX),
    id: choice.id,
  }));
  return {
    name: name || "Choose one",
    values: options.map((option) => option.name),
    selectableCount: reply.prompt.multi ? 0 : 1,
    messageSecret: randomBytes(32),
    options,
  };
}

/** Keep More / New search, then fill the remaining slots with the other choices. WhatsApp allows 12. */
function pollChoices(choices: readonly Choice[]): Choice[] {
  const pinned = choices.filter((choice) => PINNED_POLL_IDS.has(choice.id));
  const rest = choices.filter((choice) => !PINNED_POLL_IDS.has(choice.id));
  const room = Math.max(0, POLL_MAX - pinned.length);
  return [...rest.slice(0, room), ...pinned].slice(0, POLL_MAX);
}

export function choiceIdForVote(selected: readonly Uint8Array[], options: readonly PollOption[], multi = false): string | null {
  const wanted = new Set(selected.map((item) => Buffer.from(item).toString("hex")));
  const hits: string[] = [];
  for (const option of options) {
    const hash = createHash("sha256").update(Buffer.from(option.name)).digest("hex");
    if (!wanted.has(hash)) continue;
    if (!multi) return option.id;
    hits.push(option.id);
  }
  return hits.length > 0 ? hits.join(", ") : null;
}

/**
 * Native-flow interactive message. Baileys 7 has no public buttons or list
 * helper; callers relay this object. WhatsApp often accepts it and then
 * shows nothing on older apps, WhatsApp Web, and in groups.
 */
export function interactiveWire(surface: "buttons" | "list", reply: Reply): Record<string, unknown> | null {
  if (!reply.prompt) return null;
  const choices = flattenChoices(reply.prompt);
  const buttons = surface === "buttons" ? quickReplies(choices) : [singleSelect(reply.prompt, choices)];
  if (buttons.length === 0) return null;
  const contextInfo = contextFor(reply);
  return {
    viewOnceMessage: {
      message: {
        interactiveMessage: {
          body: { text: reply.text.slice(0, BODY_MAX) },
          footer: { text: (reply.prompt.footer ?? "Reply with a number if the buttons do not show.").slice(0, 60) },
          nativeFlowMessage: { buttons },
          ...(contextInfo ? { contextInfo } : {}),
        },
      },
    },
  };
}

export interface PollCipher {
  decrypt(input: {
    encPayload: Uint8Array;
    encIv: Uint8Array;
    pollCreatorJid: string;
    pollMsgId: string;
    pollEncKey: Uint8Array;
    voterJid: string;
  }): readonly Uint8Array[];
}

export interface StoredPoll {
  id: string;
  chatJid: string;
  creatorJid: string;
  /** Every creator JID form known when the poll was sent. A vote may arrive as any of them. */
  creatorJids: string[];
  secret: Uint8Array;
  options: PollOption[];
  createdAt: number;
  /** Multi-select poll: every chosen option is returned, joined by ", ". */
  multi?: boolean;
}

export function sentMessageId(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const key = (result as { key?: { id?: unknown } }).key;
  return typeof key?.id === "string" ? key.id : "";
}

function quickReplies(choices: readonly Choice[]): Array<{ name: string; buttonParamsJson: string }> {
  return choices.slice(0, BUTTON_MAX).map((choice) => ({
    name: "quick_reply",
    buttonParamsJson: JSON.stringify({
      display_text: choice.label.slice(0, BUTTON_LABEL_MAX),
      id: choice.id,
    }),
  }));
}

function singleSelect(prompt: ReplyPrompt, choices: readonly Choice[]): { name: string; buttonParamsJson: string } {
  const rows = choices.slice(0, LIST_MAX);
  const sections = prompt.sections
    .map((section) => ({
      title: section.title.slice(0, LIST_TITLE_MAX) || "Options",
      rows: section.choices
        .filter((choice) => rows.some((row) => row.id === choice.id))
        .map((choice) => ({
          title: choice.label.slice(0, LIST_TITLE_MAX),
          description: (choice.description ?? "").slice(0, LIST_DESCRIPTION_MAX),
          id: choice.id,
        })),
    }))
    .filter((section) => section.rows.length > 0);
  return {
    name: "single_select",
    buttonParamsJson: JSON.stringify({
      title: prompt.buttonText.slice(0, BUTTON_LABEL_MAX) || "Choose",
      sections: sections.length > 0 ? sections : [{ title: "Options", rows: rows.map((choice) => ({ title: choice.label.slice(0, LIST_TITLE_MAX), id: choice.id })) }],
    }),
  };
}

function contextFor(reply: Reply): Record<string, unknown> | null {
  const mentionedJid = reply.mentions?.filter(Boolean) ?? [];
  const quote = reply.quote;
  if (!quote && mentionedJid.length === 0) return null;
  return {
    ...(mentionedJid.length > 0 ? { mentionedJid } : {}),
    ...(quote
      ? {
          stanzaId: quote.id,
          participant: quote.senderJid,
          remoteJid: quote.chatJid,
          quotedMessage: { conversation: quote.preview },
        }
      : {}),
  };
}

function key(chatJid: string, senderJid: string): string {
  return `${chatJid}|${senderJid}`;
}
