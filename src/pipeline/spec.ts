import { z } from "zod";

import { unwrapJson } from "../jev/schema.js";

export const SENIORITY = ["intern", "new_grad", "junior", "mid", "senior", "staff", "lead", "any"] as const;
export const STAGE = ["internship", "placement", "graduate", "full_time", "part_time", "contract", "any"] as const;
export const WORK_MODE = ["remote", "hybrid", "onsite", "any"] as const;
export const EMPLOYMENT = ["full_time", "part_time", "contract", "internship", "temporary", "any"] as const;

export type Seniority = (typeof SENIORITY)[number];
export type Stage = (typeof STAGE)[number];
export type WorkMode = (typeof WORK_MODE)[number];
export type Employment = (typeof EMPLOYMENT)[number];

export const searchSpecSchema = z
  .object({
    titles: z.array(z.string()),
    company: z.string().nullable(),
    industry: z.string().nullable(),
    seniority: z.enum(SENIORITY).nullable(),
    stage: z.enum(STAGE).nullable(),
    locations: z.array(z.string()),
    work_mode: z.enum(WORK_MODE).nullable(),
    employment_type: z.enum(EMPLOYMENT).nullable(),
    salary_min: z.number().nullable(),
    salary_currency: z.string().nullable(),
    must_have_keywords: z.array(z.string()),
    exclude_keywords: z.array(z.string()),
    posted_within_days: z.number().int().nonnegative().nullable(),
  })
  .strict();

export type SearchSpec = z.infer<typeof searchSpecSchema>;

export const EXTRACT_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    titles: { type: "array", items: { type: "string" } },
    company: { type: ["string", "null"] },
    industry: { type: ["string", "null"] },
    seniority: { type: ["string", "null"], enum: [...SENIORITY, null] },
    stage: { type: ["string", "null"], enum: [...STAGE, null] },
    locations: { type: "array", items: { type: "string" } },
    work_mode: { type: ["string", "null"], enum: [...WORK_MODE, null] },
    employment_type: { type: ["string", "null"], enum: [...EMPLOYMENT, null] },
    salary_min: { type: ["number", "null"] },
    salary_currency: { type: ["string", "null"] },
    must_have_keywords: { type: "array", items: { type: "string" } },
    exclude_keywords: { type: "array", items: { type: "string" } },
    posted_within_days: { type: ["integer", "null"] },
  },
  required: [
    "titles",
    "company",
    "industry",
    "seniority",
    "stage",
    "locations",
    "work_mode",
    "employment_type",
    "salary_min",
    "salary_currency",
    "must_have_keywords",
    "exclude_keywords",
    "posted_within_days",
  ],
};

export const EXTRACT_SYSTEM = [
  "Extract a job search from the student message. Reply with one JSON object only.",
  "Do not invent a company, city, or salary they did not name. Use null.",
  "titles are role names. locations is empty when they named no place.",
  "An undergraduate ask is an internship or a placement, not a senior role.",
].join(" ");

export function parseSearchSpec(raw: string): { ok: true; value: SearchSpec } | { ok: false; reason: string } {
  let body: unknown;
  try {
    body = JSON.parse(unwrapJson(raw));
  } catch {
    return { ok: false, reason: "not json" };
  }
  const parsed = searchSpecSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "schema" };
  return { ok: true, value: parsed.data };
}

export function emptySpec(): SearchSpec {
  return {
    titles: [],
    company: null,
    industry: null,
    seniority: null,
    stage: null,
    locations: [],
    work_mode: null,
    employment_type: null,
    salary_min: null,
    salary_currency: null,
    must_have_keywords: [],
    exclude_keywords: [],
    posted_within_days: null,
  };
}
