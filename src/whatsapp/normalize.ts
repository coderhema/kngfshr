import { mimeFromName, mimeIsOpaque } from "../cv/extract.js";
import { isBroadcastJid, isGroupJid, preferUserJid } from "../jid.js";
import type { InboundAudio, InboundDocument, InboundMessage, QuotedMessage } from "../types.js";

const MEDIA_WRAPPERS = [
  "ephemeralMessage",
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "documentWithCaptionMessage",
  "editedMessage",
  "associatedChildMessage",
] as const;

export interface RawInbound {
  key?: {
    id?: string | null;
    remoteJid?: string | null;
    remoteJidAlt?: string | null;
    participant?: string | null;
    participantAlt?: string | null;
    fromMe?: boolean | null;
  } | null;
  message?: Record<string, unknown> | null;
  messageTimestamp?: unknown;
}

export function normalizeMessage(raw: RawInbound, now: number): InboundMessage | null {
  const key = raw.key;
  const chatJid = key?.remoteJid ?? "";
  const id = key?.id ?? "";
  if (!chatJid || !id || isBroadcastJid(chatJid)) return null;
  const isGroup = isGroupJid(chatJid);
  const primary = isGroup ? key?.participant : chatJid;
  const alternate = isGroup ? key?.participantAlt : key?.remoteJidAlt;
  const senderJid = preferUserJid(primary, alternate);
  if (!senderJid) return null;
  const edit = readEdit(raw.message ?? null);
  const content = unwrap(edit?.message ?? raw.message ?? null);
  const extracted = content ? readChoice(content) ?? readText(content) : null;
  const document = content ? readDocument(content) : null;
  const audio = content ? readAudio(content) : null;
  if ((!extracted || !extracted.text.trim()) && !document && !audio) return null;
  return {
    id,
    chatJid,
    senderJid,
    text: extracted?.text ?? "",
    mentionedJids: uniqueMentions([...(extracted?.mentions ?? []), ...(audio?.mentions ?? [])]),
    document,
    audio: audio ? { mimetype: audio.mimetype, seconds: audio.seconds } : null,
    isGroup,
    fromMe: Boolean(key?.fromMe),
    timestamp: toMillis(raw.messageTimestamp, now),
    forwarded: content ? readForwarded(content) : false,
    replyTo: content ? readReply(content) : null,
    aliasJid: otherJid(primary, alternate, senderJid),
    editedFromId: edit?.id ?? null,
  };
}

const MESSAGE_EDIT = 14;

function otherJid(primary: string | null | undefined, alternate: string | null | undefined, chosen: string): string | null {
  for (const jid of [primary, alternate]) {
    if (!jid || !jid.includes("@") || jid === chosen) continue;
    return jid;
  }
  return null;
}

function readEdit(message: Record<string, unknown> | null): { id: string; message: Record<string, unknown> } | null {
  if (!message) return null;
  return findEdit(message, 0);
}

function findEdit(message: Record<string, unknown>, depth: number): { id: string; message: Record<string, unknown> } | null {
  if (depth > 6) return null;
  const protocol = asRecord(message.protocolMessage);
  if (protocol && isMessageEdit(protocol.type)) {
    const key = asRecord(protocol.key);
    const id = textField(key?.id);
    const inner = asRecord(protocol.editedMessage);
    if (id && inner) return { id, message: inner };
  }
  for (const key of MEDIA_WRAPPERS) {
    const wrapped = asRecord(message[key]);
    const inner = wrapped ? asRecord(wrapped.message) : null;
    if (!inner) continue;
    const found = findEdit(inner, depth + 1);
    if (found) return found;
  }
  return null;
}

function isMessageEdit(type: unknown): boolean {
  return type === MESSAGE_EDIT || type === "MESSAGE_EDIT" || type === "14";
}

function readChoice(message: Record<string, unknown>): { text: string; mentions: string[] } | null {
  const buttons = asRecord(message.buttonsResponseMessage);
  const buttonId = textField(buttons?.selectedButtonId) || textField(buttons?.selectedDisplayText);
  if (buttonId) return { text: buttonId, mentions: [] };
  const list = asRecord(message.listResponseMessage);
  const single = asRecord(list?.singleSelectReply);
  const rowId = textField(single?.selectedRowId) || textField(list?.title);
  if (rowId) return { text: rowId, mentions: [] };
  const template = asRecord(message.templateButtonReplyMessage);
  const templateId = textField(template?.selectedId) || textField(template?.selectedDisplayText);
  if (templateId) return { text: templateId, mentions: [] };
  const flow = asRecord(asRecord(message.interactiveResponseMessage)?.nativeFlowResponseMessage);
  const flowId = idFromParams(flow?.paramsJson) || textField(flow?.name);
  if (flowId) return { text: flowId, mentions: [] };
  return null;
}

function idFromParams(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const parsed = JSON.parse(value) as unknown;
    const record = asRecord(parsed);
    if (!record) return "";
    return textField(record.id) || textField(record.selected_id) || textField(record.button_id) || textField(record.display_text) || textField(record.title);
  } catch {
    return "";
  }
}

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readText(message: Record<string, unknown>): { text: string; mentions: string[] } | null {
  if (typeof message.conversation === "string" && message.conversation.trim()) {
    return { text: message.conversation, mentions: [] };
  }
  const extended = asRecord(message.extendedTextMessage);
  if (extended && typeof extended.text === "string" && extended.text.trim()) {
    return { text: extended.text, mentions: mentionsFrom(extended) };
  }
  for (const key of ["imageMessage", "videoMessage", "documentMessage", "audioMessage"] as const) {
    const media = asRecord(message[key]);
    if (media && typeof media.caption === "string" && media.caption.trim()) {
      return { text: media.caption, mentions: mentionsFrom(media) };
    }
  }
  return null;
}

function readAudio(message: Record<string, unknown>): (InboundAudio & { mentions: string[] }) | null {
  const audio = asRecord(message.audioMessage);
  if (!audio) return null;
  const mimetype = textField(audio.mimetype).toLowerCase() || "audio/ogg";
  const ptt = audio.ptt === true;
  if (!ptt && !/^audio\/(?:ogg|opus|mpeg|mp3|mp4|aac|webm|wav)\b/.test(mimetype)) return null;
  const seconds = typeof audio.seconds === "number" && Number.isFinite(audio.seconds) ? Math.max(0, audio.seconds) : 0;
  return { mimetype: mimetype.slice(0, 80), seconds, mentions: mentionsFrom(audio) };
}

function readDocument(message: Record<string, unknown>): InboundDocument | null {
  const document = asRecord(message.documentMessage);
  if (document) {
    const fileName = documentFileName(document).slice(0, 180);
    const mimetype = documentMime(document, fileName).slice(0, 160);
    if (fileName || mimetype) return { fileName, mimetype };
  }
  const image = asRecord(message.imageMessage);
  if (!image) return null;
  const mimetype = typeof image.mimetype === "string" ? image.mimetype.trim().toLowerCase() : "image/jpeg";
  if (mimetype !== "image/jpeg" && mimetype !== "image/jpg" && mimetype !== "image/png") return null;
  const ext = mimetype === "image/png" ? "png" : "jpg";
  return { fileName: `cv.${ext}`, mimetype: mimetype === "image/jpg" ? "image/jpeg" : mimetype };
}

export function unwrapMessage(message: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!message) return null;
  let current = message;
  for (let depth = 0; depth < 5; depth += 1) {
    let next: Record<string, unknown> | null = null;
    for (const key of MEDIA_WRAPPERS) {
      const wrapped = asRecord(current[key]);
      const inner = wrapped ? asRecord(wrapped.message) : null;
      if (inner) {
        next = inner;
        break;
      }
    }
    if (!next) break;
    current = next;
  }
  return current;
}

function unwrap(message: Record<string, unknown> | null): Record<string, unknown> | null {
  return unwrapMessage(message);
}

function documentFileName(document: Record<string, unknown>): string {
  const fileName = textField(document.fileName);
  if (fileName) return fileName;
  const title = textField(document.title);
  if (mimeFromName(title)) return title;
  return "";
}

function documentMime(document: Record<string, unknown>, fileName: string): string {
  const mimetype = textField(document.mimetype);
  if (mimeIsOpaque(mimetype)) return mimeFromName(fileName) ?? mimetype;
  return mimetype;
}

function readForwarded(message: Record<string, unknown>): boolean {
  const nodes = [
    message,
    asRecord(message.extendedTextMessage),
    asRecord(message.imageMessage),
    asRecord(message.videoMessage),
    asRecord(message.documentMessage),
    asRecord(message.audioMessage),
  ];
  for (const node of nodes) {
    if (!node) continue;
    const context = asRecord(node.contextInfo);
    if (context?.isForwarded === true) return true;
    if (typeof context?.forwardingScore === "number" && context.forwardingScore > 0) return true;
  }
  return false;
}

function readReply(message: Record<string, unknown>): QuotedMessage | null {
  const nodes = [
    message,
    asRecord(message.extendedTextMessage),
    asRecord(message.imageMessage),
    asRecord(message.videoMessage),
    asRecord(message.documentMessage),
    asRecord(message.audioMessage),
    asRecord(message.buttonsResponseMessage),
    asRecord(message.listResponseMessage),
    asRecord(message.templateButtonReplyMessage),
    asRecord(message.interactiveResponseMessage),
  ];
  for (const node of nodes) {
    if (!node) continue;
    const context = asRecord(node.contextInfo);
    if (!context) continue;
    const id = typeof context.stanzaId === "string" ? context.stanzaId : "";
    const senderJid = typeof context.participant === "string" ? context.participant : "";
    if (id || senderJid) return { id, senderJid, text: quotedBody(context) };
  }
  return null;
}

const QUOTE_LIMIT = 500;

function quotedBody(context: Record<string, unknown>): string {
  const quoted = unwrapMessage(asRecord(context.quotedMessage));
  if (!quoted) return "";
  const extracted = readText(quoted);
  if (extracted?.text) return clipQuote(extracted.text);
  const document = asRecord(quoted.documentMessage);
  if (!document) return "";
  return clipQuote(documentFileName(document));
}

function clipQuote(value: string): string {
  const trimmed = value.trim();
  return trimmed.length <= QUOTE_LIMIT ? trimmed : trimmed.slice(0, QUOTE_LIMIT);
}

function uniqueMentions(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function mentionsFrom(node: Record<string, unknown>): string[] {
  const context = asRecord(node.contextInfo);
  const mentioned = context?.mentionedJid;
  if (!Array.isArray(mentioned)) return [];
  return mentioned.filter((item): item is string => typeof item === "string");
}

function toMillis(value: unknown, now: number): number {
  const numeric = typeof value === "number"
    ? value
    : typeof value === "bigint"
      ? Number(value)
      : typeof value === "object" && value !== null && "toString" in value
        ? Number(String(value))
        : Number.NaN;
  if (!Number.isFinite(numeric) || numeric <= 0) return now;
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}
