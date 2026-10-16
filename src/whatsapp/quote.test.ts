import { describe, expect, it } from "vitest";

import { quotedRank, wantsQuotedApply, wantsQuotedDetails } from "./quote.js";

const listings = [
  { rank: 1, url: "https://jobs.example/older-1" },
  { rank: 2, url: "https://jobs.example/older-2" },
];

describe("quoted replies", () => {
  it("treats a number or apply as aimed at the quoted list", () => {
    expect(wantsQuotedApply("2")).toBe(true);
    expect(wantsQuotedApply("apply")).toBe(true);
    expect(wantsQuotedApply("apply 2")).toBe(true);
    expect(wantsQuotedApply("#2")).toBe(true);
    expect(wantsQuotedApply("apply to the second one")).toBe(true);
    expect(wantsQuotedApply("I don't want to apply")).toBe(false);
  });

  it("reads a rank from the student's words, one bullet, or one url", () => {
    const list = "• *1. One* — A\nhttps://jobs.example/older-1\n\n• *2. Two* — A\nhttps://jobs.example/older-2";
    expect(quotedRank("2", list, listings)).toBe(2);
    expect(quotedRank("apply", list, listings)).toBe(0);
    expect(quotedRank("apply", "- *2. Two* — A\nhttps://jobs.example/older-2", listings)).toBe(2);
    expect(quotedRank("apply", "https://jobs.example/older-1", listings)).toBe(1);
    expect(quotedRank("more details", "• *2. Two* — A", listings)).toBe(2);
  });

  it("recognises a request for more details", () => {
    expect(wantsQuotedDetails("more details")).toBe(true);
    expect(wantsQuotedDetails("tell me more")).toBe(true);
    expect(wantsQuotedDetails("expand")).toBe(true);
    expect(wantsQuotedDetails("details 2")).toBe(true);
    expect(wantsQuotedDetails("tell me about visas")).toBe(false);
  });
});