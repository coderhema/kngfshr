import { z } from "zod";

import { isAtsKind } from "../jobs/board-catalog.js";

/** Files a proposal may write. Anything else is rejected before the gate runs. */
export const ALLOWED_FILES = [
  "data/board-rows.json",
  "data/employer-names.json",
  "data/include-domains.json",
  "data/search-sources.json",
  "data/search-thresholds.json",
  "data/eval/query-templates.json",
] as const;

const boardRowSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.string().refine(isAtsKind, "unknown board kind"),
    slug: z.string().trim().max(80),
    host: z.string().trim().min(1).max(200),
    site: z.string().trim().max(80).optional(),
    endpoint: z.string().trim().max(300).optional(),
  })
  .strict();

export const proposalSchema = z
  .object({
    files: z.array(z.string().min(1).max(200)).max(20).optional(),
    boardRows: z.array(boardRowSchema).max(30).optional(),
    employerNames: z
      .array(z.object({ phrase: z.string().trim().min(1).max(80), label: z.string().trim().min(1).max(80) }).strict())
      .max(30)
      .optional(),
    queryTemplates: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
    includeDomains: z
      .array(
        z
          .object({
            company: z.string().trim().min(1).max(80),
            hosts: z.array(z.string().trim().min(1).max(200)).min(1).max(12),
          })
          .strict(),
      )
      .max(30)
      .optional(),
    sources: z.array(z.string().trim().min(1).max(200)).max(40).optional(),
    thresholds: z
      .object({
        recencyDays: z.number().int().min(7).max(60).optional(),
        relevanceCutoff: z.union([z.literal(2), z.literal(3)]).optional(),
        fanoutLimit: z.number().int().min(1).max(80).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type Proposal = z.infer<typeof proposalSchema>;

const SECRET = /nvapi-|sk-or-|sk_live|api[_-]?key\s*[:=]|BEGIN (?:RSA |OPENSSH )?PRIVATE/i;

export function reviewProposal(input: unknown): { ok: true; proposal: Proposal } | { ok: false; reason: string } {
  const parsed = proposalSchema.safeParse(input);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => `${issue.path.join(".") || "proposal"}: ${issue.message}`).join("; ");
    return { ok: false, reason: `schema: ${message}` };
  }
  if (SECRET.test(JSON.stringify(parsed.data))) return { ok: false, reason: "proposal contains a secret" };
  const blocked = touchedFiles(parsed.data).filter((file) => !isAllowedFile(file));
  if (blocked.length > 0) return { ok: false, reason: `proposal touches ${blocked.join(", ")}` };
  return { ok: true, proposal: parsed.data };
}

export function touchedFiles(proposal: Proposal): string[] {
  const files = new Set<string>(proposal.files ?? []);
  if (proposal.boardRows && proposal.boardRows.length > 0) files.add("data/board-rows.json");
  if (proposal.employerNames && proposal.employerNames.length > 0) files.add("data/employer-names.json");
  if (proposal.queryTemplates && proposal.queryTemplates.length > 0) files.add("data/eval/query-templates.json");
  if (proposal.includeDomains && proposal.includeDomains.length > 0) files.add("data/include-domains.json");
  if (proposal.sources && proposal.sources.length > 0) files.add("data/search-sources.json");
  if (proposal.thresholds) files.add("data/search-thresholds.json");
  return [...files];
}

export function isAllowedFile(file: string): boolean {
  return (ALLOWED_FILES as readonly string[]).includes(file);
}
