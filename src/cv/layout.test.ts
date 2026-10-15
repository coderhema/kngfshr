import { describe, expect, it } from "vitest";

import { assemblePdfPages, type PdfTextItem } from "./layout.js";

function item(str: string, x: number, y: number, width: number): PdfTextItem {
  return { str, x, y, width, fontSize: 12 };
}

describe("assemblePdfPages", () => {
  it("puts a space between side-by-side words and reads the left column before the right", () => {
    const page = [
      item("Ada", 72, 700, 24),
      item("Lovelace", 102, 700, 70),
      item("Skills", 360, 700, 40),
      item("ada@university.edu", 72, 680, 140),
      item("Python", 360, 680, 48),
      item("City", 72, 640, 40),
      item("Hospital", 112, 640, 70),
      item("Ad", 72, 620, 16),
      item("a", 88, 620, 10),
    ];
    const text = assemblePdfPages([page, [item("nursing placement", 72, 700, 120)]]);
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain("City Hospital");
    expect(text).toContain("Ada");
    expect(text).not.toContain("Ad a");
    expect(text.indexOf("ada@university.edu")).toBeLessThan(text.indexOf("Skills"));
    expect(text.indexOf("Skills")).toBeLessThan(text.indexOf("Python"));
    expect(text).toContain("nursing placement");
  });
});
