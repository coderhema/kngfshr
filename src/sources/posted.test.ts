import { describe, expect, it } from "vitest";

import { formatPostedLabel, oneLineSummary, parsePostedAt, postedPhrase } from "./posted.js";

const NOW = Date.UTC(2026, 9, 14, 15, 0, 0);

describe("parsePostedAt", () => {
  it("reads ISO dates, unix timestamps, and named dates", () => {
    expect(parsePostedAt("2026-10-11")).toBe(Date.UTC(2026, 9, 11));
    expect(parsePostedAt("2026-10-11T08:30:00.000Z")).toBe(Date.parse("2026-10-11T08:30:00.000Z"));
    expect(parsePostedAt("11 October 2026")).toBe(Date.UTC(2026, 9, 11));
    expect(parsePostedAt("Oct 11, 2026")).toBe(Date.UTC(2026, 9, 11));
    const ms = Date.UTC(2026, 9, 11);
    expect(parsePostedAt(ms)).toBe(ms);
    expect(parsePostedAt(Math.floor(ms / 1000))).toBe(ms);
  });

  it("reads a relative board phrase from a fixed clock and ignores text that is not a date", () => {
    expect(parsePostedAt("posted 3 days ago", NOW)).toBe(Date.UTC(2026, 9, 11));
    expect(parsePostedAt("Posted: yesterday", NOW)).toBe(Date.UTC(2026, 9, 13));
    expect(parsePostedAt("3 days ago", NOW)).toBe(Date.UTC(2026, 9, 11));
    expect(parsePostedAt("today", NOW)).toBe(Date.UTC(2026, 9, 14));
    expect(parsePostedAt("")).toBeNull();
    expect(parsePostedAt("not a date")).toBeNull();
    expect(parsePostedAt(0)).toBeNull();
    expect(parsePostedAt(undefined)).toBeNull();
    expect(postedPhrase("Ward nurse. Apply today in Lagos")).toBe("");
    expect(parsePostedAt(postedPhrase("Ward nurse. Apply today in Lagos"), NOW)).toBeNull();
    expect(postedPhrase("Frontend intern. Posted 3 days ago.")).toBe("Posted 3 days ago");
  });
});

describe("formatPostedLabel", () => {
  it("prints a relative age plus the calendar date, and unknown only when there is no date", () => {
    expect(formatPostedLabel(Date.UTC(2026, 9, 11), NOW)).toBe("Posted 3 days ago (Oct 11)");
    expect(formatPostedLabel(Date.UTC(2026, 9, 13), NOW)).toBe("Posted yesterday (Oct 13)");
    expect(formatPostedLabel(Date.UTC(2026, 9, 14), NOW)).toBe("Posted today (Oct 14)");
    expect(formatPostedLabel(Date.UTC(2025, 9, 11), NOW)).toBe("Posted 1 year ago (Oct 11, 2025)");
    expect(formatPostedLabel(null, NOW)).toBe("Posted: unknown");
  });
});

describe("oneLineSummary", () => {
  it("keeps one real sentence and drops boilerplate and the title", () => {
    expect(oneLineSummary("Build React features for the checkout team. Must know TypeScript.", "Frontend Intern")).toBe(
      "Build React features for the checkout team",
    );
    expect(oneLineSummary("Frontend Intern", "Frontend Intern")).toBe("");
    expect(oneLineSummary("Entry-level. Open to international applicants.", "Ward nurse")).toBe("");
    expect(oneLineSummary("Ward nurse. Apply today in Lagos", "Ward nurse")).toBe("");
  });
});
