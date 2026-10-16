import { transformSync } from "esbuild";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { assemblePageFields, controlFromRaw, tidyPageText, type RawPageControl } from "../jobs/browser-page.js";
import { cvFileField, isPhotoInput, type PageField } from "./fill.js";
import { screeningAnswer } from "./screening.js";

function raw(overrides: Partial<RawPageControl>): RawPageControl {
  return {
    id: "f1",
    tag: "input",
    type: "text",
    name: "",
    accept: "",
    labelParts: [],
    placeholder: "",
    groupParts: [],
    options: [],
    nativeRequired: false,
    ariaRequired: false,
    ...overrides,
  };
}

function file(id: string, label: string, accept = "", name = ""): PageField {
  return { id, kind: "file", label, required: false, ...(accept ? { accept } : {}), ...(name ? { name } : {}) };
}

describe("readFields cleanup runs in Node", () => {
  it("keeps named helpers out of the evaluateAll callback, so tsx keepNames cannot inject __name into the page", () => {
    const source = readFileSync(new URL("../jobs/browser-page.ts", import.meta.url), "utf8");
    const compiled = transformSync(source, { loader: "ts", keepNames: true, format: "esm" }).code;
    const start = compiled.indexOf("async function readFields(");
    const end = compiled.indexOf("return assemblePageFields(raw.map", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(compiled.slice(start, end)).not.toContain("__name(");
  });

  it("strips SVG fallback text and picks the label in order", () => {
    expect(tidyPageText("  *Address  SVGs not supported by this browser. ")).toBe("*Address");
    const control = controlFromRaw(raw({ labelParts: ["", "Resume/CV SVGs not supported by this browser.", ""], nativeRequired: true, type: "file", accept: ".pdf,.docx" }));
    expect(control).toMatchObject({ label: "Resume/CV", required: true, accept: ".pdf,.docx" });
    expect(controlFromRaw(raw({ name: "candidate[first_name]" })).label).toBe("first name");
    const [field] = assemblePageFields([controlFromRaw(raw({ type: "file", labelParts: ["Photo"], accept: "image/*" }))]);
    expect(field).toMatchObject({ kind: "file", accept: "image/*" });
  });
});

describe("CV upload target", () => {
  it("never picks a photo or avatar input", () => {
    expect(isPhotoInput(file("p", "Photo"))).toBe(true);
    expect(isPhotoInput(file("p", "Profile picture"))).toBe(true);
    expect(isPhotoInput(file("p", "Upload", "image/*"))).toBe(true);
    expect(isPhotoInput(file("p", "Upload", ".png,.jpg"))).toBe(true);
    expect(isPhotoInput(file("c", "Resume"))).toBe(false);
    expect(cvFileField([file("p", "Photo Choose file", "image/*")])).toBeUndefined();
    expect(cvFileField([file("a", "Avatar"), file("r", "Upload", ".pdf,.doc,.docx")])?.id).toBe("r");
  });

  it("prefers a resume or CV label, then a document accept", () => {
    expect(cvFileField([file("p", "Photo"), file("cl", "Cover letter"), file("r", "Resume/CV")])?.id).toBe("r");
    expect(cvFileField([file("x", "Attach", "", "resume")])?.id).toBe("x");
    expect(cvFileField([file("cl", "Cover letter"), file("d", "Attach", "application/pdf")])?.id).toBe("d");
    expect(cvFileField([file("only", "Attach")])?.id).toBe("only");
  });
});

describe("eval stand-in answers follow the field type", () => {
  const now = new Date("2026-10-16T08:00:00Z");
  it("uses a number, a date, a URL, or short text, never a bare Yes in free text", () => {
    expect(screeningAnswer("How many years of industry experience do you have?", [], "number", now)).toBe("1");
    expect(screeningAnswer("Pick date...", [], "date", now)).toBe("2026-11-15");
    expect(screeningAnswer("Website", [], "url", now)).toBe("");
    expect(screeningAnswer("*Address", [], "text", now)).toBe("1 Test Street, London");
    expect(screeningAnswer("*What is your Net salary expectation per month?", [], "text", now)).toBe("500000");
    expect(screeningAnswer("*What is your current notice period/availability?", [], "text", now)).toBe("2 weeks");
    expect(screeningAnswer("*If Yes, please provide their name, and how they are related to you. If no, please indicate N/A", [], "text", now)).toBe("N/A");
    expect(screeningAnswer("Have you notified your current manager?", [], "text", now)).not.toBe("Yes");
  });

  it("still picks a listed option for radios and selects", () => {
    expect(screeningAnswer("Will you require visa sponsorship?", ["YES", "NO"], "radio", now)).toBe("NO");
    expect(screeningAnswer("Will you require visa sponsorship?")).toBe("No");
  });
});
