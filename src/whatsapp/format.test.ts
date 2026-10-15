import { describe, expect, it } from "vitest";

import { toWhatsAppMarkdown } from "./format.js";

describe("toWhatsAppMarkdown", () => {
  it("converts markdown headings, bold, strike, and lists", () => {
    const formatted = toWhatsAppMarkdown(["# Role", "**Data intern**", "~~closed~~", "* first", "1) Open the form"].join("\n"));
    expect(formatted).toContain("*Role*");
    expect(formatted).toContain("*Data intern*");
    expect(formatted).not.toContain("**");
    expect(formatted).toContain("~closed~");
    expect(formatted).toContain("- first");
    expect(formatted).toContain("1. Open the form");
    expect(toWhatsAppMarkdown(formatted)).toBe(formatted);
    const listing = "• *1. Frontend Intern* — Paystack, Lagos\n  Deadline: 2026-11-12\n  https://jobs.example/1";
    expect(toWhatsAppMarkdown(listing)).toBe("- *1. Frontend Intern* — Paystack, Lagos\n  Deadline: 2026-11-12\n  https://jobs.example/1");
  });

  it("keeps whatsapp code fences and turns inline code into mono", () => {
    expect(toWhatsAppMarkdown("Use `yes`")).toBe("Use ```yes```");
    expect(toWhatsAppMarkdown("```already```")).toBe("```already```");
  });
});
