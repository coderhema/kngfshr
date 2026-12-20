import { describe, expect, it } from "vitest";

import {
  etaMinutes,
  lagosStamp,
  proofCaption,
  queueNotice,
  quotaMessage,
  startOfLagosDay,
  triesLeftLine,
  unconfirmedText,
} from "./apply-queue.js";


describe("apply queue", () => {
  it("estimates the wait from the queue position and the session length", () => {
    expect(etaMinutes(1, 2, 10)).toBe(10);
    expect(etaMinutes(2, 2, 10)).toBe(10);
    expect(etaMinutes(3, 2, 10)).toBe(20);
    expect(queueNotice("Ward nurse", 2, 10)).toContain("#2");
    expect(queueNotice("Ward nurse", 2, 10)).toContain("10 minutes");
  });

  it("resets the daily quota at midnight in Lagos and phrases the tries that remain", () => {
    const beforeMidnight = Date.parse("2026-10-14T22:30:00.000Z");
    const afterMidnight = Date.parse("2026-10-14T23:30:00.000Z");
    expect(startOfLagosDay(beforeMidnight)).toBe(Date.parse("2026-10-13T23:00:00.000Z"));
    expect(startOfLagosDay(afterMidnight)).toBe(Date.parse("2026-10-14T23:00:00.000Z"));
    expect(triesLeftLine(1, 2)).toBe("1 of 2 left today");
    expect(triesLeftLine(2, 2)).toBe("0 of 2 left today");
    expect(quotaMessage(2)).toContain("today's 2");
    expect(quotaMessage(2)).toContain("0 of 2 left today");
    expect(quotaMessage(2)).toContain("midnight in Lagos");
    expect(unconfirmedText("Ward nurse")).toContain("doesn't count");
    const caption = proofCaption({ title: "Ward nurse", company: "Kuda", now: beforeMidnight });
    expect(caption).toContain("Ward nurse");
    expect(caption).toContain("Kuda");
    expect(caption).toContain(lagosStamp(beforeMidnight));
    expect(lagosStamp(beforeMidnight)).toContain("23:30");
  });
});
