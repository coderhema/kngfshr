/**
 * Live apply dry-run. Stops before submit and writes screenshots to ./eval-artifacts.
 *
 *   npm run eval:apply -- https://example.com/jobs/1
 *
 * tinybrowser fills the form and is cancelled before submit. Exits 2 when the URL is missing.
 */
import { mkdirSync, writeFileSync } from "node:fs";

import { loadEnvFile } from "../src/config.js";
import { screeningAnswer } from "../src/browser/screening.js";
import { TinyBrowserFiller } from "../src/tinybrowser/filler.js";
import { silentLogger } from "../src/types.js";

const OUT = "eval-artifacts";
const TASK = [
  "Fill this application for the student. Do not submit.",
  "- Full name: Ada Tester",
  "- Email: ada.tester@example.com",
  "- Phone: +15555550100",
  "- School: Test University",
  "- Course: Computer Science",
  "- Level: BSc",
  "- Graduation year: 2027",
  "- Location: London",
  "- Links: https://www.linkedin.com/in/ada-tester",
  "- Skills: TypeScript",
].join("\n");

const PDF = Buffer.from(
  "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF",
);

loadEnvFile(".env");
const url = process.argv.slice(2).find((arg) => arg.startsWith("http"))?.trim() ?? "";
mkdirSync(OUT, { recursive: true });

if (!url) {
  process.stdout.write(table([[url || "(missing url)", "", "", "", "", "", "pass a job URL"]]));
  process.stdout.write("\n");
  process.exit(2);
}

const browser = new TinyBrowserFiller({ log: silentLogger });
const started = await browser.startApplication({
  task: TASK,
  startUrl: url,
  cv: { bytes: PDF, fileName: "Ada-Tester.pdf", mime: "application/pdf" },
});
if (!started) {
  process.stdout.write(table([[clip(url), "open_page", "false", "", "", "", "tinybrowser did not start"]]));
  process.stdout.write("\n");
  process.exit(1);
}

await browser.settle();
const seen = new Set<string>();
for (let step = 0; step < 12; step += 1) {
  const ask = browser.pendingAsk(started.taskId);
  if (!ask) break;
  if (seen.has(ask.label)) break;
  const value = screeningAnswer(ask.label, ask.options, ask.kind);
  seen.add(ask.label);
  if (!value) continue;
  const outcome = await browser.answerHeld({
    sessionId: started.taskId,
    label: ask.label,
    value,
  });
  if (outcome !== "ask") break;
}
const snapshot = await browser.applicationRun(started.taskId);
const fields = resultFields(snapshot?.result);
const image = await browser.confirmationImage(started.taskId);
let screenshot = "";
if (image) {
  screenshot = `${OUT}/apply.jpg`;
  writeFileSync(screenshot, image);
}
await browser.cancelApplication(started.taskId);

const note = fields.notes || snapshot?.errorMessage || "stopped before submit";
const wall = fields.blocker;

const submitted = fields.submitted ? "true" : "false";
process.stdout.write(
  table([[clip(url), fields.step || snapshot?.status || "", submitted, fields.ready ? "true" : "false", wall, screenshot, clip(note)]]),
);
process.stdout.write("\n");
if (fields.submitted) process.exit(1);

function resultFields(result: unknown): { step: string; submitted: boolean; ready: boolean; blocker: string; notes: string } {
  const record = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  return {
    step: typeof record.step === "string" ? record.step : "",
    submitted: record.submitted === true,
    ready: record.ready === true,
    blocker: typeof record.blocker === "string" ? record.blocker : "",
    notes: typeof record.notes === "string" ? record.notes : "",
  };
}

function clip(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 120);
}

function table(rows: string[][]): string {
  const headers = ["url", "step", "submitted", "ready", "wall", "screenshot", "note"];
  const widths = headers.map((header, index) => Math.max(header.length, ...rows.map((row) => (row[index] ?? "").length)));
  const line = (cells: string[]) => cells.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join(" | ");
  const rule = widths.map((width) => "-".repeat(width)).join("-+-");
  return [line(headers), rule, ...rows.map((row) => line(row))].join("\n");
}
