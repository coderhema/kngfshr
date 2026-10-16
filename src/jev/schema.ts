import { z } from "zod";

import { stripThink } from "../chat/client.js";

/** Jev only picks an action. Query text is built in code. */
export const JEV_ACTIONS = [
  "new_search",
  "refine_search",
  "show_more",
  "apply",
  "confirm_apply",
  "cancel",
  "manage_reminders",
  "answer_question",
  "chitchat",
  "ask_clarification",
] as const;

export const MISSING_FIELDS = ["title", "company", "location", "work_mode", "seniority"] as const;

export type JevAction = (typeof JEV_ACTIONS)[number];
export type MissingField = (typeof MISSING_FIELDS)[number];

export const jevDecisionSchema = z
  .object({
    action: z.enum(JEV_ACTIONS),
    missing_fields: z.array(z.enum(MISSING_FIELDS)),
    confidence: z.number().min(0).max(1),
  })
  .strict();

export type JevDecision = z.infer<typeof jevDecisionSchema>;

export const JEV_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: [...JEV_ACTIONS] },
    missing_fields: { type: "array", items: { type: "string", enum: [...MISSING_FIELDS] } },
    confidence: { type: "number" },
  },
  required: ["action", "missing_fields", "confidence"],
};

export const JEV_SYSTEM = [
  "You route a student job-search chat. Reply with one JSON object only.",
  "You do not write search queries or filters. Code does that.",
  "new_search: they named a new role or company.",
  "refine_search: they changed the current search.",
  "show_more: the next saved results, with no new search.",
  "apply, confirm_apply, and cancel are the application.",
  "manage_reminders is the reminder list.",
  "answer_question and chitchat are not searches.",
  "ask_clarification when a search still needs one field.",
  "A search can start with a role or a company. Location is optional.",
  "missing_fields only uses title, company, location, work_mode, seniority.",
  "confidence is a number from 0 to 1.",
].join(" ");

export function parseJevDecision(raw: string): { ok: true; value: JevDecision } | { ok: false; reason: string } {
  const text = unwrapJson(raw);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not json" };
  }
  const parsed = jevDecisionSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "schema" };
  return { ok: true, value: parsed.data };
}

export function unwrapJson(raw: string): string {
  const trimmed = stripThink(raw).trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return (fenced?.[1] ?? trimmed).trim();
}
