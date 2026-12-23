/**
 * Nightly search harness. Compares an OpenRouter patch on tuning and held-out queries.
 *
 *   npm run harness:nightly -- --dry-run
 *
 * Dry-run uses fixtures and does not call OpenRouter, git, or an application submit.
 * A rejected patch is written to artifacts/eval/rejected-YYYYMMDD.md.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { applyProposal } from "../src/harness/apply-proposal.js";
import { aggregate, gateDecision, type QueryMetrics } from "../src/harness/gate.js";
import { proposalModel, proposePatch } from "../src/harness/propose.js";
import { comparisonMarkdown, failureReport } from "../src/harness/report.js";
import { reviewProposal } from "../src/harness/schema.js";

const dryRun = process.argv.includes("--dry-run");
const date = utcStamp(new Date());

if (dryRun) {
  const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), "../src/harness/fixtures/dry-run");
  const reviewed = reviewProposal(readJson(join(fixtureDir, "proposal.json")));
  if (!reviewed.ok) finishRejected(reviewed.reason);
  else {
    const temp = mkdtempSync(join(tmpdir(), "harness-"));
    applyProposal(temp, reviewed.proposal);
    const beforeTuning = readRows(join(fixtureDir, "before-tuning.json"));
    const afterTuning = readRows(join(fixtureDir, "after-tuning.json"));
    const beforeHeldout = readRows(join(fixtureDir, "before-heldout.json"));
    const afterHeldout = readRows(join(fixtureDir, "after-heldout.json"));
    const decision = gateDecision({
      tuningBefore: aggregate(beforeTuning),
      tuningAfter: aggregate(afterTuning),
      heldoutBefore: aggregate(beforeHeldout),
      heldoutAfter: aggregate(afterHeldout),
    });
    if (!decision.accept) finishRejected(decision.reason);
    else {
      const body = prBody(date, beforeTuning, afterTuning, beforeHeldout, afterHeldout);
      process.stdout.write(`dry-run accepted\nbranch harness/nightly-${date}\n\n${body}\n`);
    }
  }
} else {
  await live(date);
}

async function live(stamp: string): Promise<void> {
  const out = mkdtempSync(join(tmpdir(), "harness-eval-"));
  const beforeTuning = runEval("tuning", join(out, "before-tuning.json"));
  const beforeHeldout = runEval("heldout", join(out, "before-heldout.json"));
  const report = `tuning\n${failureReport(beforeTuning)}\n\nheldout\n${failureReport(beforeHeldout)}`;
  let raw: unknown;
  try {
    raw = await proposePatch({
      failureReport: report,
      model: proposalModel(),
      apiKey: process.env.OPENROUTER_API_KEY ?? "",
    });
  } catch (error) {
    finishRejected(error instanceof Error ? error.message : "proposal failed");
    return;
  }
  const reviewed = reviewProposal(raw);
  if (!reviewed.ok) {
    finishRejected(reviewed.reason);
    return;
  }
  const temp = mkdtempSync(join(tmpdir(), "harness-apply-"));
  applyProposal(temp, reviewed.proposal);
  const dataDir = join(temp, "data");
  const afterTuning = runEval("tuning", join(out, "after-tuning.json"), dataDir);
  const afterHeldout = runEval("heldout", join(out, "after-heldout.json"), dataDir);
  const decision = gateDecision({
    tuningBefore: aggregate(beforeTuning),
    tuningAfter: aggregate(afterTuning),
    heldoutBefore: aggregate(beforeHeldout),
    heldoutAfter: aggregate(afterHeldout),
  });
  if (!decision.accept) {
    finishRejected(decision.reason);
    return;
  }
  const body = prBody(stamp, beforeTuning, afterTuning, beforeHeldout, afterHeldout);
  const preview = join(process.cwd(), "artifacts", "eval", `pr-${stamp}.md`);
  mkdirSync(dirname(preview), { recursive: true });
  writeFileSync(preview, body);
  process.stdout.write(`accepted\nbranch harness/nightly-${stamp}\n\n${body}\n`);
  if (process.env.HARNESS_OPEN_PR === "1") openBranch(stamp, temp);
}

function runEval(set: "tuning" | "heldout", jsonOut: string, dataDir = ""): QueryMetrics[] {
  const env = { ...process.env };
  if (dataDir) env.HARNESS_DATA_DIR = dataDir;
  const child = spawnSync("npm", ["run", "eval:search", "--", `--set=${set}`, `--json-out=${jsonOut}`], {
    env,
    encoding: "utf8",
  });
  if (child.status !== 0) {
    finishRejected(`eval:search --set=${set} exited ${child.status ?? "unknown"}`);
  }
  return readRows(jsonOut);
}

function openBranch(stamp: string, temp: string): void {
  const branch = `harness/nightly-${stamp}`;
  const checkout = spawnSync("git", ["checkout", "-b", branch], { encoding: "utf8" });
  if (checkout.status !== 0) {
    process.stderr.write(`branch not opened: ${(checkout.stderr || checkout.stdout).trim()}\n`);
    return;
  }
  const copy = spawnSync("cp", ["-R", join(temp, "data"), "data"], { encoding: "utf8" });
  if (copy.status !== 0) {
    process.stderr.write("branch not opened: data copy failed\n");
    return;
  }
  spawnSync("git", ["add", "data"]);
  const commit = spawnSync("git", ["commit", "-m", `Nightly search harness ${stamp}`], { encoding: "utf8" });
  if (commit.status !== 0) process.stderr.write(`branch not committed: ${(commit.stderr || commit.stdout).trim()}\n`);
}

function finishRejected(reason: string): void {
  const path = join(process.cwd(), "artifacts", "eval", `rejected-${date}.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `# Rejected ${date}\n\n${reason}\n`);
  process.stdout.write(`rejected: ${reason}\n`);
  process.exit(0);
}

function prBody(
  stamp: string,
  beforeTuning: readonly QueryMetrics[],
  afterTuning: readonly QueryMetrics[],
  beforeHeldout: readonly QueryMetrics[],
  afterHeldout: readonly QueryMetrics[],
): string {
  return [
    `# Nightly harness ${stamp}`,
    "",
    "Draft. This does not submit applications.",
    "",
    comparisonMarkdown("Tuning", beforeTuning, afterTuning),
    "",
    comparisonMarkdown("Held-out", beforeHeldout, afterHeldout),
    "",
  ].join("\n");
}

function readRows(path: string): QueryMetrics[] {
  const parsed = readJson(path) as { rows?: QueryMetrics[] };
  return parsed.rows ?? [];
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

function utcStamp(now: Date): string {
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  return `${now.getUTCFullYear()}${month}${day}`;
}
