import { describe, expect, it } from "vitest";

import { HarnessProposer, sanitize, type HarnessConfig, type HarnessRun } from "./harness-proposer.js";

const BASE: HarnessConfig = { prompt: "Fill the form.", maxSteps: 6, allowed: ["click", "fill"] };
const FAILED: HarnessRun = { outcome: "gave_up", steps: 3, notes: "stuck" };

describe("HarnessProposer", () => {
  it("keeps a revision only when the retry does better", async () => {
    const ran: number[] = [];
    const proposer = new HarnessProposer({
      proposer: { async propose() { return { prompt: "Look at the labels first.", maxSteps: 10, allowed: ["click", "fill", "select"] }; } },
      run: async (config) => {
        ran.push(config.maxSteps);
        return config.maxSteps === 6 ? FAILED : { outcome: "done", steps: 5, notes: "" };
      },
    });
    const result = await proposer.run("Fill the form", BASE);
    expect(ran).toEqual([6, 10]);
    expect(result.revised).toBe(true);
    expect(result.config.maxSteps).toBe(10);
  });

  it("keeps the first harness when the retry is no better or the proposal throws", async () => {
    const worse = new HarnessProposer({
      proposer: { async propose() { return BASE; } },
      run: async () => FAILED,
    });
    expect((await worse.run("Fill", BASE)).revised).toBe(false);

    const broken = new HarnessProposer({
      proposer: { async propose() { throw new Error("model down"); } },
      run: async () => FAILED,
    });
    const kept = await broken.run("Fill", BASE);
    expect(kept.revised).toBe(false);
    expect(kept.result.outcome).toBe("gave_up");
  });

  it("clamps a proposal and rejects an unusable one", () => {
    expect(sanitize({ prompt: " Try this. ", maxSteps: 99, allowed: ["click", "click", "done"] })).toEqual({ prompt: "Try this.", maxSteps: 12, allowed: ["click"] });
    expect(sanitize({ prompt: "   ", maxSteps: 5, allowed: ["click"] })).toBeNull();
    expect(sanitize({ prompt: "x", maxSteps: 5, allowed: ["done"] })).toBeNull();
  });
});
