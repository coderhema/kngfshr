import { describe, expect, it } from "vitest";

import { resolveHeldChoice } from "./bot.js";
import type { NeededField } from "./jobs/form.js";
import { countryName, dialFromPhone, matchOptions, profileOption } from "./jobs/option-match.js";
import { pickListed } from "./steel/fill.js";
import { BOT, USER, message, saveProfile, setup } from "./testing/bot-harness.js";

/** The Greenhouse phone-country list from the bug screenshot, alphabetical, with Other last. */
const COUNTRIES = [
  "Åland Islands +358",
  "Albania +355",
  "Algeria +213",
  "American Samoa +1",
  "Andorra +376",
  "Angola +244",
  "Anguilla +1",
  "Antigua and Barbuda +1",
  "Argentina +54",
  "Ghana +233",
  "Nicaragua +505",
  "Niger +227",
  "Nigeria +234",
  "Niue +683",
  "United Kingdom +44",
  "United States +1",
  "Canada +1",
  "Other",
];

describe("matching a long option list", () => {
  it("finds the country by name, code, alias, or accents, never a near neighbour", () => {
    expect(matchOptions("Nigeria", COUNTRIES)).toEqual(["Nigeria +234"]);
    expect(matchOptions("nigeria.", COUNTRIES)).toEqual(["Nigeria +234"]);
    expect(matchOptions("+234", COUNTRIES)).toEqual(["Nigeria +234"]);
    expect(matchOptions("234", COUNTRIES)).toEqual(["Nigeria +234"]);
    expect(matchOptions("Niger", COUNTRIES)).toEqual(["Niger +227"]);
    expect(matchOptions("aland islands", COUNTRIES)).toEqual(["Åland Islands +358"]);
    expect(matchOptions("UK", COUNTRIES)).toEqual(["United Kingdom +44"]);
    expect(matchOptions("Nigeria +234", COUNTRIES)).toEqual(["Nigeria +234"]);
    expect(matchOptions("+1", COUNTRIES).length).toBeGreaterThan(1);
    expect(matchOptions("Ni", COUNTRIES)).toEqual(["Nicaragua +505", "Niger +227", "Nigeria +234", "Niue +683"]);
    expect(matchOptions("Wakanda", COUNTRIES)).toEqual([]);
    expect(matchOptions("Other", COUNTRIES)).toEqual([]);
  });

  it("reads the saved profile when exactly one option fits", () => {
    expect(countryName("NG")).toBe("Nigeria");
    expect(dialFromPhone("+2348012345678", COUNTRIES)).toBe("234");
    expect(profileOption("Country", COUNTRIES, { phone: "+2348012345678" })).toBe("Nigeria +234");
    expect(profileOption("Country", COUNTRIES, { basedCountry: "GH" })).toBe("Ghana +233");
    expect(profileOption("Country", COUNTRIES, { phone: "+15551234567" })).toBe("");
    expect(profileOption("Country", COUNTRIES, { phone: "+15551234567", basedCountry: "CA" })).toBe("Canada +1");
    expect(profileOption("Why do you want this job?", COUNTRIES, { phone: "+2348012345678" })).toBe("");
  });

  it("lets the filler pick the real option for a typed country", () => {
    expect(pickListed("Country", "Nigeria", COUNTRIES)).toBe("Nigeria +234");
    expect(pickListed("Country", "+44", COUNTRIES)).toBe("United Kingdom +44");
    expect(pickListed("Country", "Ni", COUNTRIES)).toBe("");
  });

  it("resolves a reply to a live long-list question", () => {
    expect(resolveHeldChoice("Nigeria", COUNTRIES)).toEqual({ value: "Nigeria +234" });
    expect(resolveHeldChoice("Ni", COUNTRIES)).toEqual({ reply: expect.any(String), choices: ["Nicaragua +505", "Niger +227", "Nigeria +234", "Niue +683"] });
    expect(resolveHeldChoice("Wakanda", COUNTRIES)).toEqual({ reply: expect.stringContaining("couldn't find") });
    expect(resolveHeldChoice("Other", ["Yes", "No"])).toEqual({ reply: expect.stringContaining("Type your answer") });
    expect(resolveHeldChoice("Yes", ["Yes", "No"])).toEqual({ value: "Yes" });
  });
});

function heldCountry(options: { refuse?: number } = {}) {
  const answers: string[] = [];
  let refusals = options.refuse ?? 0;
  let phase: "ask" | "ready" = "ask";
  const ask = { label: "Country", options: COUNTRIES };
  const harness = setup(
    {},
    {
      browser: {
        holdsBeforeSubmit: () => true,
        async startApplication() {
          return { taskId: "browser-1" };
        },
        async applicationRun() {
          return phase === "ask"
            ? { runId: "browser-1", status: "COMPLETED", result: { submitted: false, asks: [ask], notes: "asked" } }
            : { runId: "browser-1", status: "COMPLETED", result: { submitted: false, ready: true, confirmation: "Filled. Waiting for confirm.", notes: "" } };
        },
        async cancelApplication() {},
        pendingAsk: () => (phase === "ask" ? ask : null),
        async answerHeld(input: { label: string; value: string }) {
          answers.push(`${input.label}:${input.value}`);
          if (refusals > 0) {
            refusals -= 1;
            return "ask";
          }
          phase = "ready";
          return "filled";
        },
      },
    },
  );
  return { ...harness, answers };
}

async function startHeld(harness: ReturnType<typeof heldCountry>) {
  await saveProfile(harness.bot);
  await harness.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
  await harness.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
  await harness.bot.handle(message({ id: "c1", text: "confirm" }), BOT);
  return harness.bot.refreshApplications();
}

describe("a live form question with a long list", () => {
  it("asks as text, not a poll of the first eleven, and fills the typed country", async () => {
    const harness = heldCountry();
    const asked = await startHeld(harness);
    expect(asked[0]?.text).toContain("Country");
    expect(asked[0]?.text).toContain("Type your answer");
    expect(asked[0]?.prompt).toBeUndefined();
    await harness.bot.handle(message({ id: "q1", text: "Nigeria" }), BOT);
    expect(harness.answers).toEqual(["Country:Nigeria +234"]);
  });

  it("polls only the matches, and Other asks the student to type", async () => {
    const harness = heldCountry();
    await startHeld(harness);
    const few = await harness.bot.handle(message({ id: "q1", text: "Ni" }), BOT);
    expect(harness.answers).toEqual([]);
    expect(few[0]?.prompt?.sections[0]?.choices.map((choice) => choice.id)).toEqual(["Nicaragua +505", "Niger +227", "Nigeria +234", "Niue +683", "Other"]);
    const other = await harness.bot.handle(message({ id: "q2", text: "Other" }), BOT);
    expect(harness.answers).toEqual([]);
    expect(other[0]?.text).toContain("Type your answer");
    expect(other[0]?.prompt).toBeUndefined();
    await harness.bot.handle(message({ id: "q3", text: "Nigeria +234" }), BOT);
    expect(harness.answers).toEqual(["Country:Nigeria +234"]);
  });

  it("never resends the same poll when the form refuses an answer", async () => {
    const harness = heldCountry({ refuse: 5 });
    await startHeld(harness);
    const first = await harness.bot.handle(message({ id: "q1", text: "Nigeria" }), BOT);
    expect(first[0]?.text).toContain("didn't accept");
    expect(first[0]?.prompt).toBeUndefined();
    const second = await harness.bot.handle(message({ id: "q2", text: "+234" }), BOT);
    expect(second[0]?.text).toContain("still won't take");
    expect(second[0]?.prompt).toBeUndefined();
    // No timer or refresh re-asks it.
    const ticks = [...(await harness.bot.refreshApplications()), ...(await harness.bot.refreshApplications())];
    expect(ticks.filter((reply) => reply.text.includes("Country"))).toEqual([]);
  });
});

describe("a long list before the fill", () => {
  const OFFICE: NeededField = {
    key: "other",
    label: "Preferred office",
    options: ["Abuja", "Accra", "Cairo", "Cape Town", "Dakar", "Johannesburg", "Kampala", "Kigali", "Lagos Island", "Lagos Mainland", "Lusaka", "Nairobi", "Other"],
  };

  async function intake(fields: NeededField[]) {
    const harness = setup();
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

  it("fills a country list from the saved phone number and says so", async () => {
    const { store, asked } = await intake([{ key: "other", label: "Country", options: COUNTRIES }, { key: "other", label: "Why do you want this role?" }]);
    expect(store.getIntake(USER)?.extras.Country).toBe("Nigeria +234");
    const text = asked.map((reply) => reply.text).join("\n");
    expect(text).toContain("Country: Nigeria +234 (from your profile)");
    expect(text).toContain("Why do you want this role?");
  });

  it("asks a long list as text, then polls only the matches", async () => {
    const { bot, store, asked } = await intake([OFFICE, { key: "other", label: "Why do you want this role?" }]);
    const first = asked.find((reply) => reply.text.includes("Preferred office"));
    expect(first?.prompt).toBeUndefined();
    const few = await bot.handle(message({ id: "o1", text: "Lagos" }), BOT);
    expect(few.find((reply) => reply.prompt)?.prompt?.sections[0]?.choices.map((choice) => choice.id)).toEqual(["Lagos Island", "Lagos Mainland", "Other"]);
    const other = await bot.handle(message({ id: "oo", text: "Other" }), BOT);
    expect(other.map((reply) => reply.text).join("\n")).toContain("Type your answer");
    expect(other.find((reply) => reply.prompt)).toBeUndefined();
    expect(store.getIntake(USER)?.extras["Preferred office"]).toBeUndefined();
    await bot.handle(message({ id: "o2", text: "Lagos Mainland" }), BOT);
    expect(store.getIntake(USER)?.extras["Preferred office"]).toBe("Lagos Mainland");
  });
});
