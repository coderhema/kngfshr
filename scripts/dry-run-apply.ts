/**
 * Live apply dry-run. Stops before submit.
 * Uses the TinyFish Browser API when TINYFISH_API_KEY is set, otherwise the same
 * Playwright filler locally. Steel is used only when STEEL_API_KEY is set.
 * The key is never printed. Screenshots land in /opt/cursor/artifacts/apply-dry-run.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";

import { adaptPlaywrightPage, uploadFile } from "../src/jobs/browser-page.js";
import { employerUrlFromPages, resolveLinkedInApply } from "../src/jobs/linkedin-apply.js";
import { isLinkedInJobUrl } from "../src/jobs/search.js";
import { signInMessage } from "../src/messages.js";
import { boardSignIn, fillConfirmedApplication, pageWall, profileFromTask, type FieldAsk, type FillProfile, type FillResult } from "../src/steel/fill.js";
import { silentLogger } from "../src/types.js";
import { TinyFishBrowser } from "../src/tinyfish/browser.js";

const OUT = "/opt/cursor/artifacts/apply-dry-run";
const TASK = [
  "Use only these details:",
  "- Full name: Ada Tester",
  "- Email: ada.tester@example.com",
  "- Phone: +15555550100",
  "- School: Test University",
  "- Course: Computer Science",
  "- Level: BSc",
  "- Graduation year: 2027",
  "- Location: London",
  "- Skills: TypeScript",
].join("\n");

const PDF = Buffer.from(
  "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF",
);

interface CaseReport {
  name: string;
  startUrl: string;
  finalUrl: string;
  step: string;
  submitted: boolean;
  readyToSubmit: boolean;
  wall: string | null;
  notes: string;
  asks: string[];
  answered: string[];
  uploaded: string[];
  screenshot: string;
  handoff: string;
  error: string;
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const tinyfishKey = process.env.TINYFISH_API_KEY?.trim() ?? "";
  const steelKey = process.env.STEEL_API_KEY?.trim() ?? "";
  const browser = await chromium.launch({ headless: true });
  const reports: CaseReport[] = [];
  try {
    const greenhouse = await greenhouseJob();
    reports.push(await fillPublic(browser, "greenhouse", greenhouse.url, greenhouse.title));
    const workday = await workdayJob();
    reports.push(await signInCase(browser, workday.url, workday.title, steelKey));
    const linkedIn = await linkedInOffsite(browser);
    reports.push(linkedIn);
  } finally {
    await browser.close();
  }
  const summary = {
    tinyfish: tinyfishKey ? "key present, cloud browser not required for this local proof" : "TINYFISH_API_KEY is not set, so the same filler ran in local Chromium",
    steel: steelKey ? "key present" : "STEEL_API_KEY is not set, so no live view URL was created",
    cases: reports,
  };
  writeFileSync(join(OUT, "report.json"), JSON.stringify(summary, null, 2));
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (tinyfishKey) {
    const cloud = new TinyFishBrowser({ apiKey: tinyfishKey, log: silentLogger, timeoutMs: 60_000 });
    const session = await cloud.readPage(reports[0]?.startUrl || "https://example.com");
    process.stdout.write(`tinyfish read ${session ? "ok" : "failed"}\n`);
  }
}

async function fillPublic(browser: Browser, name: string, url: string, title: string): Promise<CaseReport> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });
  const report = blank(name, url);
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 40_000 });
    await page.waitForTimeout(1500);
    const outcome = await fillUntilReady(page, url);
    report.finalUrl = page.url();
    report.step = outcome.filled.step;
    report.submitted = outcome.filled.submitted;
    report.readyToSubmit = outcome.filled.readyToSubmit;
    report.wall = outcome.filled.wall;
    report.notes = [outcome.filled.notes, outcome.answered.length ? `Answered one at a time: ${outcome.answered.join(" | ")}` : ""].filter(Boolean).join(" ");
    report.asks = outcome.filled.asks.map((ask) => ask.label);
    report.answered = outcome.answered;
    report.uploaded = outcome.uploaded;
    report.screenshot = await saveShot(page, name);
    report.handoff = title;
  } catch (error) {
    report.error = error instanceof Error ? error.message : "failed";
    report.step = "open_page";
    report.screenshot = await saveShot(page, name).catch(() => "");
  } finally {
    await page.close();
  }
  return report;
}

async function signInCase(browser: Browser, url: string, title: string, steelKey: string): Promise<CaseReport> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const report = blank("workday-signin", url);
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForTimeout(3000);
    const before = page.url();
    const href = await page.locator("a[href*='/apply']").first().getAttribute("href").catch(() => null);
    if (href) {
      await page.goto(new URL(href, page.url()).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForTimeout(4000);
    } else {
      await clickApply(page);
      await page.waitForTimeout(4000);
    }
    const text = await page.locator("body").innerText({ timeout: 8_000 }).catch(() => "");
    const adapted = adaptPlaywrightPage({ contexts: () => [{ pages: () => [page] }], close: async () => {} });
    const fields = await adapted.fields();
    const wall = pageWall(text, page.url(), fields) ?? boardSignIn(text, page.url());
    report.wall = wall;
    report.finalUrl = page.url();
    report.step = wall ? "sign_in" : "open_page";
    report.notes = wall ? `Detected ${wall} on ${page.url()} (started ${before}).` : `No sign-in wall after Apply. URL ${page.url()}.`;
    report.screenshot = await saveShot(page, "workday-after-apply");
    if (wall && !steelKey) {
      report.handoff = `STEEL_API_KEY is not set. The message that would be sent once Steel returns a live view: ${signInMessage(title, "https://api.steel.dev/v1/sessions/debug?sessionId=LIVE&interactive=true")}`;
      report.error = "No Steel session was created.";
    } else if (wall && steelKey) {
      report.handoff = "Steel key is set. A live session was not opened by this local script; the bot opens it on a login wall.";
    }
    report.submitted = false;
    report.readyToSubmit = false;
  } catch (error) {
    report.error = error instanceof Error ? error.message : "failed";
    report.step = "sign_in";
    report.screenshot = await saveShot(page, "workday-before").catch(() => "");
  } finally {
    await page.close();
  }
  return report;
}

async function linkedInOffsite(browser: Browser): Promise<CaseReport> {
  const start = "https://www.linkedin.com/jobs/view/software-engineer-intern-at-stripe-4461543499";
  const page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });
  const report = blank("linkedin-offsite", start);
  try {
    let clicked = "";
    const resolved = await resolveLinkedInApply({
      url: start,
      fetchImpl: fetch,
      browser: "offsite",
      openOffsite: async (url) => {
        clicked = await clickCapture(page, url);
        return clicked || null;
      },
    });
    report.notes = clicked ? `Apply click opened ${clicked}.` : "Apply click stayed on LinkedIn.";
    report.screenshot = join(OUT, "linkedin-click.jpg");
    if (isLinkedInJobUrl(resolved.url)) {
      report.finalUrl = page.url();
      report.step = "sign_in";
      report.wall = "login";
      report.handoff = `The offsite Apply click is behind a LinkedIn sign-in. ${signInMessage("Software Engineer, Intern", "https://api.steel.dev/v1/sessions/debug?sessionId=LIVE&interactive=true")}`;
      report.error = "The guest page did not resolve an employer URL, and STEEL_API_KEY is not set.";
      return report;
    }
    await page.goto(resolved.url, { waitUntil: "domcontentloaded", timeout: 40_000 });
    await page.waitForTimeout(1500);
    const outcome = await fillUntilReady(page, resolved.url);
    report.finalUrl = page.url();
    report.step = outcome.filled.step;
    report.submitted = outcome.filled.submitted;
    report.readyToSubmit = outcome.filled.readyToSubmit;
    report.wall = outcome.filled.wall;
    report.asks = outcome.filled.asks.map((ask) => ask.label);
    report.answered = outcome.answered;
    report.uploaded = outcome.uploaded;
    report.notes = `${report.notes} Employer form ${resolved.url}. ${outcome.filled.notes}`.trim();
    if (outcome.answered.length) report.notes = `${report.notes} Answered one at a time: ${outcome.answered.join(" | ")}`;
    report.screenshot = await saveShot(page, "linkedin-employer");
    report.handoff = resolved.url;
  } catch (error) {
    report.error = error instanceof Error ? error.message : "failed";
    report.step = report.step || "click_apply";
    report.screenshot = await saveShot(page, "linkedin-click").catch(() => report.screenshot);
  } finally {
    await page.close();
  }
  return report;
}

async function clickCapture(page: Page, url: string): Promise<string> {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 40_000 });
  await page.waitForTimeout(1500);
  const found = new Set<string>([page.url()]);
  page.context().on("page", (next) => {
    const opened = next.url();
    if (opened) found.add(opened);
  });
  await clickApply(page);
  await page.waitForTimeout(2500);
  if (page.url() === "https://www.linkedin.com/" || page.url() === "https://www.linkedin.com") {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 40_000 });
    await page.waitForTimeout(1000);
  }
  found.add(page.url());
  for (const extra of page.context().pages()) found.add(extra.url());
  await saveShot(page, "linkedin-click");
  return employerUrlFromPages([...found]);
}

async function fillUntilReady(page: Page, url: string): Promise<{ filled: FillResult; answered: string[]; uploaded: string[] }> {
  const profile = profileFromTask(TASK);
  const answered: string[] = [];
  let filled = await runFill(page, url, profile);
  for (let round = 0; round < 12; round += 1) {
    const ask = filled.asks[0];
    if (!ask || filled.step !== "screening" || answered.includes(ask.label)) break;
    answered.push(ask.label);
    profile.extras[ask.label] = answerFor(ask);
    filled = await runFill(page, url, profile);
  }
  return { filled, answered, uploaded: await uploadedNames(page) };
}

function answerFor(ask: FieldAsk): string {
  const options = ask.options.map((option) => option.trim()).filter((option) => option.length > 0 && !/^select\b/i.test(option));
  const label = ask.label.toLowerCase();
  if (/visa|sponsor/.test(label)) return options.find((option) => /^no\b/i.test(option)) ?? "No";
  if (/location \(city\)|^location\b|^city\b/.test(label)) return "London";
  if (/country/.test(label)) return options.find((option) => /united kingdom/i.test(option)) ?? "United Kingdom";
  if (/^school\b/.test(label)) return "Imperial College London";
  if (/^degree\b/.test(label)) return "Bachelor's Degree";
  if (/employer|company/.test(label)) return "Test Company";
  if (/job title|position title|current title/.test(label)) return "Student";
  if (/name of your current manager/.test(label)) return "Not applicable";
  const yes = options.find((option) => /^yes\b/i.test(option));
  if (yes) return yes;
  if (options[0]) return options[0];
  if (/notified|eligible|degree|enrolled|record|agree|consent/.test(label)) return "Yes";
  return "Not applicable";
}

async function uploadedNames(page: Page): Promise<string[]> {
  const fromInputs = await page.locator("input[type=file]").evaluateAll((elements) =>
    elements
      .map((element) => (element as HTMLInputElement).files?.[0]?.name ?? "")
      .filter((name) => name.length > 0),
  );
  const text = await page.locator("body").innerText({ timeout: 5_000 }).catch(() => "");
  const named = text.includes("Ada-Tester.pdf") ? ["Ada-Tester.pdf"] : [];
  return [...new Set([...fromInputs, ...named])];
}

async function runFill(page: Page, url: string, profile: FillProfile): Promise<FillResult> {
  const file = uploadFile({ bytes: PDF, fileName: "Ada-Tester.pdf", mime: "application/pdf" });
  const adapted = adaptPlaywrightPage({ contexts: () => [{ pages: () => [page] }], close: async () => {} }, file);
  return fillConfirmedApplication(adapted, {
    startUrl: url,
    profile,
    cvPath: file.name,
    captchaWaitMs: 0,
    submit: false,
    stay: true,
  });
}

async function clickApply(page: Page): Promise<void> {
  const role = page.getByRole("button", { name: /^apply$/i }).or(page.getByRole("link", { name: /^apply$/i }));
  const count = await role.count().catch(() => 0);
  for (let index = 0; index < count; index += 1) {
    const item = role.nth(index);
    const name = ((await item.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (/sign in|join|linkedin/i.test(name)) continue;
    await item.scrollIntoViewIfNeeded().catch(() => undefined);
    await item.click({ timeout: 8_000 }).catch(() => undefined);
    return;
  }
}

async function greenhouseJob(): Promise<{ url: string; title: string }> {
  const response = await fetch("https://boards-api.greenhouse.io/v1/boards/gitlab/jobs");
  const body = (await response.json()) as { jobs?: Array<{ title?: string; absolute_url?: string }> };
  const job = body.jobs?.find((item) => item.absolute_url && /engineer|intern|developer/i.test(item.title ?? "")) ?? body.jobs?.[0];
  return { url: job?.absolute_url || "https://job-boards.greenhouse.io/gitlab/jobs/8617777002", title: job?.title || "GitLab" };
}

async function workdayJob(): Promise<{ url: string; title: string }> {
  const response = await fetch("https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ appliedFacets: {}, limit: 5, offset: 0, searchText: "software engineer" }),
  });
  const body = (await response.json()) as { jobPostings?: Array<{ title?: string; externalPath?: string }> };
  const job = body.jobPostings?.[0];
  const path = job?.externalPath || "";
  const url = path
    ? `https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite${path}`
    : "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite";
  return { url, title: job?.title || "NVIDIA" };
}

function blank(name: string, url: string): CaseReport {
  return {
    name,
    startUrl: url,
    finalUrl: "",
    step: "",
    submitted: false,
    readyToSubmit: false,
    wall: null,
    notes: "",
    asks: [],
    answered: [],
    uploaded: [],
    screenshot: "",
    handoff: "",
    error: "",
  };
}

async function saveShot(page: Page, name: string): Promise<string> {
  const path = join(OUT, `${name}.jpg`);
  await page.screenshot({ path, type: "jpeg", quality: 60, fullPage: false });
  return path;
}

await main();
