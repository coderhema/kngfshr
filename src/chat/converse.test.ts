import { describe, expect, it } from "vitest";

import { Store } from "../store.js";
import { CareerGuide, type ChatTurn } from "./converse.js";
import type { ChatClient, ChatCompletion, ChatWireMessage } from "./types.js";

const TURN: ChatTurn = {
  audience: "dm",
  allowSubmit: false,
  allowDelete: false,
  language: "en",
  intent: "search",
  privateNotes: [],
};

describe("CareerGuide", () => {
  it("runs one tool round and keeps only the spoken turns", async () => {
    const batches: ChatWireMessage[][] = [];
    const tools: string[] = [];
    const client: ChatClient = {
      async complete(input): Promise<ChatCompletion> {
        batches.push(input.messages);
        if (batches.length === 1) {
          return {
            content: "",
            toolCalls: [{ id: "call-1", name: "search_jobs", arguments: "{\"role\":\"nurse\"}" }],
          };
        }
        return { content: "Here are a few options, no links.", toolCalls: [] };
      },
    };
    const guide = new CareerGuide({
      client,
      system: "You are kngfshr. Example: celebrate a finished CV.",
      runTool: async (_userJid, name) => {
        tools.push(name);
        return JSON.stringify({
          listings: [
            {
              rank: 1,
              title: "Ward nurse",
              organisation: "Kuda",
              url: "https://apply.workable.com/j/nurse",
            },
          ],
          messages: [
            "• *1. Ward nurse* — Kuda, Lagos, Nigeria\n  https://apply.workable.com/j/nurse\n\nReply with a number to apply",
          ],
        });
      },
    });
    const first = await guide.reply("user@s.whatsapp.net", "nursing for Lagos", TURN);
    expect(first.messages?.[0]).toContain("https://apply.workable.com/j/nurse");
    expect(first.messages?.[0]).toContain("*1. Ward nurse*");
    expect(first.text).not.toContain("no links");
    expect(first.searched).toBe(true);
    expect(first.privateNotes).toEqual([]);
    expect(tools).toEqual(["search_jobs"]);
    expect(batches).toHaveLength(1);

    await guide.reply("user@s.whatsapp.net", "thanks", { ...TURN, intent: "chat", language: "pcm" });
    const third = batches[1] ?? [];
    expect(third.some((message) => message.role === "tool")).toBe(false);
    expect(third.some((message) => message.content === "nursing for Lagos")).toBe(true);
    expect(third[0]?.content).toContain("You are kngfshr. Example: celebrate a finished CV.");
    expect(third[0]?.content).toContain("Reply in Nigerian Pidgin");
  });

  it("remembers the spoken reply and leaves preview details out of sqlite", async () => {
    const store = Store.open(":memory:");
    const notes = ["ada@university.edu — reply confirm"];
    const guide = new CareerGuide({
      client: {
        async complete(): Promise<ChatCompletion> {
          return { content: "Preview is in this chat.", toolCalls: [] };
        },
      },
      system: "persona",
      now: () => 10,
      memory: {
        read: (userJid) => store.recentChat(userJid),
        append: (userJid, userText, assistantText, now) => store.appendChat(userJid, userText, assistantText, now),
      },
    });
    const reply = await guide.reply("user@s.whatsapp.net", "apply to 1", { ...TURN, intent: "apply", privateNotes: notes });
    expect(reply.text).toContain("Preview");
    expect(reply.privateNotes).toEqual(notes);
    const remembered = store.recentChat("user@s.whatsapp.net").map((turn) => turn.content).join(" ");
    expect(remembered).toContain("apply to 1");
    expect(remembered).toContain("Preview is in this chat.");
    expect(remembered).not.toContain("ada@university.edu");
    store.close();
  });
});
