import { describe, expect, it } from "vitest";

import { emailApplicationAddress, afterSubmitState, confirmed, EMAIL_CODE_LABEL, fillConfirmedApplication, isCodeBox, pageWall, profileFromTask, submitFilledPage, type PageField, type BrowserPage } from "./fill.js";
import { screeningAnswer } from "./screening.js";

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

describe("browser form fill", () => {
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

  it("leaves honeypot and captcha-token fields alone instead of asking the student", async () => {
    const page = scripted({
      fields: [
        { id: "email", kind: "email", label: "Email", required: true },
        { id: "name", kind: "text", label: "Full name", required: true },
        { id: "trap", kind: "text", label: "Please leave this field blank", required: true },
        { id: "token", kind: "text", label: "g recaptcha response", required: true },
      ],
      after: "Thank you for applying. Your application has been received.",
    });
    const result = await fillConfirmedApplication(page, {
      startUrl: "https://acme.bamboohr.com/careers/12",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
    });
    expect(page.filled.map(([id]) => id)).toEqual(["email", "name"]);
    expect(result.asks).toEqual([]);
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
    expect(held.image?.[0]).toBe(0xff);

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
    expect(missing.step).toBe("screening");
    expect(missing.asks).toEqual([{ label: "Visa sponsorship", options: [], kind: "text" }]);
    expect(extra.clicked).toEqual([]);
  });

  it("reports an invisible reCAPTCHA that silently drops the submit, instead of 'no confirmation'", async () => {
    let submitted = false;
    const page: BrowserPage = {
      async goto() {},
      url: () => "https://job-boards.greenhouse.io/gitlab/jobs/1",
      async text() {
        return "Associate Backend Engineer Remote, United Kingdom Apply";
      },
      async fields() {
        return submitted
          ? []
          : [
              { id: "first_name", kind: "text", label: "First Name*", required: true },
              { id: "email", kind: "email", label: "Email*", required: true },
            ];
      },
      async fill(id, value) {
        return true;
      },
      async hasInvisibleCaptcha() {
        return true;
      },
      async select() {},
      async upload() {},
      async check() {},
      async click(pattern) {
        if (/submit/i.test(pattern.source)) { submitted = true; return true; }
        return false;
      },
      async screenshot() {
        return Uint8Array.from([0xff, 0xd8, 0xff]);
      },
      async wait() {},
    };
    const result = await fillConfirmedApplication(page as never, {
      startUrl: "https://job-boards.greenhouse.io/gitlab/jobs/1",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
      submit: true,
    });
    expect(result.submitted).toBe(false);
    expect(result.notes).toContain("reCAPTCHA");
  });

  it("expands role lists and opens the matching role's own apply form", async () => {
    let fields: PageField[] = [];
    let accordions = 0;
    const roles: string[] = [];
    const page: BrowserPage = {
      async goto() {},
      url: () => "https://jobs.example/internships",
      async text() {
        return "Available Internship Roles";
      },
      async fields() {
        return fields;
      },
      async fill() {},
      async select() {},
      async upload() {},
      async check() {},
      async click() {
        return false;
      },
      async openAccordions() {
        accordions += 1;
        return 1;
      },
      async openRole(title) {
        roles.push(title);
        fields = [
          { id: "email", kind: "email", label: "Email", required: true },
          { id: "name", kind: "text", label: "Full name", required: true },
        ];
        return true;
      },
      async screenshot() {
        return Uint8Array.from([0xff, 0xd8, 0xff]);
      },
      async wait() {},
    };
    const result = await fillConfirmedApplication(page, {
      startUrl: "https://jobs.example/internships",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
      roleTitle: "Software Engineering Intern",
    });
    expect(accordions).toBeGreaterThan(0);
    expect(roles).toEqual(["Software Engineering Intern"]);
    expect(result.readyToSubmit).toBe(true);
  });

  it("continues after the browser clears a captcha", async () => {
    const page = scripted({
      fields: [],
      fieldsAfterWait: [{ id: "email", kind: "email", label: "Email", required: true }],
      revealAfterMs: 10,
      text: "Please verify you are human",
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

  it("stops before submit when asked, and a later submit does not rewrite the fields", async () => {
    const page = scripted({
      fields: [
        { id: "email", kind: "email", label: "Email", required: true },
        { id: "pw", kind: "password", label: "Password", required: false },
      ],
      after: "Thank you for applying. Your application has been received.",
    });
    const held = await fillConfirmedApplication(page, {
      startUrl: "https://jobs.example/nurse",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
    });
    expect(held.readyToSubmit).toBe(false);
    expect(page.filled).toEqual([]);
    expect(page.clicked).toEqual([]);

    const open = scripted({
      fields: [{ id: "email", kind: "email", label: "Email", required: true }],
      after: "Thank you for applying. Your application has been received.",
    });
    const ready = await fillConfirmedApplication(open, {
      startUrl: "https://jobs.example/nurse",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
    });
    expect(ready.readyToSubmit).toBe(true);
    expect(open.filled).toEqual([["email", "ada@university.edu"]]);
    expect(open.clicked).toEqual([]);
    open.filled.length = 0;
    const submitted = await submitFilledPage(open);
    expect(submitted.submitted).toBe(true);
    expect(open.filled).toEqual([]);
    expect(open.clicked).toEqual(["Submit"]);
  });

  it("treats a password field or a login URL as a wall and does not read a value", () => {
    expect(pageWall("Sign in", "https://wd5.myworkday.com/wday/authgwy/login", [])).toBe("login");
    expect(
      pageWall("Create an account", "https://jobs.example/apply", [{ id: "pw", kind: "password", label: "Password", required: true }]),
    ).toBe("account");
    expect(pageWall("Please solve the captcha", "https://jobs.example/login", [])).toBe("captcha");
    expect(
      pageWall("This site is protected by reCAPTCHA.", "https://jobs.ashbyhq.com/roadrunner/1", [
        { id: "email", kind: "email", label: "Email", required: true },
      ]),
    ).toBeNull();
    expect(pageWall("Application form", "https://jobs.example/apply", [{ id: "email", kind: "email", label: "Email", required: true }])).toBeNull();
  });

  it("treats a Workday sign-in page with no form as a login wall and does not submit", async () => {
    const page = scripted({
      fields: [],
      text: "Sign in to apply",
      after: "Thank you for applying. Your application has been received.",
    });
    page.url = () => "https://company.wd5.myworkdayjobs.com/en-US/External/login";
    const blocked = await fillConfirmedApplication(page, {
      startUrl: "https://company.wd5.myworkdayjobs.com/en-US/External/job/Engineer",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
    });
    expect(blocked.wall).toBe("login");
    expect(blocked.step).toBe("sign_in");
    expect(blocked.submitted).toBe(false);
    expect(page.clicked).not.toContain("Submit");
  });

  it("opens Apply Manually and treats the sign-in modal as a browser handoff", async () => {
    const page = workdayPage();
    const blocked = await fillConfirmedApplication(page, {
      startUrl: "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/Engineer/JR2022645",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
    });
    expect(page.clicked).toEqual(["Apply", "Apply Manually"]);
    expect(blocked.wall).toBe("login");
    expect(blocked.step).toBe("sign_in");
    expect(blocked.submitted).toBe(false);

    const ready = await fillConfirmedApplication(greenhousePage(), {
      startUrl: "https://job-boards.greenhouse.io/gitlab/jobs/8843512002",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
    });
    expect(ready.readyToSubmit).toBe(true);
    expect(ready.submitted).toBe(false);
    expect(ready.step).toBe("confirm");
    expect(screeningAnswer("Will you require visa sponsorship?")).toBe("No");
    expect(screeningAnswer("Are you legally authorized to work in the United Kingdom?")).toBe("Yes");
  });

  it("answers GitLab Greenhouse screening questions until the form is ready", async () => {
    const page = gitlabScreen();
    let profile = PROFILE;
    let result = await fillConfirmedApplication(page, {
      startUrl: "https://job-boards.greenhouse.io/gitlab/jobs/8688078002",
      profile,
      cvPath: "/files/Ada.pdf",
      captchaWaitMs: 0,
      submit: false,
    });
    for (let step = 0; step < 8 && result.step === "screening"; step += 1) {
      const ask = result.asks[0];
      if (!ask) break;
      const value = screeningAnswer(ask.label, ask.options);
      profile = { ...profile, extras: { ...profile.extras, [ask.label]: value } };
      result = await fillConfirmedApplication(page, {
        startUrl: "https://job-boards.greenhouse.io/gitlab/jobs/8688078002",
        profile,
        cvPath: "/files/Ada.pdf",
        captchaWaitMs: 0,
        submit: false,
        stay: true,
      });
    }
    expect(page.selected.get("manager")).toBe("No");
    expect(screeningAnswer("Have you been notified by a hiring manager to apply for this role?", ["Yes", "No"])).toBe("No");
    expect(screeningAnswer("Name of your current manager")).toBe("Not applicable");
    expect(page.selected.get("skill")).toBe("0 (no experience)");
    expect(page.selected.get("visa")).toBe("No");
    expect(page.selected.get("country")).toBe("United Kingdom");
    expect(result.readyToSubmit).toBe(true);
    expect(result.step).toBe("confirm");
    expect(result.submitted).toBe(false);
    expect(page.clicked).not.toContain("Submit");
  });

  it("answers a country dropdown from the student's typed country", async () => {
    const combos = ["United States +1", "Nigeria +234", "Niger +227", "United Kingdom +44"];
    const filled: Array<[string, string]> = [];
    const page: BrowserPage & { filled: Array<[string, string]> } = {
      filled,
      async goto() {},
      url: () => "https://jobs.example/nurse",
      async text() {
        return "Application";
      },
      async fields() {
        return [{ id: "country", kind: "text", label: "Country*", required: true }];
      },
      async fill(id, value) {
        filled.push([id, value]);
        return true;
      },
      async comboOptions(id) {
        return id === "country" ? combos : null;
      },
      async select() {},
      async upload() {},
      async check() {},
      async click() {
        return false;
      },
      async screenshot() {
        return Uint8Array.from([0xff, 0xd8, 0xff]);
      },
      async wait() {},
    };
    const result = await fillConfirmedApplication(page, {
      startUrl: "https://jobs.example/nurse",
      profile: { ...PROFILE, extras: { "What is your current country of residence?": "Nigeria" } },
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
    });
    expect(filled).toEqual([["country", "Nigeria +234"]]);
    expect(result.asks.map((ask) => ask.label)).not.toContain("Country*");
  });

  it("hands a typed country to the search dropdown when the list is longer than it loaded", async () => {
    // A virtual country list: the loader caps the reported options, so the student's country is
    // not in the slice. fill() must still receive the raw value to type-search the real list.
    const longList = Array.from({ length: 60 }, (_, i) => `Country ${i + 1}`);
    const filled: Array<[string, string]> = [];
    const page: BrowserPage & { filled: Array<[string, string]> } = {
      filled,
      async goto() {},
      url: () => "https://jobs.example/nurse",
      async text() {
        return "Application";
      },
      async fields() {
        return [{ id: "country", kind: "text", label: "Country*", required: true }];
      },
      async fill(id, value) {
        filled.push([id, value]);
        return true;
      },
      async comboOptions(id) {
        return id === "country" ? longList : null;
      },
      async select() {},
      async upload() {},
      async check() {},
      async click() {
        return false;
      },
      async screenshot() {
        return Uint8Array.from([0xff, 0xd8, 0xff]);
      },
      async wait() {},
    };
    await fillConfirmedApplication(page, {
      startUrl: "https://jobs.example/nurse",
      profile: { ...PROFILE, extras: { "What is your current country of residence?": "Nigeria" } },
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
    });
    expect(filled).toEqual([["country", "Nigeria"]]);
  });

  it("asks for a number instead of typing Yes, and keeps filling after one field throws", async () => {
    const page = scripted({
      fields: [
        { id: "years", kind: "number", label: "Years of experience", required: true },
        { id: "grad", kind: "date", label: "Graduation date", required: true },
        { id: "name", kind: "text", label: "Full name", required: true },
        { id: "email", kind: "email", label: "Email", required: true },
      ],
      after: "Thank you for applying. Your application has been received.",
    });
    const original = page.fill.bind(page);
    page.fill = async (id, value) => {
      if (id === "name") throw new Error("input detached");
      return original(id, value);
    };
    const result = await fillConfirmedApplication(page, {
      startUrl: "https://jobs.ashbyhq.com/netic/d9bcb6a2",
      profile: { ...PROFILE, extras: { "years of experience": "Yes", "graduation date": "Yes" } },
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
    });
    expect(page.filled).toEqual([
      ["grad", "2026-01-01"],
      ["email", "ada@university.edu"],
    ]);
    expect(page.filled.some((entry) => entry[1] === "Yes")).toBe(false);
    expect(result.asks.map((ask) => ask.label)).toEqual(["Years of experience", "Full name"]);
    expect(result.readyToSubmit).toBe(false);
    expect(result.submitted).toBe(false);
  });

  it("asks a radio set once, with its options, instead of separate yes and no questions", async () => {
    const page = scripted({
      fields: [
        { id: "email", kind: "email", label: "Email", required: true },
        {
          id: "eligible-yes",
          kind: "radio",
          label: "Are you eligible to work in Nigeria?",
          required: true,
          name: "eligible",
          options: ["YES", "NO"],
          optionIds: { YES: "eligible-yes", NO: "eligible-no" },
        },
      ],
      after: "Thank you for applying. Your application has been received.",
    });
    const result = await fillConfirmedApplication(page, {
      startUrl: "https://apply.workable.com/kuda/j/1",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
    });
    expect(result.asks).toEqual([{ label: "Are you eligible to work in Nigeria?", options: ["YES", "NO"], kind: "radio" }]);
    expect(result.readyToSubmit).toBe(false);
    expect(page.filled).toEqual([["email", "ada@university.edu"]]);
  });

  it("does not confirm a Bloomberg posting until Apply Now opens a form that gets filled", async () => {
    const closed = scripted({
      fields: [{ id: "search", kind: "text", label: "Search", required: false, name: "q" }],
      after: "Thank you for applying. Your application has been received.",
    });
    closed.url = () => "https://bloomberg.avature.net/careers/JobDetail/Software-Engineer/12345";
    const missed = await fillConfirmedApplication(closed, {
      startUrl: "https://bloomberg.avature.net/careers/JobDetail/Software-Engineer/12345",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
    });
    expect(missed.readyToSubmit).toBe(false);
    expect(missed.filled).toEqual([]);
    expect(missed.submitted).toBe(false);
    expect(closed.filled).toEqual([]);
    expect(closed.clicked).toEqual([]);

    const clicked: string[] = [];
    const filled: Array<[string, string]> = [];
    let opened = false;
    const page: BrowserPage = {
      async goto() {},
      url: () => "https://bloomberg.avature.net/careers/JobDetail/Software-Engineer/12345",
      async text() {
        return "Software Engineer";
      },
      async fields() {
        if (!opened) return [{ id: "search", kind: "text", label: "Search", required: false, name: "q" }];
        return [{ id: "email", kind: "email", label: "Email", required: true }];
      },
      async fill(id, value) {
        filled.push([id, value]);
      },
      async select() {},
      async upload() {},
      async check() {},
      async click(pattern) {
        if (pattern.test("Accept all")) {
          clicked.push("Accept all");
          return true;
        }
        if (pattern.test("Apply Now")) {
          clicked.push("Apply Now");
          opened = true;
          return true;
        }
        return false;
      },
      async screenshot() {
        return Uint8Array.from([0xff, 0xd8, 0xff]);
      },
      async wait() {},
    };
    const ready = await fillConfirmedApplication(page, {
      startUrl: "https://bloomberg.avature.net/careers/JobDetail/Software-Engineer/12345",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
    });
    expect(clicked).toEqual(["Accept all", "Apply Now"]);
    expect(filled).toEqual([["email", "ada@university.edu"]]);
    expect(ready.readyToSubmit).toBe(true);
    expect(ready.filled).toEqual([{ label: "Email", value: "ada@university.edu" }]);
    expect(ready.submitted).toBe(false);
  });

  it("fills a LinkedIn URL from the profile and leaves Yes unanswered", async () => {
    expect(screeningAnswer("LinkedIn URL")).toBe("");
    expect(screeningAnswer("Portfolio URL")).toBe("");
    expect(screeningAnswer("How did you hear about this role?", ["LinkedIn", "Other"])).toBe("LinkedIn");

    const page = scripted({
      fields: [
        { id: "email", kind: "email", label: "Email", required: true },
        { id: "li", kind: "url", label: "LinkedIn URL", required: true },
      ],
      after: "Thank you for applying. Your application has been received.",
    });
    const linked = await fillConfirmedApplication(page, {
      startUrl: "https://apply.workable.com/kuda/j/1",
      profile: { ...PROFILE, links: "https://www.linkedin.com/in/ada-tester", extras: { "linkedin url": "Yes" } },
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
    });
    expect(page.filled).toEqual([
      ["email", "ada@university.edu"],
      ["li", "https://www.linkedin.com/in/ada-tester"],
    ]);
    expect(linked.readyToSubmit).toBe(true);
    expect(linked.asks).toEqual([]);

    const empty = scripted({
      fields: [
        { id: "email", kind: "email", label: "Email", required: true },
        { id: "li", kind: "text", label: "LinkedIn URL", required: true },
      ],
      after: "Thank you for applying. Your application has been received.",
    });
    const unanswered = await fillConfirmedApplication(empty, {
      startUrl: "https://apply.workable.com/kuda/j/1",
      profile: { ...PROFILE, extras: { "linkedin url": "Yes" } },
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
    });
    expect(empty.filled).toEqual([["email", "ada@university.edu"]]);
    expect(unanswered.asks).toEqual([{ label: "LinkedIn URL", options: [], kind: "text" }]);
    expect(unanswered.readyToSubmit).toBe(false);
  });
});

function workdayPage(): BrowserPage & { clicked: string[] } {
  const clicked: string[] = [];
  let body = "Apply";
  return {
    clicked,
    async goto() {},
    url: () => "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/Engineer/JR2022645",
    async text() {
      return body;
    },
    async fields() {
      return [];
    },
    async fill() {},
    async select() {},
    async upload() {},
    async check() {},
    async click(pattern) {
      if (clicked.length === 0 && pattern.test("Apply")) {
        clicked.push("Apply");
        body = "Apply Manually";
        return true;
      }
      if (pattern.test("Apply Manually")) {
        clicked.push("Apply Manually");
        body = "Sign in to apply";
        return true;
      }
      return false;
    },
    async screenshot() {
      return Uint8Array.from([0xff, 0xd8, 0xff]);
    },
    async wait() {},
  };
}

function gitlabScreen(): BrowserPage & { selected: Map<string, string>; clicked: string[] } {
  const selected = new Map<string, string>();
  const clicked: string[] = [];
  const questions: PageField[] = [
    { id: "first", kind: "text", label: "First Name", required: true },
    { id: "last", kind: "text", label: "Last Name", required: true },
    { id: "email", kind: "email", label: "Email", required: true },
    {
      id: "country",
      kind: "select",
      label: "What is your current country of residence?",
      required: true,
      options: ["Afghanistan", "Albania", "Algeria", "Andorra", "Angola", "Antigua and Barbuda", "Argentina", "Armenia"],
    },
    {
      id: "visa",
      kind: "select",
      label: "Will you now or in the future require sponsorship for a visa to remain in your current location?",
      required: true,
      options: ["No", "Yes, Netherlands Highly Skilled Migrant Visa"],
    },
    {
      id: "agreements",
      kind: "select",
      label: "Are you subject to any employment agreements and/or post-employment restrictions with your current employer or a past employer?",
      required: true,
      options: ["Yes", "No"],
    },
    {
      id: "lived",
      kind: "select",
      label: "Have you previously worked at or consulted for GitLab?",
      required: true,
      options: ["Yes", "No"],
    },
    {
      id: "place",
      kind: "select",
      label: "This role is open to candidates in Canada, the UK, and Israel. Do you currently live in one of these locations?",
      required: true,
      options: ["Yes", "No"],
    },
    {
      id: "manager",
      kind: "select",
      label: "Have you been notified by a hiring manager to apply for this role?",
      required: true,
      options: ["Yes", "No"],
    },
    {
      id: "skill",
      kind: "select",
      label: "Please rate your level of skill coding in Ruby on Rails.",
      required: true,
      options: ["0 (no experience)", "1", "2", "3", "4 (expert)"],
    },
  ];
  const accepts = (id: string, value: string): boolean => {
    const field = questions.find((item) => item.id === id);
    if (!field) return false;
    if (!field.options || field.options.length === 0) return value.trim().length > 0;
    if (field.options.includes(value)) return true;
    return id === "country" && value === "United Kingdom";
  };
  return {
    selected,
    clicked,
    async goto() {},
    url: () => "https://job-boards.greenhouse.io/gitlab/jobs/8688078002",
    async text() {
      return "Application";
    },
    async fields() {
      return questions.filter((field) => !selected.has(field.id));
    },
    async fill(id, value) {
      if (accepts(id, value)) selected.set(id, value);
      return accepts(id, value);
    },
    async select(id, value) {
      if (accepts(id, value)) selected.set(id, value);
    },
    async upload() {},
    async check() {},
    async click(pattern) {
      if (pattern.test("Submit")) {
        clicked.push("Submit");
        return true;
      }
      return false;
    },
    async screenshot() {
      return Uint8Array.from([0xff, 0xd8, 0xff]);
    },
    async wait() {},
  };
}

function greenhousePage(): BrowserPage {
  return {
    async goto() {},
    url: () => "https://job-boards.greenhouse.io/gitlab/jobs/8843512002",
    async text() {
      return "Application";
    },
    async fields() {
      return [
        { id: "email", kind: "email", label: "Email", required: true },
        { id: "name", kind: "text", label: "Full name", required: true },
      ];
    },
    async fill() {},
    async select() {},
    async upload() {},
    async check() {},
    async click() {
      return false;
    },
    async screenshot() {
      return Uint8Array.from([0xff, 0xd8, 0xff]);
    },
    async wait() {},
  };
}

function scripted(input: {
  fields: PageField[];
  fieldsAfterWait?: PageField[];
  /** Only this wait reveals the form. A navigation wait must not clear the captcha. */
  revealAfterMs?: number;
  text?: string;
  afterWait?: string;
  after: string;
}): BrowserPage & { filled: Array<[string, string]>; uploaded: Array<[string, string]>; clicked: string[]; waits: number[] } {
  let body = input.text ?? "Apply for the role";
  const waits: number[] = [];
  const filled: Array<[string, string]> = [];
  const uploaded: Array<[string, string]> = [];
  const clicked: string[] = [];
  let cleared = false;
  let fields = input.fields;
  const page: BrowserPage & { filled: Array<[string, string]>; uploaded: Array<[string, string]>; clicked: string[]; waits: number[] } = {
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
      return fields;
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
      if (name === "Submit") body = input.after;
      return true;
    },
    async screenshot() {
      return Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0xd9]);
    },
    async wait(ms) {
      waits.push(ms);
      if (input.afterWait && !cleared && (input.revealAfterMs === undefined || ms === input.revealAfterMs)) {
        cleared = true;
        body = input.afterWait;
        if (input.fieldsAfterWait) fields = input.fieldsAfterWait;
      }
    },
  };
  return page;
}

describe("slow pages and SmartRecruiters", () => {
  it("reports a page that never rendered as not loaded, retries once, and fills nothing", async () => {
    const { fillConfirmedApplication: fill, pageStillLoading } = await import("./fill.js");
    const gotos: string[] = [];
    const page = {
      goto: async (url: string) => void gotos.push(url),
      url: () => "https://jobs.example/apply",
      text: async () => "",
      fields: async () => [],
      fill: async () => true,
      select: async () => undefined,
      upload: async () => undefined,
      check: async () => undefined,
      click: async () => false,
      screenshot: async () => new Uint8Array([1]),
      wait: async () => undefined,
    };
    const result = await fill(page, {
      startUrl: "https://jobs.example/apply",
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      resolveUrl: async (url) => url,
      profile: { name: "A B", email: "a@b.c", phone: "", school: "", field: "", level: "", graduationYear: "", city: "", links: "", skills: "", extras: {} },
    });
    expect(result.step).toBe("page_load");
    expect(result.filled).toEqual([]);
    expect(result.submitted).toBe(false);
    expect(result.notes).toMatch(/didn't finish loading/);
    expect(gotos).toHaveLength(2);
    expect(pageStillLoading("Loading...", [])).toBe(true);
    expect(pageStillLoading("x".repeat(300), [])).toBe(false);
  });

  it("maps a SmartRecruiters job page to its oneclick application form", async () => {
    const { smartRecruitersApplyUrl, smartRecruitersJob } = await import("./smartrecruiters.js");
    const job = "https://jobs.smartrecruiters.com/Ajua/743999722999120-senior-product-engineer-front-end-engineer";
    expect(smartRecruitersJob(job)).toEqual({ company: "Ajua", id: "743999722999120" });
    expect(smartRecruitersJob("https://jobs.smartrecruiters.com/oneclick-ui/company/Ajua/publication/x")).toBeNull();
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(String(url));
      return Response.json({ uuid: "2a99b515-90a4-4d55-aba9-73704c7de33e", company: { identifier: "Ajua" } });
    }) as unknown as typeof fetch;
    expect(await smartRecruitersApplyUrl(job, fetchImpl)).toBe(
      "https://jobs.smartrecruiters.com/oneclick-ui/company/Ajua/publication/2a99b515-90a4-4d55-aba9-73704c7de33e?dcr_ci=Ajua",
    );
    expect(calls[0]).toBe("https://api.smartrecruiters.com/v1/companies/Ajua/postings/743999722999120");
    const failing = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    expect(await smartRecruitersApplyUrl(job, failing)).toBe(job);
    expect(await smartRecruitersApplyUrl("https://boards.greenhouse.io/x/jobs/1", fetchImpl)).toBe("https://boards.greenhouse.io/x/jobs/1");
  });
});

describe("bot check pages", () => {
  it("treats the SmartRecruiters verification page as a captcha, not a missing Apply button", async () => {
    const page = {
      goto: async () => undefined,
      url: () => "https://jobs.smartrecruiters.com/oneclick-ui/company/Ajua/publication/x",
      text: async () => "Verification Required\nRETRY\nWhy is this step needed?\nWe detected unusual activity from your device or network.",
      fields: async () => [],
      fill: async () => true,
      select: async () => undefined,
      upload: async () => undefined,
      check: async () => undefined,
      click: async () => false,
      screenshot: async () => new Uint8Array([1]),
      wait: async () => undefined,
    };
    const result = await fillConfirmedApplication(page, {
      startUrl: page.url(), cvPath: "", captchaWaitMs: 0, submit: false, resolveUrl: async (url) => url,
      onCaptcha: async () => "blocked",
      profile: { name: "A B", email: "a@b.c", phone: "", school: "", field: "", level: "", graduationYear: "", city: "", links: "", skills: "", extras: {} },
    });
    expect(result.wall).toBe("captcha");
    expect(result.filled).toEqual([]);
    expect(result.submitted).toBe(false);
  });
});

describe("multi-step submit", () => {
  function stepPage(opts: { steps: number; submitState?: "enabled" | "disabled" }) {
    let step = 0;
    const clicks: string[] = [];
    let text = "Form";
    const page: BrowserPage = {
      goto: async () => undefined,
      url: () => "https://jobs.smartrecruiters.com/oneclick-ui/company/A/publication/x",
      text: async () => text,
      fields: async () => [],
      fill: async () => true,
      select: async () => undefined,
      upload: async () => undefined,
      check: async () => undefined,
      click: async (pattern) => {
        if (step < opts.steps && pattern.test("Next")) { step += 1; clicks.push("next"); return true; }
        if (step >= opts.steps && pattern.test("Submit")) { clicks.push("submit"); text = "Thank you for applying!"; return true; }
        return false;
      },
      findButton: async (pattern) => (step >= opts.steps && pattern.test("Submit") ? (opts.submitState ?? "enabled") : null),
      screenshot: async () => new Uint8Array([1]),
      wait: async () => undefined,
    };
    return { page, clicks };
  }

  it("clicks Next through the steps, then Submit, and reports success only on a confirmation", async () => {
    const { page, clicks } = stepPage({ steps: 2 });
    const result = await submitFilledPage(page);
    expect(clicks).toEqual(["next", "next", "submit"]);
    expect(result.submitted).toBe(true);
  });

  it("dry run finds an enabled submit button and never clicks it", async () => {
    const { page, clicks } = stepPage({ steps: 1 });
    const result = await submitFilledPage(page, { dryRun: true });
    expect(clicks).toEqual(["next"]);
    expect(result.submitted).toBe(false);
    expect(result.readyToSubmit).toBe(true);
    expect(result.notes).toMatch(/Not clicked/);
  });

  it("does not claim success when no confirmation appears", async () => {
    const { page } = stepPage({ steps: 0 });
    page.click = async () => true;
    const result = await submitFilledPage(page);
    expect(result.submitted).toBe(false);
  });
});

describe("SmartRecruiters controls", () => {
  it("reads the consent checkbox label from its shadow host and marks a lone * as required", async () => {
    const { controlFromRaw } = await import("../jobs/browser-page.js");
    const control = controlFromRaw({
      id: "noPolicy", tag: "input", type: "checkbox", name: "", accept: "",
      labelParts: ["", "", "", "*", "", "Please be informed that your application to this job offer will trigger some processing of your personal data"],
      placeholder: "", groupParts: [], options: [], nativeRequired: false, ariaRequired: false,
    });
    expect(control.required).toBe(true);
    expect(control.label).toMatch(/personal data/);
  });
});

describe("after Submit", () => {
  const SR_FORM = "https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/2a99b515-90a4-4d55-aba9-73704c7de33e";
  const SR_DONE =
    "Application submitted!\nYour application for Senior Product Engineer at Acme has been submitted successfully. You'll receive a confirmation email shortly.";

  it("recognises the SmartRecruiters success page by its URL and its wording", () => {
    expect(confirmed("", `${SR_FORM}/success`)).toBe(true);
    expect(confirmed("", `${SR_FORM}/success?dcr_ci=Acme`)).toBe(true);
    expect(confirmed(SR_DONE, SR_FORM)).toBe(true);
    expect(confirmed("Application submitted successfully", "")).toBe(true);
    expect(confirmed("", "https://apply.workable.com/acme/j/123/thank-you")).toBe(true);
    // The form itself, and other jobs' wording, are not a confirmation.
    expect(confirmed("Apply for this job. Submit application", SR_FORM)).toBe(false);
    expect(confirmed("Applications submitted after Friday are not read", "https://jobs.example/customer-success/apply")).toBe(false);
    const state = afterSubmitState(SR_DONE, `${SR_FORM}/success`, [], SR_FORM);
    expect(state).toEqual({ kind: "confirmed", line: expect.stringContaining("submitted successfully") });
  });

  it("names an emailed code, a site validation error, and a sign-up wall instead of the generic failure", () => {
    expect(afterSubmitState("We have sent you an authentication code on your email address. To submit the form please provide it below.", SR_FORM, [], SR_FORM).kind).toBe("email_code");
    const rejected = afterSubmitState(
      "Cannot submit your application due to validation issues. Please review and update parts of your application listed below, then try once again.",
      SR_FORM,
      [{ id: "email", kind: "email", label: "Email", required: true }],
      SR_FORM,
    );
    expect(rejected.kind).toBe("rejected");
    expect("notes" in rejected && rejected.notes).toMatch(/Cannot submit your application due to validation issues.*Nothing was submitted/);
    expect(afterSubmitState("Email\nThis field is required", "https://jobs.example/apply", [], "https://jobs.example/apply").kind).toBe("rejected");
    // The form's own legend is not a validation error.
    expect(afterSubmitState("* indicates a required field", "https://job-boards.greenhouse.io/apply", [], "https://job-boards.greenhouse.io/apply").kind).not.toBe("rejected");
    expect(afterSubmitState("Your details\n* indicates a required field", "https://jobs.example/apply", [{ id: "email", kind: "email", label: "Email", required: true }], "https://jobs.example/apply").kind).toBe("unclear");
    const wall = afterSubmitState(
      "Create an account to continue. Password",
      "https://jobs.example/register",
      [{ id: "pw", kind: "password", label: "Password", required: true }],
      "https://jobs.example/apply",
    );
    expect(wall.kind).toBe("wall");
  });

  it("treats a moved page with the form gone and a thank-you word as submitted, and says 'unclear' otherwise", () => {
    expect(afterSubmitState("Thanks! We'll be in touch.", "https://jobs.example/done", [], "https://jobs.example/apply").kind).toBe("confirmed");
    const unclear = afterSubmitState("Apply for this job", "https://jobs.example/apply", [{ id: "e", kind: "email", label: "Email", required: true }], "https://jobs.example/apply");
    expect(unclear.kind).toBe("unclear");
    expect("notes" in unclear && unclear.notes).toMatch(/check your email for a confirmation before you retry/);
  });

  it("stops with an ask for the emailed code, then writes the code into the code box", async () => {
    let body = "Your details";
    let fields: PageField[] = [{ id: "email", kind: "email", label: "Email", required: true }];
    const filled: Array<[string, string]> = [];
    const page: BrowserPage = {
      goto: async () => undefined,
      url: () => "https://jobs.example/apply",
      text: async () => body,
      fields: async () => fields,
      fill: async (id, value) => void filled.push([id, value]),
      select: async () => undefined,
      upload: async () => undefined,
      check: async () => undefined,
      click: async (pattern) => {
        if (!pattern.test("Submit")) return false;
        body = "We have sent you an authentication code on your email address. To submit the form please provide it below.";
        fields = [...fields, { id: "otp", kind: "text", label: "Authentication code", required: true }];
        return true;
      },
      screenshot: async () => new Uint8Array([1]),
      wait: async () => undefined,
    };
    const result = await submitFilledPage(page);
    expect(result.submitted).toBe(false);
    expect(result.step).toBe("email_code");
    expect(result.asks.map((ask) => ask.label)).toEqual([EMAIL_CODE_LABEL]);

    const answered = await fillConfirmedApplication(page, {
      startUrl: "https://jobs.example/apply",
      profile: { ...PROFILE, extras: { ...PROFILE.extras, [EMAIL_CODE_LABEL]: "123 456" } },
      cvPath: "",
      captchaWaitMs: 0,
      submit: false,
      stay: true,
    });
    expect(filled).toContainEqual(["otp", "123456"]);
    expect(answered.readyToSubmit).toBe(true);
  });

  it("treats DataDome's audio-verification wording after Submit as a captcha", async () => {
    const { captchaChallenge } = await import("./fill.js");
    expect(captchaChallenge("Verification Required\nSlide right to complete the puzzle.\nAudio verification")).toBe(true);
  });

  it("only treats real one-time code boxes as code boxes", () => {
    expect(isCodeBox({ label: "Authentication code", kind: "text" })).toBe(true);
    expect(isCodeBox({ label: "Enter code", kind: "text" })).toBe(true);
    expect(isCodeBox({ label: "Postal code", kind: "text" })).toBe(false);
    expect(isCodeBox({ label: "Promo code", kind: "text" })).toBe(false);
    expect(isCodeBox({ label: "Country code", kind: "tel" })).toBe(false);
  });

  it("fills a second page of questions that opens after Submit, then submits again", async () => {
    let round = 0;
    let body = "Your details";
    let fields: PageField[] = [{ id: "email", kind: "email", label: "Email", required: true }];
    const filled: Array<[string, string]> = [];
    const page: BrowserPage = {
      goto: async () => undefined,
      url: () => (round >= 2 ? "https://jobs.example/apply/success" : "https://jobs.example/apply"),
      text: async () => body,
      fields: async () => fields,
      fill: async (id, value) => void filled.push([id, value]),
      select: async () => undefined,
      upload: async () => undefined,
      check: async () => undefined,
      click: async (pattern) => {
        if (!pattern.test("Submit")) return false;
        round += 1;
        if (round === 1) {
          body = "You've completed the first step successfully! Please provide additional information below to submit your job application.";
          fields = [{ id: "phone2", kind: "tel", label: "Phone number", required: true }];
        } else {
          body = "Application submitted!";
          fields = [];
        }
        return true;
      },
      screenshot: async () => new Uint8Array([1]),
      wait: async () => undefined,
    };
    const result = await submitFilledPage(page, { profile: PROFILE });
    expect(round).toBe(2);
    expect(filled).toContainEqual(["phone2", "+2348012345678"]);
    expect(result.submitted).toBe(true);
  });
});

describe("email applications", () => {
  it("hands over with the address when the page applies by email instead of a form", async () => {
    const page = scripted({
      fields: [],
      text: "No online form. Send your CV and a short cover note to careers@cityhospital.example to apply.",
      after: "",
    });
    const result = await fillConfirmedApplication(page, {
      startUrl: "https://jobs.example/nurse",
      profile: PROFILE,
      cvPath: "",
      captchaWaitMs: 0,
    });
    expect(result.step).toBe("email_apply");
    expect(result.notes).toContain("careers@cityhospital.example");
    expect(result.submitted).toBe(false);
  });

  it("does not mistake a support address for an application route", () => {
    expect(emailApplicationAddress("Questions? Email support@example.com.")).toBe("");
    expect(emailApplicationAddress("Send your resume to jobs@example.com")).toBe("jobs@example.com");
  });
});
