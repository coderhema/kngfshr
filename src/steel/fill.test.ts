import { describe, expect, it } from "vitest";

import { fillConfirmedApplication, profileFromTask, type PageField, type SteelPage } from "./fill.js";

const PROFILE = profileFromTask(
  [
    "Use only these details:",
    "- Full name: Ada Lovelace",
    "- Email: ada@university.edu",
    "- Phone: +2348012345678",
    "- School: University of Lagos",
    "- Course: Nursing",
    "- Level: BSc",
    "- Graduation year: 2026",
    "- Location: Lagos",
    "- Skills: Excel",
  ].join("\n"),
);

describe("Steel form fill", () => {
  it("fills the profile, uploads the CV, and screenshots a real confirmation", async () => {
    const page = scripted({
      fields: [
        { id: "email", kind: "email", label: "Email", required: true },
        { id: "name", kind: "text", label: "Full name", required: true },
        { id: "cv", kind: "file", label: "Resume", required: true },
      ],
      after: "Thank you for applying. Your application has been received.",
    });
    const result = await fillConfirmedApplication(page, {
      startUrl: "https://jobs.example/nurse",
      profile: PROFILE,
      cvPath: "/files/Ada.pdf",
      captchaWaitMs: 0,
    });
    expect(page.filled).toEqual([
      ["email", "ada@university.edu"],
      ["name", "Ada Lovelace"],
    ]);
    expect(page.uploaded).toEqual([["cv", "/files/Ada.pdf"]]);
    expect(page.clicked).toEqual(["Submit"]);
    expect(result.submitted).toBe(true);
    expect(result.confirmation.toLowerCase()).toContain("received");
    expect(result.image?.[0]).toBe(0xff);
  });

  it("does not submit a login, a leftover captcha, or a required field we do not have", async () => {
    const login = scripted({
      fields: [{ id: "password", kind: "password", label: "Password", required: true }],
      after: "",
    });
    const blocked = await fillConfirmedApplication(login, {
      startUrl: "https://jobs.example/login",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
    });
    expect(blocked.submitted).toBe(false);
    expect(blocked.notes).toContain("login");
    expect(login.clicked).toEqual([]);

    const captcha = scripted({ fields: [], text: "Please verify you are human. captcha", after: "captcha" });
    const held = await fillConfirmedApplication(captcha, {
      startUrl: "https://jobs.example/nurse",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
    });
    expect(held.notes).toContain("captcha");
    expect(held.image).toBeNull();

    const extra = scripted({
      fields: [{ id: "visa", kind: "text", label: "Visa sponsorship", required: true }],
      after: "Thank you for applying. Your application has been received.",
    });
    const missing = await fillConfirmedApplication(extra, {
      startUrl: "https://jobs.example/nurse",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
    });
    expect(missing.submitted).toBe(false);
    expect(extra.clicked).toEqual([]);
  });

  it("continues after Steel clears a captcha", async () => {
    const page = scripted({
      fields: [{ id: "email", kind: "email", label: "Email", required: true }],
      text: "captcha",
      afterWait: "Application form",
      after: "Thank you for applying. Your application has been received.",
    });
    const result = await fillConfirmedApplication(page, {
      startUrl: "https://jobs.example/nurse",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 10,
    });
    expect(page.waits).toContain(10);
    expect(result.submitted).toBe(true);
  });
});

function scripted(input: {
  fields: PageField[];
  text?: string;
  afterWait?: string;
  after: string;
}): SteelPage & { filled: Array<[string, string]>; uploaded: Array<[string, string]>; clicked: string[]; waits: number[] } {
  let body = input.text ?? "Apply for the role";
  const waits: number[] = [];
  const filled: Array<[string, string]> = [];
  const uploaded: Array<[string, string]> = [];
  const clicked: string[] = [];
  let cleared = false;
  const page: SteelPage & { filled: Array<[string, string]>; uploaded: Array<[string, string]>; clicked: string[]; waits: number[] } = {
    filled,
    uploaded,
    clicked,
    waits,
    async goto() {},
    url: () => "https://jobs.example/nurse",
    async text() {
      return body;
    },
    async fields() {
      return input.fields;
    },
    async fill(id, value) {
      filled.push([id, value]);
    },
    async select() {},
    async upload(id, filePath) {
      uploaded.push([id, filePath]);
    },
    async check() {},
    async click(pattern) {
      const name = pattern.source.includes("submit") ? "Submit" : "Apply";
      if (!pattern.test(name)) return false;
      clicked.push(name);
      body = input.after;
      return true;
    },
    async screenshot() {
      return Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0xd9]);
    },
    async wait(ms) {
      waits.push(ms);
      if (input.afterWait && !cleared) {
        cleared = true;
        body = input.afterWait;
      }
    },
  };
  return page;
}
