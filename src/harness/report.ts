import { aggregate, type Aggregate, type QueryMetrics } from "./gate.js";

const HEAVY = 5;

/** kept=0, %relevant under 70, or a heavy company or link drop. */
export function failureReport(rows: readonly QueryMetrics[]): string {
  const lines: string[] = [];
  for (const row of rows) {
    const reasons: string[] = [];
    if (row.kept === 0) reasons.push("kept=0");
    if (row.relevant !== null && row.relevant < 70) reasons.push("%relevant<70");
    if (row.drops.company >= HEAVY) reasons.push("heavy company drops");
    if (row.drops.link >= HEAVY) reasons.push("heavy link drops");
    if (reasons.length > 0) lines.push(`${row.query}: ${reasons.join(", ")}`);
  }
  return lines.length > 0 ? lines.join("\n") : "no failures";
}

export function comparisonMarkdown(title: string, before: readonly QueryMetrics[], after: readonly QueryMetrics[]): string {
  return [`## ${title}`, "", metricTable("Before", before), "", metricTable("After", after), "", aggregateLine("Before", aggregate(before)), aggregateLine("After", aggregate(after))].join("\n");
}

function metricTable(label: string, rows: readonly QueryMetrics[]): string {
  const lines = [`### ${label}`, "", "| query | kept | %recent | %valid | %relevant |", "| --- | --- | --- | --- | --- |"];
  for (const row of rows) {
    lines.push(`| ${row.query} | ${row.kept} | ${row.recent} | ${row.valid} | ${row.relevant === null ? "n/a" : row.relevant} |`);
  }
  return lines.join("\n");
}

function aggregateLine(label: string, value: Aggregate): string {
  return `${label} aggregate: kept>0 ${(value.keptRate * 100).toFixed(1)}%, mean %recent ${value.meanRecent.toFixed(1)}, mean %valid ${value.meanValid.toFixed(1)}`;
}
