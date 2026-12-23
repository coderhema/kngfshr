import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { Logger } from "../types.js";
import { OPEN_FORM } from "../browser/fill.js";
import { adaptPlaywrightPage, assemblePageFields, cleanFieldLabel, controlFromRaw, optionRank, pickEmbeddedForm, pickWorkdayApplyId } from "./browser-page.js";

describe("combobox option rank", () => {
  it("prefers the choice that starts with the profile value", () => {
    expect(optionRank("London, England, United Kingdom", "London")).toBe(1);
    expect(optionRank("Londonderry / Derry, Northern Ireland, United Kingdom", "London")).toBe(99);
    expect(optionRank("Yes, I am currently eligible to work there.", "Yes")).toBe(1);
    expect(optionRank("Bachelor's Degree", "Bachelor's Degree")).toBe(0);
    expect(optionRank("United Kingdom +44", "United Kingdom")).toBe(1);
  });
});

describe("Workday apply controls", () => {
  it("clicks Apply then Apply Manually after a long nav list", () => {
    const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures/nvidia-workday-apply.html"), "utf8");
    const anchors = html.match(/<a\b/g) ?? [];
    expect(anchors.length).toBeGreaterThan(60);
    const ids = [...html.matchAll(/data-automation-id="([^"]+)"/g)].map((match) => match[1] ?? "");
    expect(pickWorkdayApplyId(ids, /\bapply\b/i)).toBe("adventureButton");
    expect(pickWorkdayApplyId(ids, /\b(?:apply manually|autofill with resume)\b/i)).toBe("applyManually");
    expect(html).toContain('href="/NVIDIAExternalCareerSite/job/Engineer/JR2015623/apply"');
  });

  it("clicks Apply after Workday hydrates the adventure button", async () => {
    const browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const page = await browser.newPage();
      await page.route("**/*", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><body>
            <a href="/nav">Search for Jobs</a>
            <script>
              setTimeout(() => {
                const apply = document.createElement("a");
                apply.setAttribute("role", "button");
                apply.setAttribute("data-automation-id", "adventureButton");
                apply.setAttribute("data-uxi-element-id", "Apply_adventureButton");
                apply.href = "/job/Engineer/JR2015623/apply";
                apply.textContent = "Apply";
                document.body.appendChild(apply);
              }, 400);
            </script>
          </body>`,
        }),
      );
      await page.goto("https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/Engineer/JR2015623");
      const adapted = adaptPlaywrightPage({
        contexts: () => [{ pages: () => [page] }],
        async close() {},
      });
      expect(await adapted.click(/\bapply\b/i)).toBe(true);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it("clicks a visible Avature Apply control without waiting on a hidden Workday id", async () => {
    const browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const page = await browser.newPage();
      await page.route("**/*", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><body>
            <button type="button" data-automation-id="adventureButton" hidden onclick="document.body.dataset.clicked='hidden'">Apply</button>
            <button type="button" id="real" onclick="document.body.dataset.clicked='real'">Apply</button>
          </body>`,
        }),
      );
      await page.goto("https://bloomberg.avature.net/careers/JobDetail/Software-Engineer/12345");
      const adapted = adaptPlaywrightPage({
        contexts: () => [{ pages: () => [page] }],
        async close() {},
      });
      const started = Date.now();
      expect(await adapted.click(/\bapply\b/i)).toBe(true);
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(await page.locator("body").getAttribute("data-clicked")).toBe("real");
    } finally {
      await browser.close();
    }
  }, 20_000);

  it("clicks a Workday Apply control that only has the widget type", async () => {
    const browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const page = await browser.newPage();
      await page.route("**/*", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><body>
            <script>
              setTimeout(() => {
                const apply = document.createElement("a");
                apply.setAttribute("role", "button");
                apply.setAttribute("data-uxi-widget-type", "adventureButton");
                apply.textContent = "Apply";
                document.body.appendChild(apply);
              }, 400);
            </script>
          </body>`,
        }),
      );
      await page.goto("https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/Engineer/JR2015623");
      const adapted = adaptPlaywrightPage({
        contexts: () => [{ pages: () => [page] }],
        async close() {},
      });
      expect(await adapted.click(/\bapply\b/i)).toBe(true);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it("logs Workday automation ids and opens /apply when the button never paints", async () => {
    const browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const warnings: string[] = [];
    const log: Logger = {
      info() {},
      warn(message) {
        warnings.push(message);
      },
      error() {},
    };
    try {
      const page = await browser.newPage();
      await page.route("**/*", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><body>
            <div data-automation-id="jobPostingPage">Software Engineer</div>
            <button data-automation-id="utilityButtonSignIn">Sign In</button>
          </body>`,
        }),
      );
      await page.goto("https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/Engineer/JR2015623");
      const adapted = adaptPlaywrightPage(
        {
          contexts: () => [{ pages: () => [page] }],
          async close() {},
        },
        null,
        log,
      );
      expect(await adapted.click(/\bapply\b/i)).toBe(true);
      expect(page.url()).toBe("https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/Engineer/JR2015623/apply");
      expect(warnings.join("\n")).toContain("utilityButtonSignIn");
      expect(warnings.join("\n")).toContain("jobPostingPage");
    } finally {
      await browser.close();
    }
  }, 20_000);
});

describe("application fields", () => {
  it("groups each radio set as one question and strips the SVG fallback", () => {
    expect(cleanFieldLabel("YES SVGs not supported by this browser")).toBe("YES");
    const fields = assemblePageFields([
      {
        id: "yes",
        tag: "input",
        type: "radio",
        label: "YES SVGs not supported by this browser",
        group: "Are you eligible to work in Nigeria? SVGs not supported by this browser",
        name: "eligible",
        required: true,
        options: [],
      },
      {
        id: "no",
        tag: "input",
        type: "radio",
        label: "NO SVGs not supported by this browser",
        group: "Are you eligible to work in Nigeria? SVGs not supported by this browser",
        name: "eligible",
        required: true,
        options: [],
      },
    ]);
    expect(fields).toEqual([
      {
        id: "yes",
        kind: "radio",
        label: "Are you eligible to work in Nigeria?",
        required: true,
        name: "eligible",
        options: ["YES", "NO"],
        optionIds: { YES: "yes", NO: "no" },
      },
    ]);
  });

  it("reads a Workable radio fieldset as one question", async () => {
    const browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><body>
        <fieldset>
          <legend>Are you eligible to work in Nigeria? <span>SVGs not supported by this browser</span></legend>
          <label>YES <span>SVGs not supported by this browser</span><input type="radio" name="eligible" required></label>
          <label>NO <span>SVGs not supported by this browser</span><input type="radio" name="eligible"></label>
        </fieldset>
      </body>`);
      const adapted = adaptPlaywrightPage({
        contexts: () => [{ pages: () => [page] }],
        async close() {},
      });
      const radios = (await adapted.fields()).filter((field) => field.kind === "radio");
      expect(radios).toHaveLength(1);
      expect(radios[0]?.label).toBe("Are you eligible to work in Nigeria?");
      expect(radios[0]?.label.toLowerCase()).not.toContain("svgs not supported");
      expect(radios[0]?.options).toEqual(["YES", "NO"]);
    } finally {
      await browser.close();
    }
  });

  it("fills a number by rejecting Yes quickly, and refinds a field after its id goes stale", async () => {
    const browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><body>
        <label for="years">Years of experience</label>
        <input id="years" name="years" type="number">
        <label for="email">Email</label>
        <input name="email" type="email">
      </body>`);
      const adapted = adaptPlaywrightPage({
        contexts: () => [{ pages: () => [page] }],
        async close() {},
      });
      const started = Date.now();
      expect(await adapted.fill("years", "Yes")).toBe(false);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await page.locator("#years").inputValue()).toBe("");

      const fields = await adapted.fields();
      const email = fields.find((field) => field.name === "email");
      expect(email?.id).toMatch(/^kngfshr-/);
      const stale = email?.id ?? "";
      await page.evaluate(() => document.querySelector("input[name=email]")?.removeAttribute("id"));
      const refill = Date.now();
      expect(await adapted.fill(stale, "ada@example.com")).toBe(true);
      expect(Date.now() - refill).toBeLessThan(5_000);
      expect(await page.locator("input[name=email]").inputValue()).toBe("ada@example.com");
    } finally {
      await browser.close();
    }
  });
});

function chromePath(): string {
  const candidates = [
    process.env.CHROME_PATH ?? "",
    "/home/ubuntu/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  return candidates.find((path) => path.length > 0 && existsSync(path)) ?? "chrome";
}

describe("apply button fallbacks", () => {
  it("picks an embedded ATS form and skips tracking frames", () => {
    expect(
      pickEmbeddedForm([
        "https://www.googletagmanager.com/ns.html?id=GTM-1",
        "https://boards.greenhouse.io/analytics/pixel",
        "https://boards.greenhouse.io/embed/job_app?for=acme&token=123",
      ]),
    ).toBe("https://boards.greenhouse.io/embed/job_app?for=acme&token=123");
    expect(pickEmbeddedForm(["https://www.youtube.com/embed/x"])).toBe("");
  });

  it("matches multilingual and soft apply buttons", () => {
    for (const label of ["Apply for this job", "Postuler", "Jetzt bewerben", "Candidatar-se", "I'm interested", "Start application", "Submit your CV"]) {
      expect(OPEN_FORM.test(label), label).toBe(true);
    }
    expect(OPEN_FORM.test("Share this job")).toBe(false);
  });

  it("hides a select the page already answered with a blank-label option (BambooHR country)", () => {
    const control = controlFromRaw({
      id: "country",
      tag: "select",
      type: "select",
      name: "countryId",
      accept: "",
      labelParts: ["Country*"],
      placeholder: "",
      groupParts: [],
      options: [""],
      nativeRequired: true,
      ariaRequired: false,
      prefilled: true,
    });
    expect(control).toMatchObject({ type: "hidden", required: false });
  });
});
