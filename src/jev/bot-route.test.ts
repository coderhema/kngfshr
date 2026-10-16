import { describe, expect, it } from "vitest";

import { message, setup, BOT } from "../testing/bot-harness.js";
import { emptySpec, type SearchSpec } from "../pipeline/spec.js";
import type { JevClient } from "./turn.js";
import type { JevOutcome } from "./decide.js";

function outcome(action: JevOutcome["action"]): JevOutcome {
  return { action, missing: [], confidence: 0.9, clarified: action === "ask_clarification" };
}

function client(extract: (text: string) => SearchSpec): { jev: JevClient; seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    jev: {
      async decide(text) {
        seen.push(text);
        if (/show me more/i.test(text)) return outcome("show_more");
        if (/weather/i.test(text)) return outcome("chitchat");
        return outcome("new_search");
      },
      async extract(text) {
        return extract(text);
      },
    },
  };
}

describe("Jev on the bot", () => {
  it("searches with an X query, then show more does not search", async () => {
    const routed = client(() => ({ ...emptySpec(), titles: ["Ward nurse"], locations: ["Lagos"] }));
    const { bot, tinyfish } = setup({}, { jev: routed.jev });
    const first = await bot.handle(message({ id: "j1", text: "Ward nurse in Lagos" }), BOT);
    expect(first[0]?.text).toContain("Ward nurse");
    expect(first[0]?.text).toContain("Why this matched");
    const x = tinyfish.searches.filter((search) => search.includeDomains?.includes("x.com"));
    expect(x.length).toBeGreaterThan(0);
    expect(x[0]?.query).toMatch(/hiring apply/);
    expect(tinyfish.searches.length).toBeGreaterThan(x.length);
    const before = tinyfish.searches.length;
    const more = await bot.handle(message({ id: "j2", text: "show me more" }), BOT);
    expect(tinyfish.searches.length).toBe(before);
    expect(more[0]?.text).toMatch(/everything I saved/i);
    expect(routed.seen).toEqual(["Ward nurse in Lagos", "show me more"]);
  });

  it("keeps bang commands off Jev and asks once for a location conflict", async () => {
    const routed = client((text) => {
      if (/emea/i.test(text)) {
        return { ...emptySpec(), titles: ["Software Engineer"], locations: ["EMEA", "Silicon Valley"], stage: "internship" };
      }
      return { ...emptySpec(), titles: ["Ward nurse"], locations: ["Lagos"] };
    });
    const { bot, tinyfish } = setup({}, { jev: routed.jev });
    await bot.handle(message({ id: "c1", text: "!jobs nurse in Lagos" }), BOT);
    expect(routed.seen).toEqual([]);
    const afterCommand = tinyfish.searches.length;
    expect(afterCommand).toBeGreaterThan(0);
    const conflict = await bot.handle(message({ id: "c2", text: "internships in EMEA or Silicon Valley" }), BOT);
    expect(tinyfish.searches).toHaveLength(afterCommand);
    expect(conflict[0]?.prompt?.allowPoll).toBe(true);
    const ids = conflict[0]?.prompt?.sections.flatMap((section) => section.choices.map((choice) => choice.id));
    expect(ids).toEqual(["pick 0", "pick 1", "pick both"]);
    const picked = await bot.handle(message({ id: "c3", text: "pick 0" }), BOT);
    expect(routed.seen).toEqual(["internships in EMEA or Silicon Valley"]);
    expect(tinyfish.searches.length).toBeGreaterThan(0);
    expect(picked[0]?.text.length).toBeGreaterThan(0);
  });

  it("does not search for chitchat", async () => {
    const routed = client(() => emptySpec());
    const { bot, tinyfish } = setup({}, { jev: routed.jev });
    await bot.handle(message({ id: "h1", text: "how's the weather" }), BOT);
    expect(tinyfish.searches).toHaveLength(0);
    expect(routed.seen).toEqual(["how's the weather"]);
  });
});
