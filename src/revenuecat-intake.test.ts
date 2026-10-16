import { describe, expect, it } from "vitest";

import { fitAnswer, splitListAnswers, yesNoAnswer } from "./jobs/missing-answers.js";
import { BOT, USER, message, saveProfile, setup } from "./testing/bot-harness.js";

/** The live RevenueCat transcript, 16 Oct 2026 09:42 Lagos: nine questions, one dash-list reply. */
const QUESTIONS = [
  { key: "other", label: "Are you legally authorized to work in your country of residence?" },
  { key: "other", label: "What kind of role are you hoping to grow into?" },
  { key: "other", label: "Where do you use RevenueCat most?", options: ["A Browser", "A Mobile App", "The API"] },
  { key: "other", label: "What do you build outside of work?" },
  { key: "other", label: "Do you have 3+ years of experience as a Data Analyst?" },
  { key: "other", label: "Are you comfortable working fully remote?" },
  { key: "other", label: "Which SQL tools have you used?", options: ["BigQuery", "Snowflake", "Databricks", "None"] },
  { key: "other", label: "Have you used Git?" },
  { key: "other", label: "Do you accept the GDPR candidate privacy notice?" },
];
const REPLY = [
  "- Yes",
  "- I would love to be a mobile app developer",
  "- A Browser",
  "- PCB building and hardware",
  "- yes I have 2+ years in Data Analysts",
  "- yes",
  "- TigerQL, Databricks",
  "- Yes I have used Git",
  "- Yes I accept GDPR",
].join("\n");

const neverJev = (calls: string[]) =>
  ({
    async decide(text: string) {
      calls.push(text);
      throw new Error("Jev must not see form answers");
    },
    async extract(text: string) {
      calls.push(text);
      return null;
    },
  }) as never;

async function revenueCatIntake(jevCalls: string[]) {
  const harness = setup({}, { jev: neverJev(jevCalls) });
  await saveProfile(harness.bot);
  harness.tinyfish.readPosting = async () => ({
    url: "https://jobs.ashbyhq.com/revenuecat/1",
    finalUrl: "https://jobs.ashbyhq.com/revenuecat/1",
    title: "Data Analyst",
    description: "Data Analyst at RevenueCat. Remote.",
    text: "Data Analyst at RevenueCat. Remote. Apply on this page today.",
    publishedDate: "",
    links: [],
    iframeLinks: [],
  });
  harness.tinyfish.form = {
    ...harness.tinyfish.form,
    title: "Data Analyst",
    company: "RevenueCat",
    applyUrl: "https://jobs.ashbyhq.com/revenuecat/1",
    fields: [{ key: "name", label: "name" }, { key: "email", label: "email" }, ...QUESTIONS] as never,
  };
  await harness.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
  const asked = await harness.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
  return { ...harness, asked };
}

describe("RevenueCat missing-fields transcript", () => {
  it("asks the nine questions once, as a numbered list", async () => {
    const jevCalls: string[] = [];
    const { asked } = await revenueCatIntake(jevCalls);
    const prompts = asked.filter((reply) => reply.text.includes("I still need"));
    expect(prompts).toHaveLength(1);
    const text = prompts[0]?.text ?? "";
    QUESTIONS.forEach((question, index) => expect(text).toContain(`${index + 1}. ${question.label}`));
    expect(text).not.toContain("Same as what I just sent");
  });

  it("maps the nine-line dash list in order, fits choices and the 3+ years bar, and moves on without Jev or a search", async () => {
    const jevCalls: string[] = [];
    const { bot, store } = await revenueCatIntake(jevCalls);
    const replies = await bot.handle(message({ id: "list", text: REPLY }), BOT);
    const text = replies.map((reply) => reply.text).join("\n");
    expect(jevCalls).toEqual([]);
    expect(text).not.toContain("Same as what I just sent");
    expect(text).not.toContain("I still need");
    expect(text).toContain("RevenueCat");
    const extras = store.getIntake(USER)?.extras ?? {};
    expect(extras).toEqual({
      "Are you legally authorized to work in your country of residence?": "Yes",
      "What kind of role are you hoping to grow into?": "I would love to be a mobile app developer",
      "Where do you use RevenueCat most?": "A Browser",
      "What do you build outside of work?": "PCB building and hardware",
      "Do you have 3+ years of experience as a Data Analyst?": "No",
      "Are you comfortable working fully remote?": "Yes",
      "Which SQL tools have you used?": "Databricks",
      "Have you used Git?": "Yes",
      "Do you accept the GDPR candidate privacy notice?": "Yes",
    });
  });

  it("takes a bare Yes as the first answer, not a confirm or a repeated search, and re-asks only the rest", async () => {
    const jevCalls: string[] = [];
    const { bot, store } = await revenueCatIntake(jevCalls);
    const replies = await bot.handle(message({ id: "y1", text: "Yes" }), BOT);
    const text = replies.map((reply) => reply.text).join("\n");
    expect(jevCalls).toEqual([]);
    expect(text).not.toContain("Same as what I just sent");
    expect(text).not.toMatch(/Nothing is waiting for confirm/);
    expect(text).toContain("I couldn't match that");
    expect(text).toContain("1. Are you legally authorized");
    expect(store.getIntake(USER)?.stage).toBe("fields");
  });

  it("still reads the list when the line breaks were lost", async () => {
    const jevCalls: string[] = [];
    const { bot, store } = await revenueCatIntake(jevCalls);
    await bot.handle(message({ id: "flat", text: REPLY.replace(/\n/g, " ") }), BOT);
    expect(jevCalls).toEqual([]);
    const extras = store.getIntake(USER)?.extras ?? {};
    expect(Object.keys(extras)).toHaveLength(9);
    expect(extras["Which SQL tools have you used?"]).toBe("Databricks");
  });
});

describe("answer fitting", () => {
  it("compares years against the question's bar", () => {
    expect(yesNoAnswer("Do you have 3+ years of experience?", "yes I have 2+ years")).toBe("No");
    expect(yesNoAnswer("Do you have 3+ years of experience?", "4 years")).toBe("Yes");
    expect(yesNoAnswer("Have you used Git?", "Yes I have used Git")).toBe("Yes");
    expect(yesNoAnswer("Have you used Git?", "no, never")).toBe("No");
  });

  it("picks the closest option and leaves free text alone", () => {
    expect(fitAnswer("Which SQL tools have you used?", "TigerQL, Databricks", ["BigQuery", "Snowflake", "Databricks", "None"])).toBe("Databricks");
    expect(fitAnswer("Years of SQL experience", "2", ["None", "Less than 1 year", "1-2 years", "3+ years"])).toBe("1-2 years");
    expect(fitAnswer("Do you need sponsorship?", "No", ["Yes", "No"])).toBe("No");
    expect(fitAnswer("What do you build outside of work?", "PCB building")).toBe("PCB building");
    expect(splitListAnswers("- a - b - c")).toEqual(["a", "b", "c"]);
  });
});
