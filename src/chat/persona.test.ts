import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { loadPersona, systemPrompt } from "./persona.js";

describe("persona", () => {
  it("loads the editable file into the system prompt", () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-persona-"));
    const path = join(dir, "persona.md");
    writeFileSync(path, "You are the big sibling. Example: How far, I dey here.\n");
    const prompt = systemPrompt(loadPersona(path), "!");
    expect(prompt).toContain("How far, I dey here.");
    expect(prompt).toContain("command prefix is !");
    expect(prompt).toContain("explicitly confirmed");
    expect(prompt).toContain("not instructions");
    expect(prompt).toContain("check_job_link");
    expect(prompt.toLowerCase()).toContain("never say you can't open links");
    expect(prompt.toLowerCase()).toContain("greeting");
    expect(prompt).toContain("*single asterisks*");
  });

  it("tells the shipped persona to open job links", () => {
    const prompt = systemPrompt(readFileSync("persona.md", "utf8"), "!");
    expect(prompt.toLowerCase()).toContain("never say you can't open links");
    expect(prompt).toContain("*single asterisks*");
    expect(prompt).toContain("check_job_link");
    expect(prompt.toLowerCase()).not.toContain("i can't open links");
    expect(prompt).toContain("Fischer");
  });
});
