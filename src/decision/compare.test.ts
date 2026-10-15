import { describe, expect, it } from "vitest";

import { agreementText, compareDecisions } from "./compare.js";
import { FIT_QUESTIONS } from "./questions.js";
import type { DecisionAnswer } from "./types.js";

const THRESHOLDS = { recommendAt: 0.8, askAt: 0.55, cacheMs: 0 };

describe("compareDecisions", () => {
  it("records latency, agreement, and a provider that throws", async () => {
    let clock = 1_000;
    const report = await compareDecisions(
      [{ label: "nurse", request: { state: { listing: "nurse" }, questions: FIT_QUESTIONS } }],
      [
        { name: "jev", client: { decide: async () => answers(0.9, 3) } },
        { name: "openrouter", client: { decide: async () => answers(0.9, 3) } },
        {
          name: "foundry",
          client: {
            decide: async () => {
              throw new Error("down");
            },
          },
        },
      ],
      THRESHOLDS,
      () => {
        clock += 25;
        return clock;
      },
    );
    expect(report.rows.map((row) => row.provider)).toEqual(["jev", "openrouter", "foundry"]);
    expect(report.rows[0]?.band).toBe("recommend");
    expect(report.rows[0]?.latencyMs).toBeGreaterThan(0);
    expect(report.rows[2]?.error).toBe("Error");
    expect(report.agreements).toEqual([{ label: "nurse", text: "recommend (2/2)" }]);
    expect(agreementText(["recommend", "ask"])).toBe("split (recommend, ask)");
  });
});

function answers(noul: number, score: number): Record<string, DecisionAnswer> {
  const scored = {
    type: "score" as const,
    score,
    confidence: 0.9,
    probabilities: { "3": 0.9 },
    legend: { "0": "Mismatch", "3": "Exact" },
  };
  return {
    eligible: { type: "noul", noul },
    level: scored,
    location: scored,
    visa: scored,
    skills: scored,
  };
}
