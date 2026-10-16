import { describe, expect, it } from "vitest";

import { aggregate, gateDecision, heldOutHolds, tuningImproves, type QueryMetrics } from "./gate.js";
import { failureReport } from "./report.js";

const drops = { company: 0, location: 0, stage: 0, relevance: 0, recency: 0, link: 0 };

function row(query: string, kept: number, recent: number, valid: number, relevant: number | null = 80, extra = drops): QueryMetrics {
  return { query, kept, recent, valid, relevant, drops: extra };
}

describe("harness gate", () => {
  it("averages kept>0 rate, recent, and valid", () => {
    const value = aggregate([row("a", 0, 0, 0, 0), row("b", 2, 40, 50), row("c", 1, 80, 100), row("d", 3, 20, 10)]);
    expect(value.keptRate).toBe(0.75);
    expect(value.meanRecent).toBe(35);
    expect(value.meanValid).toBe(40);
  });

  it("accepts when held-out holds and tuning improves", () => {
    const before = aggregate([row("a", 0, 0, 0), row("b", 1, 40, 50)]);
    const after = aggregate([row("a", 2, 80, 90), row("b", 1, 40, 50)]);
    const held = aggregate([row("c", 1, 70, 80), row("d", 0, 0, 0, 40)]);
    expect(tuningImproves(before, after)).toBe(true);
    expect(heldOutHolds(held, held)).toBe(true);
    expect(
      gateDecision({ tuningBefore: before, tuningAfter: after, heldoutBefore: held, heldoutAfter: held }),
    ).toEqual({ accept: true });
  });

  it("rejects a held-out drop even when tuning improves", () => {
    const before = aggregate([row("a", 0, 0, 0)]);
    const after = aggregate([row("a", 4, 90, 90)]);
    const heldBefore = aggregate([row("c", 2, 80, 80)]);
    const heldAfter = aggregate([row("c", 0, 10, 10, 10)]);
    const decision = gateDecision({
      tuningBefore: before,
      tuningAfter: after,
      heldoutBefore: heldBefore,
      heldoutAfter: heldAfter,
    });
    expect(decision).toEqual({ accept: false, reason: "held-out aggregate dropped" });
  });

  it("rejects tuning that does not improve", () => {
    const same = aggregate([row("a", 1, 50, 50)]);
    expect(tuningImproves(same, same)).toBe(false);
    expect(gateDecision({ tuningBefore: same, tuningAfter: same, heldoutBefore: same, heldoutAfter: same })).toEqual({
      accept: false,
      reason: "tuning aggregate did not improve",
    });
  });

  it("flags empty keeps, weak relevance, and heavy company or link drops", () => {
    const text = failureReport([
      row("Bloomberg jobs", 0, 0, 0, 0, { ...drops, company: 6 }),
      row("Stripe software engineer", 3, 80, 80, 40, { ...drops, link: 5 }),
      row("Shell engineer", 2, 90, 90, 90),
    ]);
    expect(text).toContain("Bloomberg jobs: kept=0, %relevant<70, heavy company drops");
    expect(text).toContain("Stripe software engineer: %relevant<70, heavy link drops");
    expect(text).not.toContain("Shell engineer");
  });
});
