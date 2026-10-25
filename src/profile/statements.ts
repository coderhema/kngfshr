/**
 * Plain-language profile edits: "I'm now in Abuja", "I prefer remote", "I graduate 2027".
 * Cheap rules handle the common shapes; the chat model reads the rest, and only values whose words
 * appear in the student's own message are kept.
 */
import { ChatError, stripThink } from "../chat/client.js";
import type { ChatClient } from "../chat/types.js";
import { PROFILE_FIELDS, isSecretLabel, type ProfileFieldKey } from "./fields.js";
import type { ProfileUpdate } from "./edit.js";

export type ProfileReader = (text: string) => Promise<ProfileUpdate[] | null>;

const QUOTES = /[\u2018\u2019\u02bc`]/g;

/** A first-person statement about themselves. Questions and job asks are not. */
export function looksLikeProfileStatement(raw: string): boolean {
  const text = raw.replace(QUOTES, "'").trim();
  if (!text || text.length > 300 || /\?\s*$/.test(text)) return false;
  if (/^(?:can|could|would|will|do|does|is|are|what|which|who|how|where|when|why|find|search|show|look)\b/i.test(text)) return false;
  return STATEMENT.some((pattern) => pattern.test(text));
}

const STATEMENT: RegExp[] = [
  /\b(?:i'?m|i am|im)\s+(?:now\s+|currently\s+)?(?:in|based in|living in|located in|staying in|from)\s+\p{Lu}/iu,
  /\bi\s+(?:now\s+)?(?:live|stay|reside)\s+in\b/i,
  /\bi(?:'ve| have)?\s+(?:just\s+)?(?:moved|relocated|moving|relocating)\s+to\b/i,
  /\bi(?:'d| would)?\s+(?:prefer|only want|want|like)\s+(?:to work\s+)?(?:remote|remotely|onsite|on-site|hybrid|in[- ]person|from home)\b/i,
  /\b(?:remote|onsite|on-site|hybrid)\s+only\b/i,
  /\bi\s+(?:will\s+|'ll\s+)?(?:graduate|graduated|finish|finished)\b/i,
  /\bi(?:'m| am)\s+graduating\b/i,
  /\bi(?:'m| am)?\s+(?:study|studying|studied|doing|reading)\s+\p{L}/iu,
  /\bi\s+speak\b/i,
  /\bi\s+can\s+start\b|\bavailable\s+(?:from|starting|to start)\b/i,
  /\bmy\s+(?:expected\s+)?(?:salary|pay|stipend)\b|\bi\s+expect\s+(?:a\s+)?(?:salary|pay|stipend)\b/i,
  /\bmy\s+(?:name|email|phone|number|city|location|school|university|course|major|degree|level|skills?|linkedin|github|portfolio|website|graduation|availability|pronouns|languages?|nationality)\s+(?:is|are)\b/i,
  /\bcall me\s+\p{Lu}/iu,
  /\bi\s+(?:need|require|don'?t need|do not need)\s+(?:a\s+)?(?:visa|sponsorship)\b|\bi(?:'m| am)\s+(?:authori[sz]ed|allowed)\s+to\s+work\b/i,
  /\bi(?:'m| am)\s+(?:an?\s+)?(?:intern|entry[- ]level|fresh grad|recent grad|final[- ]year|\d(?:st|nd|rd|th)[- ]year)\b/i,
  /\bi(?:'m| am)\s+(?:looking for|interested in|aiming for|targeting)\s+(?:an?\s+)?[\w -]+\s+(?:roles?|jobs?|positions?|internships?)\s*$/i,
];

function tidy(value: string): string {
  return value
    .replace(/\s+(?:now|currently|please|thanks|thank you)\b.*$/i, "")
    .replace(/\s+(?:and|but|so)\s+.*$/i, "")
    .replace(/[.!,;]+$/g, "")
    .trim();
}

/** Deterministic reads of the common shapes. Empty when nothing matched. */
export function ruleUpdates(raw: string): ProfileUpdate[] {
  const text = raw.replace(QUOTES, "'").replace(/\s+/g, " ").trim();
  const out: ProfileUpdate[] = [];
  const add = (key: ProfileFieldKey, value: string | undefined) => {
    const clean = tidy(value ?? "");
    if (clean && !out.some((item) => item.kind === "field" && item.key === key)) out.push({ kind: "field", key, value: clean });
  };
  const place =
    text.match(/\b(?:[Ii]'?m|[Ii] am|[Ii]m)\s+(?:[Nn]ow\s+|[Cc]urrently\s+)?(?:in|based in|living in|located in|staying in)\s+([\p{Lu}][\p{L} .'-]{1,40})/u) ??
    text.match(/\bi\s+(?:now\s+)?(?:live|stay|reside)\s+in\s+([\p{L}][\p{L} .'-]{1,40})/iu) ??
    text.match(/\b(?:moved|relocated|moving|relocating)\s+to\s+([\p{L}][\p{L} .'-]{1,40})/iu);
  if (place) add("city", place[1]);
  if (/\b(?:prefer|only want|want|like)\s+(?:to work\s+)?(?:remote|remotely|from home)\b|\bremote\s+only\b/i.test(text)) add("remote", "remote");
  else if (/\b(?:prefer|only want|want|like)\s+(?:to work\s+)?(?:onsite|on-site|in[- ]person)\b|\b(?:onsite|on-site)\s+only\b/i.test(text)) add("remote", "onsite");
  else if (/\b(?:prefer|want|like)\s+hybrid\b|\bhybrid\s+only\b/i.test(text)) add("remote", "hybrid");
  const grad = text.match(/\bgraduat\w*\s+(?:in\s+|by\s+|on\s+)?(?:\w+\s+)?((?:19|20)\d{2})\b/i);
  if (grad) add("grad_year", grad[1]);
  const speak = text.match(/\bi\s+speak\s+(.+)$/i);
  if (speak) add("languages", speak[1]?.replace(/\s+and\s+/gi, ", "));
  const start = text.match(/\b(?:i\s+can\s+start|available\s+(?:from|starting|to start))\s+(.+)$/i);
  if (start) add("availability", start[1]);
  const pay = text.match(/\b(?:my\s+(?:expected\s+)?(?:salary|pay|stipend)(?:\s+expectation)?\s+is|i\s+expect\s+(?:a\s+)?(?:salary|pay|stipend)\s+of)\s+(.+)$/i);
  if (pay) out.push({ kind: "field", key: "pay", value: pay[1]?.replace(/[.!]+$/, "").trim() ?? "" });
  const name = text.match(/\b(?:my name is|call me)\s+([\p{L}][\p{L}' -]{1,60})$/iu);
  if (name) add("name", name[1]);
  if (/\bi\s+(?:need|require)\s+(?:a\s+)?(?:visa|sponsorship)\b/i.test(text)) add("work_auth", "needs sponsorship");
  else if (/\bi\s+(?:don'?t|do not)\s+need\s+(?:a\s+)?(?:visa|sponsorship)\b|\bi(?:'m| am)\s+(?:authori[sz]ed|allowed)\s+to\s+work\b/i.test(text)) add("work_auth", "authorised");
  const mine = text.match(/\bmy\s+(linkedin|github|portfolio|website|email|phone|number|school|university|course|major|skills|pronouns|nationality)\s+(?:is|are)\s+(.+)$/i);
  if (mine) {
    const word = (mine[1] ?? "").toLowerCase();
    const value = (mine[2] ?? "").replace(/[.!]+$/, "").trim();
    if (word === "pronouns") out.push({ kind: "fact", label: "Pronouns", value });
    else {
      const field = PROFILE_FIELDS.find((spec) => spec.aliases.includes(word));
      if (field) out.push({ kind: "field", key: field.key, value });
    }
  }
  return out.filter((item) => item.value.length > 0);
}

const FIELD_KEYS = PROFILE_FIELDS.filter((spec) => spec.key !== "cv").map((spec) => spec.key);

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["updates"],
  properties: {
    updates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["field", "label", "value"],
        properties: {
          field: { type: "string", enum: [...FIELD_KEYS, "fact"] },
          label: { type: "string", description: "Short name of the fact when field is fact, else empty." },
          value: { type: "string", description: "The new value, copied from the student's words." },
        },
      },
    },
  },
};

const SYSTEM = [
  "A student on WhatsApp may be telling a job bot something about themselves to remember.",
  `Return profile updates only for things they clearly stated about themselves. Fields: ${FIELD_KEYS.join(", ")}.`,
  "city is where they live; roles are jobs they want; level is intern, entry, or graduate; remote is remote, onsite, or hybrid.",
  "Use field fact with a short label for other reusable details they volunteered (for example pronouns).",
  "Copy their words. Never guess, infer, or invent. Never return passwords, PINs, or bank details.",
  "Return an empty list when the message is a question, a job search, or not about them.",
].join(" ");

function squash(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function validateProfileUpdates(content: string, utterance: string): ProfileUpdate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripThink(content));
  } catch {
    return [];
  }
  const rows = parsed && typeof parsed === "object" ? (parsed as { updates?: unknown }).updates : null;
  if (!Array.isArray(rows)) return [];
  const haystack = squash(utterance);
  const out: ProfileUpdate[] = [];
  for (const row of rows.slice(0, 6)) {
    if (!row || typeof row !== "object") continue;
    const item = row as { field?: unknown; label?: unknown; value?: unknown };
    const value = typeof item.value === "string" ? item.value.trim().slice(0, 200) : "";
    const field = typeof item.field === "string" ? item.field : "";
    if (!value || !haystack.includes(squash(value))) continue;
    if (field === "fact") {
      const label = typeof item.label === "string" ? item.label.trim().slice(0, 60) : "";
      if (label && !isSecretLabel(label)) out.push({ kind: "fact", label, value });
      continue;
    }
    if ((FIELD_KEYS as readonly string[]).includes(field)) out.push({ kind: "field", key: field as ProfileFieldKey, value });
  }
  return out;
}

export function modelProfileReader(client: ChatClient, timeoutMs = 6_000): ProfileReader {
  return async (text) => {
    if (!text.trim()) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref?.();
    });
    try {
      const completion = await Promise.race([
        client.complete({
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content: text.slice(0, 600) },
          ],
          tools: [],
          responseFormat: { type: "json_schema", json_schema: { name: "profile_updates", strict: true, schema: SCHEMA } },
        }),
        timeout,
      ]);
      return completion ? validateProfileUpdates(completion.content, text) : null;
    } catch (error) {
      if (error instanceof ChatError) return null;
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}
