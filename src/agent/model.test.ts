import { describe, expect, it } from "vitest";

import { ChatBrowserModel, parseAction } from "./model.js";

describe("parseAction", () => {
  it("accepts one valid action and rejects the rest", () => {
    expect(parseAction('{"kind":"fill","ref":"4","value":"ada@example.com"}')).toEqual({ kind: "fill", ref: "4", value: "ada@example.com" });
    expect(parseAction('```json\n{"kind":"click","ref":"2"}\n```')).toEqual({ kind: "click", ref: "2" });
    expect(parseAction('{"kind":"done","why":"ready"}')).toEqual({ kind: "done", why: "ready" });
    expect(parseAction("no json here").kind).toBe("give_up");
    expect(parseAction('{"kind":"fill","ref":"4"}').kind).toBe("give_up");
    expect(parseAction('{"kind":"teleport","ref":"1"}').kind).toBe("give_up");
    expect(parseAction('{"kind":"check","ref":"6"}')).toEqual({ kind: "check", ref: "6" });
    expect(parseAction('{"kind":"uncheck","ref":"7"}')).toEqual({ kind: "uncheck", ref: "7" });
  });
});

describe("ChatBrowserModel", () => {
  it("sends the goal, snapshot, and history and returns the parsed action", async () => {
    const seen: string[] = [];
    const model = new ChatBrowserModel(async ({ messages }) => {
      seen.push(messages.at(-1)?.content ?? "");
      return { content: '{"kind":"select","ref":"5","value":"Nigeria"}' };
    });
    const action = await model.decide({ goal: "Fill the Country field", history: ["click 2 -> ok"], snapshot: "URL: https://jobs.example\n[5] select Country" });
    expect(action).toEqual({ kind: "select", ref: "5", value: "Nigeria" });
    expect(seen[0]).toContain("Fill the Country field");
    expect(seen[0]).toContain("click 2 -> ok");
    expect(seen[0]).toContain("[5] select Country");
  });

  it("asks for thinking when the agent enables it", async () => {
    const thinking: Array<boolean | undefined> = [];
    const model = new ChatBrowserModel(
      async ({ messages, thinking: on }) => {
        thinking.push(on);
        return { content: messages.length > 2 ? "{}" : '{"kind":"done"}' };
      },
      { thinking: true },
    );
    await model.decide({ goal: "Fill", history: [], snapshot: "URL: x" });
    expect(thinking).toEqual([true]);
  });
});
