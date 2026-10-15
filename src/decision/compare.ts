import { interpretFit } from "./fit.js";
import type { DecisionAnswer, DecisionClient, DecisionRequest, DecisionThresholds } from "./types.js";

export interface NamedDecisionClient {
  name: string;
  client: Pick<DecisionClient, "decide">;
}

export interface CompareRow {
  label: string;
  provider: string;
  latencyMs: number;
  eligible: number | null;
  fitScore: number | null;
  confidence: number | null;
  band: string;
  error: string;
}

export interface CompareReport {
  rows: CompareRow[];
  agreements: Array<{ label: string; text: string }>;
}

export async function compareDecisions(
  samples: ReadonlyArray<{ label: string; request: DecisionRequest }>,
  clients: readonly NamedDecisionClient[],
  thresholds: DecisionThresholds,
  now: () => number = () => Date.now(),
): Promise<CompareReport> {
  const rows: CompareRow[] = [];
  for (const sample of samples) {
    const batch = await Promise.all(clients.map((client) => oneRow(sample, client, thresholds, now)));
    rows.push(...batch);
  }
  const agreements = samples.map((sample) => ({
    label: sample.label,
    text: agreementText(rows.filter((row) => row.label === sample.label && !row.error).map((row) => row.band)),
  }));
  return { rows, agreements };
}

export function agreementText(bands: readonly string[]): string {
  if (bands.length === 0) return "no answers";
  const first = bands[0] ?? "";
  const same = bands.every((band) => band === first);
  if (same) return `${first} (${bands.length}/${bands.length})`;
  return `split (${bands.join(", ")})`;
}

async function oneRow(
  sample: { label: string; request: DecisionRequest },
  named: NamedDecisionClient,
  thresholds: DecisionThresholds,
  now: () => number,
): Promise<CompareRow> {
  const started = now();
  try {
    const answers = await named.client.decide(sample.request);
    return rowFromAnswers(sample.label, named.name, Math.max(0, now() - started), answers, thresholds);
  } catch (error) {
    return {
      label: sample.label,
      provider: named.name,
      latencyMs: Math.max(0, now() - started),
      eligible: null,
      fitScore: null,
      confidence: null,
      band: "",
      error: error instanceof Error ? error.name : "error",
    };
  }
}

function rowFromAnswers(
  label: string,
  provider: string,
  latencyMs: number,
  answers: Record<string, DecisionAnswer>,
  thresholds: DecisionThresholds,
): CompareRow {
  try {
    const fit = interpretFit(answers, thresholds);
    return {
      label,
      provider,
      latencyMs,
      eligible: fit.eligible,
      fitScore: fit.fitScore,
      confidence: fit.confidence,
      band: fit.band,
      error: "",
    };
  } catch (error) {
    return {
      label,
      provider,
      latencyMs,
      eligible: null,
      fitScore: null,
      confidence: null,
      band: "",
      error: error instanceof Error ? error.name : "error",
    };
  }
}
