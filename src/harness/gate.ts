export interface DropCounts {
  company: number;
  location: number;
  stage: number;
  relevance: number;
  recency: number;
  link: number;
}

export interface QueryMetrics {
  query: string;
  kept: number;
  recent: number;
  valid: number;
  relevant: number | null;
  drops: DropCounts;
}

export interface Aggregate {
  keptRate: number;
  meanRecent: number;
  meanValid: number;
}

export function aggregate(rows: readonly QueryMetrics[]): Aggregate {
  if (rows.length === 0) return { keptRate: 0, meanRecent: 0, meanValid: 0 };
  const kept = rows.filter((row) => row.kept > 0).length;
  const sum = (pick: (row: QueryMetrics) => number) => rows.reduce((total, row) => total + pick(row), 0);
  return {
    keptRate: kept / rows.length,
    meanRecent: sum((row) => row.recent) / rows.length,
    meanValid: sum((row) => row.valid) / rows.length,
  };
}

export function heldOutHolds(before: Aggregate, after: Aggregate): boolean {
  return notWorse(before.keptRate, after.keptRate) && notWorse(before.meanRecent, after.meanRecent) && notWorse(before.meanValid, after.meanValid);
}

export function tuningImproves(before: Aggregate, after: Aggregate): boolean {
  const better = after.keptRate > before.keptRate || after.meanRecent > before.meanRecent || after.meanValid > before.meanValid;
  return better && heldOutHolds(before, after);
}

export function gateDecision(input: {
  tuningBefore: Aggregate;
  tuningAfter: Aggregate;
  heldoutBefore: Aggregate;
  heldoutAfter: Aggregate;
}): { accept: true } | { accept: false; reason: string } {
  if (!heldOutHolds(input.heldoutBefore, input.heldoutAfter)) {
    return { accept: false, reason: "held-out aggregate dropped" };
  }
  if (!tuningImproves(input.tuningBefore, input.tuningAfter)) {
    return { accept: false, reason: "tuning aggregate did not improve" };
  }
  return { accept: true };
}

function notWorse(before: number, after: number): boolean {
  return after + 1e-9 >= before;
}
