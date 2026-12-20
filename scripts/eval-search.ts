/**
 * Live search table. Uses the same retrieval path as a student search.
 *
 *   npm run eval:search
 *
 * Reads EXA_API_KEY from the environment or .env. The key is never printed.
 * Exits 2 when the key is missing. Nothing is called in that case.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { loadEnvFile } from "../src/config.js";
import { loadQuerySet, type QuerySet } from "../src/harness/query-sets.js";
import { mergeSearchQuery } from "../src/jobs/constraints.js";
import { recentSearches, resetSearches, type DropCounts } from "../src/jobs/diagnostics.js";
import { findRankedListings } from "../src/jobs/find.js";
import { publicSourcesForRuntime } from "../src/jobs/public.js";
import { linkedOpenings } from "../src/jobs/open-link.js";
import { dropSummary, searchQuality, sourceSummary } from "../src/jobs/search-quality.js";
import { advanceSearch, commandFromDraft } from "../src/jobs/search-draft.js";
import { signalsFromProfile } from "../src/opportunities/student.js";
import type { OpportunityQuery } from "../src/opportunities/types.js";
import { RuleRanker } from "../src/rank/rule-ranker.js";
import { Store } from "../src/store.js";
import { ExaClient } from "../src/exa/client.js";
import { ExaWeb } from "../src/exa/web.js";
import { WebError } from "../src/web/tools.js";
import { silentLogger } from "../src/types.js";

const QUERIES = [
  "Bloomberg jobs",
  "Bloomberg internships in London",
  "Meta software engineer jobs",
  "JPMorgan data science internship",
  "Google software engineer",
  "Stripe software engineer",
  "Shell engineer",
  "Deloitte consultant",
  "Flutterwave",
  "software engineer internship",
  "YC startup software engineer",
];

loadEnvFile(".env");
const apiKey = process.env.EXA_API_KEY?.trim() ?? "";
const args = parseEvalArgs(process.argv.slice(2));

if (!apiKey) {
  const note = "EXA_API_KEY is not set";
  writeJson(args, args.queries.map((query) => emptyRow(query, note)));
  process.stdout.write(
    table(
      ["query", "kept", "recent", "valid", "relevant", "top", "host", "note"],
      [["—", "0", "0%", "0%", "n/a", "", "", note]],
    ),
  );
  process.stdout.write("\n");
  process.exit(2);
}

const client = new ExaWeb({ exa: new ExaClient({ apiKey, log: silentLogger }), log: silentLogger });
const queries = args.queries;
const rows: string[][] = [];
const jsonRows: EvalJsonRow[] = [];
const details: string[] = [];
let failed = false;

for (const text of queries) {
  const query = queryFor(text);
  if (!query) {
    rows.push([text, "0", "0%", "0%", "n/a", "", "", "parser asked for a role or company"]);
    jsonRows.push(emptyRow(text, "parser asked for a role or company"));
    continue;
  }
  const store = Store.open(":memory:");
  resetSearches();
  const now = Date.now();
  try {
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      web: client,
      sources: publicSourcesForRuntime(),
      query,
      student: signalsFromProfile(null),
      now,
      log: silentLogger,
      fetchImpl: fetch,
    });
    const opened = await linkedOpenings({
      hits: found.ranked,
      store,
      now,
      fetchImpl: fetch,
      fetchPage: (url) => client.fetchPage(url),
    });
    const top = opened[0];
    const quality = searchQuality(
      opened.map((hit) => hit.listing),
      query.role,
      now,
    );
    const report = recentSearches()[0];
    rows.push([
      text,
      String(opened.length),
      quality.recent,
      quality.valid,
      quality.relevant,
      clip(top?.listing.title ?? ""),
      top ? hostOf(top.listing.url) : "",
      clip(
        opened.length === 0 && found.ranked.length > 0
          ? "links were not HTTP 200"
          : found.miss || (found.partial ? "partial" : "ok"),
      ),
    ]);
    details.push(`${text}\n  ${report ? sourceSummary(report.visits) : "sources: none"}\n  ${report ? dropSummary(report.drops) : "drops: none"}`);
    jsonRows.push({
      query: text,
      kept: opened.length,
      recent: percentNumber(quality.recent) ?? 0,
      valid: percentNumber(quality.valid) ?? 0,
      relevant: percentNumber(quality.relevant),
      drops: report?.drops ?? emptyDrops(),
    });
  } catch (error) {
    failed = true;
    const note = clip(describe(error));
    rows.push([text, "0", "0%", "0%", "n/a", "", "", note]);
    jsonRows.push(emptyRow(text, note));
  } finally {
    store.close();
  }
}

process.stdout.write(table(["query", "kept", "recent", "valid", "relevant", "top", "host", "note"], rows));
process.stdout.write("\n\n");
process.stdout.write(details.join("\n"));
process.stdout.write("\n");
writeJson(args, jsonRows);
process.exit(failed ? 1 : 0);

interface EvalJsonRow {
  query: string;
  kept: number;
  recent: number;
  valid: number;
  relevant: number | null;
  drops: DropCounts;
  note?: string;
}

function parseEvalArgs(argv: string[]): { set: QuerySet | null; jsonOut: string; queries: string[] } {
  let set: QuerySet | null = null;
  let jsonOut = "";
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--json-out") {
      jsonOut = argv[index + 1] ?? "";
      index += 1;
      continue;
    }
    if (arg.startsWith("--json-out=")) {
      jsonOut = arg.slice("--json-out=".length);
      continue;
    }
    if (arg === "--set") {
      set = asSet(argv[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (arg.startsWith("--set=")) {
      set = asSet(arg.slice("--set=".length));
      continue;
    }
    if (arg.startsWith("--")) {
      process.stderr.write(`Unknown argument ${arg}\n`);
      process.exit(2);
    }
    if (arg.trim()) positional.push(arg.trim());
  }
  const queries = set ? loadQuerySet(set) : positional.length > 0 ? positional : QUERIES;
  return { set, jsonOut, queries };
}

function asSet(value: string): QuerySet {
  if (value === "tuning" || value === "heldout") return value;
  process.stderr.write("--set must be tuning or heldout\n");
  process.exit(2);
}

function writeJson(args: { set: QuerySet | null; jsonOut: string }, rows: readonly EvalJsonRow[]): void {
  if (!args.jsonOut) return;
  mkdirSync(dirname(args.jsonOut), { recursive: true });
  const body = rows.map((row) => ({
    query: row.query,
    kept: row.kept,
    recent: row.recent,
    valid: row.valid,
    relevant: row.relevant,
    drops: row.drops,
  }));
  writeFileSync(args.jsonOut, `${JSON.stringify({ set: args.set, rows: body }, null, 2)}\n`);
}

function emptyRow(query: string, note: string): EvalJsonRow {
  return { query, kept: 0, recent: 0, valid: 0, relevant: null, drops: emptyDrops(), note };
}

function emptyDrops(): DropCounts {
  return { company: 0, location: 0, stage: 0, relevance: 0, recency: 0, link: 0 };
}

function percentNumber(value: string): number | null {
  if (value === "n/a") return null;
  const match = /^(\d+)%$/.exec(value);
  return match ? Number(match[1]) : 0;
}

function queryFor(text: string): OpportunityQuery | null {
  const turn = advanceSearch(text, null, Date.now());
  if (turn.action !== "search") return null;
  return mergeSearchQuery(commandFromDraft(turn.draft), null);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function describe(error: unknown): string {
  if (error instanceof WebError) return `${error.code}${error.status ? ` HTTP ${error.status}` : ""}`;
  return error instanceof Error ? error.name : "error";
}

function clip(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 80);
}

function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, index) => Math.max(header.length, ...rows.map((row) => (row[index] ?? "").length)));
  const line = (cells: string[]) => cells.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join(" | ");
  const rule = widths.map((width) => "-".repeat(width)).join("-+-");
  return [line(headers), rule, ...rows.map((row) => line(row))].join("\n");
}
