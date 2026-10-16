import { describe, expect, it } from "vitest";

import { answersFrom, type NeededField } from "./form.js";
import { isSkipAnswer, splitListAnswers, validateModelAnswers } from "./missing-answers.js";
import { askMissingFields } from "../messages.js";

const FIELDS: NeededField[] = [
  { key: "other", label: "Address" },
  { key: "other", label: "Salary" },
  { key: "location", label: "Location" },
];

describe("splitListAnswers", () => {
  it("splits dash, bullet, numbered, and per-line replies", () => {
    expect(splitListAnswers("- a\n- b\n- c")).toEqual(["a", "b", "c"]);
    expect(splitListAnswers("• a\n* b")).toEqual(["a", "b"]);
    expect(splitListAnswers("1. a\n2) b\n(3) c")).toEqual(["a", "b", "c"]);
    expect(splitListAnswers("a\n\nb")).toEqual(["a", "b"]);
    expect(splitListAnswers("1. a 2. b 3. c")).toEqual(["a", "b", "c"]);
    expect(splitListAnswers("2 weeks")).toEqual(["2 weeks"]);
    expect(splitListAnswers("I have 2. 5 years")).toEqual(["I have 2. 5 years"]);
  });

  it("knows a skip", () => {
    expect(isSkipAnswer("skip")).toBe(true);
    expect(isSkipAnswer("-")).toBe(true);
    expect(isSkipAnswer("N/A")).toBe(false);
  });
});

describe("answersFrom with lists", () => {
  it("matches list items to the questions in order, profile fields included", () => {
    const answered = answersFrom("- 12 Broad St\n- 200000\n- Lagos", FIELDS);
    expect(answered.extras).toEqual({ Address: "12 Broad St", Salary: "200000" });
    expect(answered.draft.city).toBe("Lagos");
  });

  it("leaves skipped items open and keeps labelled answers", () => {
    const answered = answersFrom("Address: 12 Broad St\n- skip", FIELDS);
    expect(answered.extras).toEqual({ Address: "12 Broad St" });
  });
});

describe("validateModelAnswers", () => {
  it("keeps answers grounded in the message and drops invented ones", () => {
    const content = JSON.stringify({
      answers: [
        { question: 1, answer: "12 Broad Street" },
        { question: 2, answer: "300000" },
        { question: 9, answer: "x" },
      ],
    });
    expect(validateModelAnswers(content, "I'm at 12 Broad street.", ["Address", "Salary"])).toEqual({ Address: "12 Broad Street" });
    expect(validateModelAnswers("not json", "x", ["Address"])).toBeNull();
  });
});

describe("askMissingFields", () => {
  it("sends the questions as a numbered list", () => {
    const text = askMissingFields("Ward nurse", ["Address", "Salary"]);
    expect(text).toContain("1. Address\n2. Salary");
    expect(text).toContain("one answer per line");
  });
});
