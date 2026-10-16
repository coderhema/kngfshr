import { describe, expect, it } from "vitest";

import { ChatError } from "../chat/client.js";
import type { ChatClient } from "../chat/types.js";
import { BOT, message, setup } from "../testing/bot-harness.js";
import { mergeModelSlots, modelSlotReader, validateModelSlots, worthReading } from "./slot-model.js";
import { extractSlots } from "./slots.js";

function reply(fields: Record<string, string>): string {
  return JSON.stringify({ role: "", company: "", location: "", stage: "", workplace: "", ...fields });
}

describe("model slot fallback", () => {
  it("keeps only slots that check out against the known lists or the message", () => {
    expect(validateModelSlots(reply({ role: "nurse", location: "Germany", stage: "job" }), "Krankenschwester Stelle")).toEqual({
      role: "nurse",
      location: "Germany",
      country: "DE",
      stage: "job",
    });
    expect(validateModelSlots(reply({ company: "Initech" }), "jobs at a bank")).toBeNull();
    expect(validateModelSlots(reply({ company: "Initech" }), "an Initech placement")).toEqual({ company: "Initech" });
    expect(validateModelSlots(reply({ company: "kpmg" }), "big four audit")).toEqual({ company: "KPMG" });
    expect(validateModelSlots(reply({ company: "SWE" }), "SWE stuff")).toBeNull();
    expect(validateModelSlots(reply({ location: "Atlantis", role: "wizard" }), "wizard in Atlantis")).toBeNull();
    expect(validateModelSlots(reply({ stage: "gig" }), "a gig")).toBeNull();
    expect(validateModelSlots("not json", "anything")).toBeNull();
  });

  it("lets the parser win and the model fill only empty slots", () => {
    const parsed = extractSlots("SWE internship in London");
    const merged = mergeModelSlots(parsed, { role: "data scientist", location: "Paris", country: "FR", company: "Google", workplace: "remote" });
    expect(merged).toMatchObject({ role: "software engineer", location: "London", country: "GB", stage: "internship", company: "Google", workplace: "remote" });
    const worldwide = mergeModelSlots(extractSlots("worldwide"), { location: "Paris", country: "FR" });
    expect(worldwide).toMatchObject({ location: "", country: null, anyPlace: true });
  });

  it("gives up after the timeout and on a thrown error", async () => {
    const hung: ChatClient = { complete: () => new Promise(() => {}) };
    expect(await modelSlotReader(hung, 10)("nurse stelle")).toBeNull();
    const broken: ChatClient = {
      complete: async () => {
        throw new Error("down");
      },
    };
    expect(await modelSlotReader(broken, 10)("nurse stelle")).toBeNull();
    const quota: ChatClient = {
      complete: async () => {
        throw new ChatError("HTTP 402 payment_required");
      },
    };
    await expect(modelSlotReader(quota, 1_000)("looking for a stelle")).rejects.toBeInstanceOf(ChatError);
    const asked: unknown[] = [];
    const good: ChatClient = {
      complete: async (input) => {
        asked.push(input.responseFormat?.json_schema.name, input.tools.length, input.messages.length);
        return { content: reply({ role: "nurse" }), toolCalls: [] };
      },
    };
    expect(await modelSlotReader(good, 1_000)("Krankenschwester Stelle")).toEqual({ role: "nurse" });
    expect(asked).toEqual(["search_slots", 0, 2]);
  });

  it("reads only messages that sound like a search", () => {
    expect(worthReading("Krankenschwester Stelle")).toBe(true);
    expect(worthReading("thanks so much")).toBe(false);
    expect(worthReading("ok")).toBe(false);
  });

  it("searches on a message only the model could place, and skips the model for one the parser placed", async () => {
    const read: string[] = [];
    const { bot } = setup(
      {},
      {
        readSlots: async (text) => {
          read.push(text);
          return text.includes("Krankenschwester") ? { role: "nurse", stage: "job" } : null;
        },
      },
    );
    const replies = await bot.handle(message({ id: "de-1", text: "Krankenschwester Stelle bitte" }), BOT);
    const text = replies.map((item) => item.text).join("\n");
    expect(text).toContain("Looking for: Nurse");
    expect(text).toContain("https://apply.workable.com/j/nurse");
    await bot.handle(message({ id: "de-2", text: "nurse jobs in Lagos" }), BOT);
    expect(read).toEqual(["Krankenschwester Stelle bitte"]);
  });
});
