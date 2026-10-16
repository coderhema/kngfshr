import { describe, expect, it } from "vitest";

import { ChatError } from "./client.js";
import { message, setup, BOT, NOW } from "../testing/bot-harness.js";
import type { Logger } from "../types.js";

function captureLog(): { log: Logger; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  return {
    errors,
    warnings,
    log: {
      info() {},
      warn(line) {
        warnings.push(line);
      },
      error(line) {
        errors.push(line);
      },
    },
  };
}

describe("chat fallback", () => {
  it("uses the local planner after a ChatError and skips the model for 10 minutes on HTTP 402", async () => {
    let now = NOW;
    const seen: string[] = [];
    const { bot, tinyfish } = setup(
      {},
      {
        now: () => now,
        jev: {
          async decide(text) {
            seen.push(text);
            throw new ChatError("HTTP 402 payment_required");
          },
          async extract() {
            return null;
          },
        },
      },
    );
    const first = await bot.handle(message({ id: "q1", text: "Ward nurse in Lagos", timestamp: now }), BOT);
    expect(first.map((reply) => reply.text).join("\n")).not.toMatch(/hit an error/i);
    expect(seen).toEqual(["Ward nurse in Lagos"]);
    expect(tinyfish.searches.length).toBeGreaterThan(0);
    const before = seen.length;
    await bot.handle(message({ id: "q2", text: "data analyst in Berlin", timestamp: now }), BOT);
    expect(seen).toHaveLength(before);
    now = NOW + 10 * 60_000;
    await bot.handle(message({ id: "q3", text: "product manager in Accra", timestamp: now }), BOT);
    expect(seen).toHaveLength(before + 1);
  });

  it("does not start the cooldown after a non-quota ChatError", async () => {
    const seen: string[] = [];
    const { bot } = setup(
      {},
      {
        jev: {
          async decide(text) {
            seen.push(text);
            throw new ChatError("HTTP 500 busy");
          },
          async extract() {
            return null;
          },
        },
      },
    );
    await bot.handle(message({ id: "n1", text: "Ward nurse in Lagos" }), BOT);
    await bot.handle(message({ id: "n2", text: "data analyst in Berlin" }), BOT);
    expect(seen).toEqual(["Ward nurse in Lagos", "data analyst in Berlin"]);
  });

  it("falls back when the slot reader hits a quota and then skips it", async () => {
    let now = NOW;
    const seen: string[] = [];
    const { bot } = setup(
      {},
      {
        now: () => now,
        readSlots: async (text) => {
          seen.push(text);
          throw new ChatError("HTTP 429 slow down");
        },
      },
    );
    const first = await bot.handle(message({ id: "r1", text: "looking for a stelle", timestamp: now }), BOT);
    expect(first.map((reply) => reply.text).join("\n")).not.toMatch(/hit an error/i);
    expect(seen).toEqual(["looking for a stelle"]);
    await bot.handle(message({ id: "r2", text: "looking for another stelle", timestamp: now }), BOT);
    expect(seen).toHaveLength(1);
    now = NOW + 10 * 60_000;
    await bot.handle(message({ id: "r3", text: "looking for a third stelle", timestamp: now }), BOT);
    expect(seen).toHaveLength(2);
  });

  it("logs the redacted error message", async () => {
    const captured = captureLog();
    const { bot } = setup(
      {},
      {
        log: captured.log,
        jev: {
          async decide() {
            throw new Error("boom csk_testkey and nvapi-secret");
          },
          async extract() {
            return null;
          },
        },
      },
    );
    const replies = await bot.handle(message({ id: "e1", text: "Ward nurse in Lagos" }), BOT);
    expect(replies[0]?.text).toMatch(/hit an error/i);
    expect(captured.errors[0]).toContain("Error:");
    expect(captured.errors[0]).toContain("boom");
    expect(captured.errors[0]).toContain("[redacted]");
    expect(captured.errors[0]).not.toContain("csk_testkey");
    expect(captured.errors[0]).not.toContain("nvapi-secret");
  });

  it("dedupes a phone and a LID within 8 seconds and ignores an edit of a handled message", async () => {
    const phone = "15550002222@s.whatsapp.net";
    const lid = "999888777@lid";
    const { bot } = setup({ duplicateWindowMs: 8_000 });
    const first = await bot.handle(message({ id: "d1", text: "!help", senderJid: lid, chatJid: lid }), BOT);
    expect(first.length).toBeGreaterThan(0);
    const second = await bot.handle(
      message({ id: "d2", text: "!help", senderJid: phone, chatJid: phone, aliasJid: lid }),
      BOT,
    );
    expect(second).toEqual([]);
    const third = await bot.handle(
      message({ id: "d3", text: "!jobs nurse in Lagos", senderJid: phone, chatJid: phone, aliasJid: lid }),
      BOT,
    );
    expect(third.length).toBeGreaterThan(0);
    const fourth = await bot.handle(message({ id: "d4", text: "!jobs nurse in Lagos", senderJid: lid, chatJid: lid }), BOT);
    expect(fourth).toEqual([]);

    const { bot: edited, tinyfish: edits } = setup();
    const help = await edited.handle(message({ id: "m1", text: "!help" }), BOT);
    expect(help.length).toBeGreaterThan(0);
    const again = await edited.handle(message({ id: "m2", text: "!jobs nurse in Lagos", editedFromId: "m1" }), BOT);
    expect(again).toEqual([]);
    expect(edits.searches).toHaveLength(0);
    const fresh = await edited.handle(message({ id: "m3", text: "!help", editedFromId: "never-seen" }), BOT);
    expect(fresh.length).toBeGreaterThan(0);
  });
});
