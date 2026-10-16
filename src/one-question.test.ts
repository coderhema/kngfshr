import { describe, expect, it } from "vitest";

import { readFieldReply } from "./bot.js";
import { matchFieldOption, normalizeFields, type NeededField } from "./jobs/form.js";
import { looksLikeAnswerList } from "./jobs/missing-answers.js";
import { BOT, USER, message, saveProfile, setup } from "./testing/bot-harness.js";

const TOOLS: NeededField = { key: "other", label: "Which SQL tools have you used?", options: ["BigQuery", "Snowflake", "Databricks", "None"], multi: true };
const WHERE: NeededField = { key: "other", label: "Where are you based?", options: ["Lagos", "Abuja", "Port Harcourt"] };
const WHY: NeededField = { key: "other", label: "Why do you want this role?" };

async function intake(fields: NeededField[], options: Parameters<typeof setup>[1] = {}) {
  const harness = setup({}, options);
  await saveProfile(harness.bot);
  harness.tinyfish.form = {
    ...harness.tinyfish.form,
    title: "Data Analyst",
    company: "Acme",
    applyUrl: "https://jobs.ashbyhq.com/acme/1",
    fields: [{ key: "name", label: "name" }, { key: "email", label: "email" }, ...fields] as never,
  };
  await harness.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
  const asked = await harness.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
  return { ...harness, asked };
}

describe("one form question at a time", () => {
  it("sends a checkbox question as a multi-select poll and saves typed picks", async () => {
    const { bot, store, asked } = await intake([TOOLS, WHY]);
    const poll = asked.find((reply) => reply.prompt);
    expect(poll?.text).toContain("Which SQL tools");
    expect(poll?.text).not.toContain("Why do you want");
    expect(poll?.prompt?.multi).toBe(true);
    expect(poll?.prompt?.sections[0]?.choices.map((choice) => choice.id)).toEqual(TOOLS.options);
    const next = await bot.handle(message({ id: "pick", text: "snowflake and databricks" }), BOT);
    expect(store.getIntake(USER)?.extras[TOOLS.label]).toBe("Snowflake, Databricks");
    const text = next.map((reply) => reply.text).join("\n");
    expect(text).toContain("Why do you want this role?");
    expect(next.find((reply) => reply.prompt)).toBeUndefined();
  });

  it("takes a poll vote, then a free-text answer, then moves to the fill", async () => {
    const { bot, store } = await intake([WHERE, WHY]);
    await bot.handle(message({ id: "vote", text: "Abuja" }), BOT);
    expect(store.getIntake(USER)?.extras[WHERE.label]).toBe("Abuja");
    const done = await bot.handle(message({ id: "why", text: "I love working with data and want to learn from your team." }), BOT);
    expect(store.getIntake(USER)?.extras[WHY.label]).toBe("I love working with data and want to learn from your team.");
    const text = done.map((reply) => reply.text).join("\n");
    expect(text).not.toContain("*Why do you want this role?*");
    expect(text).toContain("Abuja");
  });

  it("feeds a voice-note transcript into the open question and says what it heard", async () => {
    const { bot, store } = await intake([WHERE, WHY], {
      transcribeVoice: async () => ({ text: "Port Harcourt.", confidence: 0.93, language: "en" }),
    });
    const replies = await bot.handle(message({ id: "vn", text: "", audio: { mimetype: "audio/ogg; codecs=opus", seconds: 2 } }), BOT);
    expect(store.getIntake(USER)?.extras[WHERE.label]).toBe("Port Harcourt");
    const text = replies.map((reply) => reply.text).join("\n");
    expect(text).toContain("Why do you want this role?");
  });
});

describe("reading one reply", () => {
  it("matches typed options strictly and re-asks a mismatch", () => {
    expect(matchFieldOption(WHERE, "lagos.")).toBe("Lagos");
    expect(matchFieldOption(WHERE, "Kano")).toBeNull();
    expect(matchFieldOption(TOOLS, "BigQuery, None")).toBe("BigQuery, None");
    expect(matchFieldOption({ ...TOOLS, multi: false }, "BigQuery, Snowflake")).toBeNull();
    expect(readFieldReply("Kano", [WHERE, WHY])).toEqual({ reask: expect.stringContaining("isn't one of the choices") });
  });

  it("answers only the first open question unless the reply is a clear list or labeled", () => {
    const one = readFieldReply("Because I like data", [WHY, WHERE]);
    expect(one).toEqual({ answered: { draft: {}, extras: { [WHY.label]: "Because I like data" } } });
    const listed = readFieldReply("1. Because I like data\n2. Lagos", [WHY, WHERE]);
    expect("answered" in listed && listed.answered.extras).toEqual({ [WHY.label]: "Because I like data", [WHERE.label]: "Lagos" });
    const labeled = readFieldReply("Where are you based?: Abuja", [WHY, WHERE]);
    expect("answered" in labeled && labeled.answered.extras).toEqual({ [WHERE.label]: "Abuja" });
    expect(readFieldReply("find me software jobs in lagos", [WHY, WHERE])).toEqual({ reask: expect.any(String) });
  });

  it("tells a list from a multi-line answer", () => {
    expect(looksLikeAnswerList("- a\n- b", 3)).toBe(true);
    expect(looksLikeAnswerList("1. a 2. b", 3)).toBe(true);
    expect(looksLikeAnswerList("a\nb\nc", 3)).toBe(true);
    expect(looksLikeAnswerList("I like data\nand people", 3)).toBe(false);
    expect(looksLikeAnswerList("- a\n- b", 1)).toBe(false);
  });

  it("marks checkbox groups as multi-select", () => {
    const fields = normalizeFields([
      { key: "tools", label: "Tools", options: ["A", "B"], type: "checkbox" },
      { key: "city", label: "City", options: ["X", "Y"], type: "select" },
    ]);
    expect(fields[0]?.multi).toBe(true);
    expect(fields[1]?.multi).toBeUndefined();
  });
});
