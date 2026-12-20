import { describe, expect, it } from "vitest";
import { questionPrompt } from "./prompts.js";
import { choiceIdForVote, pollPayload } from "./whatsapp/interactive.js";
import { pickListed, confirmed } from "./browser/fill.js";
import { stepFailureText } from "./jobs/apply.js";
import { hideCvLink, optionVote } from "./bot.js";
import { createHash } from "node:crypto";

const hash = (name: string) => new Uint8Array(createHash("sha256").update(Buffer.from(name)).digest());

describe("form option polls", () => {
  it("never invents an option: Search maps to Other, not Referral", () => {
    const options = ["LinkedIn", "Referral", "Company website", "Other"];
    expect(pickListed("How did you hear about us?", "Search", options)).toBe("Other");
    expect(pickListed("Will you require sponsorship?", "Yes", ["Yes", "No"])).toBe("Yes");
    expect(pickListed("Pick", "Search", ["LinkedIn", "Referral"])).toBe("");
  });

  it("keeps exact options up to 12 and trims to 11 best + Other", () => {
    const few = questionPrompt("Sponsorship?", ["Yes", "No"]);
    expect(few.sections[0]?.choices.map((c) => c.id)).toEqual(["Yes", "No"]);
    const many = Array.from({ length: 20 }, (_, i) => `Source ${i}`).concat(["Google search", "Other"]);
    const prompt = questionPrompt("How did you hear?", many, { hint: "search" });
    const ids = prompt.sections[0]?.choices.map((c) => c.id) ?? [];
    expect(ids).toHaveLength(12);
    expect(ids.at(-1)).toBe("Other");
    expect(ids).toContain("Google search");
  });

  it("multi-select polls let every box be ticked and map votes back exactly", () => {
    const prompt = questionPrompt("Which apply?", ["Python", "Go", "Rust"], { multi: true });
    const payload = pollPayload({ jid: "x", text: "Which apply?", prompt });
    expect(payload?.selectableCount).toBe(0);
    const single = pollPayload({ jid: "x", text: "Sponsor?", prompt: questionPrompt("Sponsor?", ["Yes", "No"]) });
    expect(single?.selectableCount).toBe(1);
    const options = payload?.options ?? [];
    expect(choiceIdForVote([hash(options[0]!.name), hash(options[2]!.name)], options, true)).toBe("Python, Rust");
    expect(choiceIdForVote([hash(options[1]!.name)], options)).toBe("Go");
  });

  it("a vote answers the matching open choice question with the exact option", () => {
    const fields = [
      { key: "other" as const, label: "Sponsorship", options: ["Yes", "No"] },
      { key: "other" as const, label: "Heard from", options: ["LinkedIn", "Other"] },
    ];
    expect(optionVote("linkedin", fields)?.extras).toEqual({ "Heard from": "LinkedIn" });
    expect(optionVote("maybe", fields)).toBeNull();
  });

  it("does not repeat the failure text and hides the CV link", () => {
    const inner = stepFailureText("submit", "The page did not confirm.");
    const outer = stepFailureText("submit", inner);
    expect(outer.match(/Submitting failed/g)).toHaveLength(1);
    expect(outer.match(/Reply retry/g)).toHaveLength(1);
    expect(hideCvLink("CV: https://x.test/cv/abc", "https://x.test/cv/abc")).not.toContain("https://");
  });

  it("detects Greenhouse confirmation", () => {
    expect(confirmed("Thank you for applying.")).toBe(true);
    expect(confirmed("", "https://job-boards.greenhouse.io/idme/jobs/8011089003/confirmation")).toBe(true);
    expect(confirmed("Select...")).toBe(false);
  });
});
