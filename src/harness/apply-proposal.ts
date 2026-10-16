import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { employerKey } from "../jobs/employers.js";
import type { Proposal } from "./schema.js";
import { isAllowedFile, touchedFiles } from "./schema.js";

/** Write the proposal under `root`. Refuses a path that is not on the allowlist. */
export function applyProposal(root: string, proposal: Proposal): string[] {
  const files = touchedFiles(proposal);
  const blocked = files.filter((file) => !isAllowedFile(file));
  if (blocked.length > 0) throw new Error(`refusing to apply ${blocked.join(", ")}`);
  if (proposal.boardRows && proposal.boardRows.length > 0) writeJson(root, "data/board-rows.json", mergeBoardRows(root, proposal));
  if (proposal.employerNames && proposal.employerNames.length > 0) {
    writeJson(
      root,
      "data/employer-names.json",
      proposal.employerNames.map((row) => ({ phrase: row.phrase.toLowerCase(), label: row.label })),
    );
  }
  if (proposal.queryTemplates && proposal.queryTemplates.length > 0) writeJson(root, "data/eval/query-templates.json", proposal.queryTemplates);
  if (proposal.includeDomains && proposal.includeDomains.length > 0) writeJson(root, "data/include-domains.json", mergeDomains(root, proposal));
  if (proposal.sources && proposal.sources.length > 0) writeJson(root, "data/search-sources.json", proposal.sources.map(hostOnly));
  if (proposal.thresholds) writeJson(root, "data/search-thresholds.json", proposal.thresholds);
  return files;
}

function mergeBoardRows(root: string, proposal: Proposal): unknown[] {
  const current = readArray(root, "data/board-rows.json");
  const byKey = new Map<string, Record<string, unknown>>();
  for (const item of current) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const key = typeof row.key === "string" ? row.key : "";
    if (key) byKey.set(key, row);
  }
  for (const row of proposal.boardRows ?? []) {
    const key = employerKey(row.name);
    byKey.set(key, {
      key,
      name: row.name,
      kind: row.kind,
      slug: row.slug,
      host: hostOnly(row.host),
      site: row.site ?? "",
      endpoint: row.endpoint ?? "",
    });
  }
  return [...byKey.values()];
}

function mergeDomains(root: string, proposal: Proposal): Record<string, string[]> {
  const current = readObject(root, "data/include-domains.json");
  const merged: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(current)) {
    if (Array.isArray(value)) merged[key] = value.filter((host): host is string => typeof host === "string");
  }
  for (const row of proposal.includeDomains ?? []) {
    const key = employerKey(row.company);
    const hosts = new Set(merged[key] ?? []);
    for (const host of row.hosts) hosts.add(hostOnly(host));
    merged[key] = [...hosts];
  }
  return merged;
}

function hostOnly(value: string): string {
  const trimmed = value.trim();
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withScheme).hostname.replace(/^www\./, "");
  } catch {
    return trimmed.replace(/^www\./, "").split("/")[0] ?? trimmed;
  }
}

function writeJson(root: string, file: string, value: unknown): void {
  if (!isAllowedFile(file)) throw new Error(`refusing to apply ${file}`);
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function readArray(root: string, file: string): unknown[] {
  const parsed = readJson(root, file);
  return Array.isArray(parsed) ? parsed : [];
}

function readObject(root: string, file: string): Record<string, unknown> {
  const parsed = readJson(root, file);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

function readJson(root: string, file: string): unknown {
  try {
    return JSON.parse(readFileSync(join(root, file), "utf8")) as unknown;
  } catch {
    return null;
  }
}
