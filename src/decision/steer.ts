import { cachedAnswers, cacheKey } from "./cache.js";
import { STEER_QUESTIONS } from "./questions.js";
import { answerConfidence, requireChoice } from "./parse.js";
import type { DecisionAnswer, DecisionCache, DecisionClient, DecisionThresholds } from "./types.js";

export type SteerAction = "proceed" | "retry" | "handoff";

export interface SteerDecision {
  action: SteerAction;
  confidence: number;
}

export async function steerRun(
  input: { runId: string; status: string; result: unknown; errorMessage: string; attempts: number },
  client: DecisionClient,
  cache: DecisionCache,
  thresholds: DecisionThresholds,
  now: number,
): Promise<SteerDecision> {
  const resultText = summarizeResult(input.result);
  const answers = await cachedAnswers(
    cache,
    {
      key: cacheKey(["steer-v1", input.runId, input.status, resultText, input.errorMessage, String(input.attempts)]),
      kind: "steer",
      listingKey: input.runId,
      profileKey: "",
    },
    thresholds,
    now,
    () =>
      client.decide({
        state: {
          run_status: input.status,
          attempts: input.attempts,
          error: input.errorMessage.slice(0, 400),
          result: resultText,
        },
        questions: STEER_QUESTIONS,
      }),
  );
  return interpretSteer(answers, thresholds, input.attempts);
}

export function interpretSteer(
  answers: Record<string, DecisionAnswer>,
  thresholds: DecisionThresholds,
  attempts: number,
): SteerDecision {
  const next = requireChoice(answers, "next", ["proceed", "retry", "handoff"]);
  const confidence = answerConfidence(next);
  if (confidence < thresholds.recommendAt) return { action: "handoff", confidence };
  if (next.choice === "retry" && attempts >= 1) return { action: "handoff", confidence };
  return { action: next.choice as SteerAction, confidence };
}

function summarizeResult(result: unknown): string {
  if (typeof result === "string") return result.slice(0, 800);
  if (result === undefined || result === null) return "";
  try {
    return JSON.stringify(result).slice(0, 800);
  } catch {
    return "";
  }
}
