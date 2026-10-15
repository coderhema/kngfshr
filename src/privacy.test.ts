import { describe, expect, it } from "vitest";

import { textIfSafe } from "./privacy.js";

describe("textIfSafe", () => {
  it("rejects group text that contains an email, phone, or CV link", () => {
    const secrets = ["ada@university.edu", "+2348012345678", "https://example.com/ada.pdf"];
    expect(textIfSafe("Jobs for nurse", secrets)).toBe("Jobs for nurse");
    expect(textIfSafe("Email ada@university.edu is saved", secrets)).toBeNull();
    expect(textIfSafe("Call +2348012345678", secrets)).toBeNull();
  });
});
