import { readFileSync } from "node:fs";
import { join } from "node:path";

export type QuerySet = "tuning" | "heldout";

export function loadQuerySet(set: QuerySet, root = process.cwd()): string[] {
  const parsed: unknown = JSON.parse(readFileSync(join(root, "data", "eval", `${set}-queries.json`), "utf8"));
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string" || item.trim().length === 0)) {
    throw new Error(`data/eval/${set}-queries.json must be a list of queries`);
  }
  return parsed.map((item) => (item as string).trim());
}

export function overlappingQueries(left: readonly string[], right: readonly string[]): string[] {
  const held = new Set(right.map((query) => query.toLowerCase()));
  return left.filter((query) => held.has(query.toLowerCase()));
}
