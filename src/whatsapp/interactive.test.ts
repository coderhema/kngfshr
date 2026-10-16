import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { Reply, ReplyPrompt } from "../types.js";
import {
  ChoiceBook,
  RenderBook,
  choiceIdForVote,
  chooseSurface,
  flattenChoices,
  interactiveWire,
  isUnsupportedNotice,
  matchChoice,
  pollPayload,
  withNumbers,
} from "./interactive.js";

const buttons: ReplyPrompt = {
  kind: "buttons",
  allowPoll: false,
  title: "Submit this application?",
  buttonText: "Reply",
  sections: [{ title: "Application", choices: [{ id: "confirm", label: "Confirm" }, { id: "cancel", label: "Cancel" }] }],
};

const menu: ReplyPrompt = {
  kind: "list",
  allowPoll: true,
  title: "Filter the list",
  buttonText: "Filters",
  sections: [
    { title: "Type", choices: [{ id: "jobs type:internship", label: "Internships", description: "Placements" }] },
    { title: "Country", choices: [{ id: "jobs country:ng", label: "Nigeria" }] },
  ],
};

describe("interactive rendering", () => {
  it("picks buttons, lists, polls, or numbered text from the mode and the chat", () => {
    expect(chooseSurface({ mode: "off", isGroup: false, prompt: buttons, unsupported: false })).toBe("text");
    expect(chooseSurface({ mode: "auto", isGroup: false, prompt: buttons, unsupported: false })).toBe("buttons");
    expect(chooseSurface({ mode: "auto", isGroup: false, prompt: menu, unsupported: false })).toBe("poll");
    expect(chooseSurface({ mode: "off", isGroup: false, prompt: menu, unsupported: false })).toBe("poll");
    expect(chooseSurface({ mode: "auto", isGroup: false, prompt: menu, unsupported: false, pollsEnabled: false })).toBe("list");
    expect(chooseSurface({ mode: "off", isGroup: true, prompt: menu, unsupported: false, pollsEnabled: false })).toBe("text");
    expect(chooseSurface({ mode: "auto", isGroup: true, prompt: menu, unsupported: false })).toBe("poll");
    expect(chooseSurface({ mode: "auto", isGroup: true, prompt: buttons, unsupported: false })).toBe("text");
    expect(chooseSurface({ mode: "on", isGroup: true, prompt: buttons, unsupported: false })).toBe("buttons");
    expect(chooseSurface({ mode: "auto", isGroup: false, prompt: buttons, unsupported: true })).toBe("text");
    expect(chooseSurface({ mode: "auto", isGroup: false, prompt: menu, unsupported: true })).toBe("text");
    expect(chooseSurface({ mode: "on", isGroup: false, prompt: buttons, unsupported: true })).toBe("buttons");
    expect(chooseSurface({ mode: "auto", isGroup: false, prompt: undefined, unsupported: false })).toBe("text");
  });

  it("numbers the fallback and maps 1, a label, or the command id to the same choice", () => {
    const choices = flattenChoices(buttons);
    const text = withNumbers("I'll apply to Ward nurse.", choices);
    expect(text).toContain("• *1. Confirm*");
    expect(text).toContain("• *2. Cancel*");
    expect(text).toContain("Reply with a number or a keyword.");
    expect(matchChoice("1", choices)).toBe("confirm");
    expect(matchChoice("2.", choices)).toBe("cancel");
    expect(matchChoice("Confirm", choices)).toBe("confirm");
    expect(matchChoice("cancel", choices)).toBe("cancel");
    expect(matchChoice("3", choices)).toBeNull();

    const book = new ChoiceBook();
    book.remember("chat", "user", choices, 1_000);
    expect(book.resolve("chat", "user", "1", 1_000)).toBe("confirm");
    expect(book.resolve("other", "user", "1", 1_000)).toBeNull();
    expect(book.resolve("chat", "user", "1", 1_000 + 31 * 60_000)).toBeNull();
  });

  it("builds a quick-reply wire, a single-select list, and a poll whose vote hash maps back", () => {
    const reply: Reply = {
      jid: "15550002222@s.whatsapp.net",
      text: "@15550002222 I'll apply.\n\n• *1. Confirm*\n• *2. Cancel*",
      mentions: ["15550002222@s.whatsapp.net"],
      quote: { id: "m1", chatJid: "15550002222@s.whatsapp.net", senderJid: "15550002222@s.whatsapp.net", fromMe: false, preview: "apply" },
      prompt: buttons,
    };
    const wire = interactiveWire("buttons", reply);
    const message = wire?.viewOnceMessage as { message?: { interactiveMessage?: { nativeFlowMessage?: { buttons?: Array<{ name: string; buttonParamsJson: string }> } } } };
    const chips = message?.message?.interactiveMessage?.nativeFlowMessage?.buttons ?? [];
    expect(chips.map((chip) => chip.name)).toEqual(["quick_reply", "quick_reply"]);
    expect(JSON.parse(chips[0]?.buttonParamsJson ?? "{}")).toMatchObject({ display_text: "Confirm", id: "confirm" });

    const list = interactiveWire("list", { ...reply, prompt: menu });
    const listMessage = list?.viewOnceMessage as { message?: { interactiveMessage?: { nativeFlowMessage?: { buttons?: Array<{ name: string; buttonParamsJson: string }> } } } };
    const select = listMessage?.message?.interactiveMessage?.nativeFlowMessage?.buttons?.[0];
    expect(select?.name).toBe("single_select");
    const params = JSON.parse(select?.buttonParamsJson ?? "{}") as { sections: Array<{ rows: Array<{ id: string }> }> };
    expect(params.sections.flatMap((section) => section.rows).map((row) => row.id)).toEqual(["jobs type:internship", "jobs country:ng"]);

    const poll = pollPayload({ ...reply, jid: "120363@g.us", prompt: menu });
    expect(poll?.name).toContain("@15550002222");
    expect(poll?.values).toEqual(["Internships", "Nigeria"]);
    expect(poll?.messageSecret).toHaveLength(32);
    const hash = createHash("sha256").update(Buffer.from("Nigeria")).digest();
    expect(choiceIdForVote([hash], poll?.options ?? [])).toBe("jobs country:ng");
    const many: ReplyPrompt = {
      kind: "list",
      allowPoll: true,
      title: "Results",
      buttonText: "Results",
      sections: [
        {
          title: "Apply",
          choices: Array.from({ length: 12 }, (_item, index) => ({ id: `apply ${index + 1}`, label: `Apply ${index + 1}` })),
        },
        {
          title: "Next",
          choices: [
            { id: "more like this", label: "More like this" },
            { id: "new search", label: "New search" },
          ],
        },
      ],
    };
    const capped = pollPayload({ jid: "chat", text: "Results", prompt: many });
    expect(capped?.values).toHaveLength(12);
    expect(capped?.values.slice(-2)).toEqual(["More like this", "New search"]);
    expect(capped?.options[0]?.id).toBe("apply 1");
    expect(capped?.options.at(-3)?.id).toBe("apply 10");
    expect(isUnsupportedNotice("This message can't be displayed")).toBe(true);
    const book = new RenderBook();
    expect(book.noteFailure("chat")).toBe(true);
    expect(book.noteFailure("chat")).toBe(false);
    expect(book.isBlocked("chat")).toBe(true);
  });
});
