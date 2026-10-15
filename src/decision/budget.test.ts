import { describe, expect, it } from "vitest";

import { fitJevBudget, fitsJevBudget } from "./budget.js";
import { DecisionError } from "./parse.js";

describe("Jev token budget", () => {
  it("shrinks a long state until it fits, and rejects a question that cannot", () => {
    const huge = "x".repeat(300_000);
    const questions = { eligible: { type: "noul" as const, instructions: "Can they apply?" } };
    expect(fitsJevBudget({ note: huge }, questions)).toBe(false);
    const fitted = fitJevBudget({ state: { note: huge }, questions });
    expect(fitsJevBudget(fitted.state, fitted.questions)).toBe(true);

    expect(() =>
      fitJevBudget({
        state: { note: huge },
        questions: { eligible: { type: "noul", instructions: "y".repeat(200_000) } },
      }),
    ).toThrow(DecisionError);
  });
});