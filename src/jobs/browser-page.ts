import type { Frame, Locator, Page } from "playwright-core";

import type { FieldKind, PageField, BrowserPage } from "../browser/fill.js";
import type { Logger } from "../types.js";

export interface CdpBrowser {
  contexts(): Array<{ pages(): Page[] }>;
  close(): Promise<void>;
}

/** A CV sent as bytes. A remote browser cannot read a local path. */
export interface UploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export function firstPage(browser: CdpBrowser): Page {
  const page = browser.contexts()[0]?.pages()[0];
  if (!page) throw new Error("Browser session has no page");
  return page;
}

/**
 * Playwright page narrowed to what the filler reads and writes.
 * With a file, upload sends its bytes. Without one, upload treats the path as a file already inside the session.
 */
export function adaptPlaywrightPage(browser: CdpBrowser, file: UploadFile | null = null, log: Logger | null = null): BrowserPage {
  const page = firstPage(browser);
  const controls = new Map<string, ControlHint>();
  return {
    async goto(url) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await settle(page);
    },
    url: () => page.url(),
    async text() {
      const body = await page.locator("body").innerText({ timeout: 5_000 }).catch(() => "");
      // DataDome (SmartRecruiters) draws its bot check inside a captcha-delivery iframe; the body alone looks empty.
      const checks = page.frames().filter((frame) => /captcha-delivery\.com|\/captcha\//i.test(frame.url()));
      const framed = await Promise.all(checks.slice(0, 2).map((frame) => frame.locator("body").innerText({ timeout: 3_000 }).catch(() => "")));
      return [body, ...framed].filter(Boolean).join("\n");
    },
    async fields() {
      const read = await readFields(page);
      rememberControls(controls, read);
      return read;
    },
    async fill(id, value) {
      const locator = await findControl(page, id, controls.get(id));
      if (!locator) return false;
      const role = await locator.getAttribute("role").catch(() => null);
      const popup = await locator.getAttribute("aria-haspopup").catch(() => null);
      try {
        const auto = await locator.getAttribute("aria-autocomplete").catch(() => null);
        if (role === "combobox" || popup === "listbox" || popup === "true" || auto === "list" || auto === "both") return await chooseCombo(page, locator, value);
        await locator.fill(value, { timeout: CONTROL_TIMEOUT_MS });
        // Read it back: only a value that is really in the box counts as filled.
        const back = await locator.inputValue({ timeout: CONTROL_TIMEOUT_MS }).catch(() => "");
        return back.trim().length > 0;
      } catch {
        return false;
      }
    },
    async comboOptions(id) {
      const locator = await findControl(page, id, controls.get(id));
      if (!locator) return null;
      const role = await locator.getAttribute("role").catch(() => null);
      const popup = await locator.getAttribute("aria-haspopup").catch(() => null);
      if (role !== "combobox" && popup !== "listbox" && popup !== "true") return null;
      return readComboOptions(page, locator);
    },
    async hasInvisibleCaptcha() {
      // reCAPTCHA v3 leaves no visible challenge: only a hidden response textarea, the badge, and
      // window.grecaptcha. Its presence is why a Submit can silently do nothing.
      return page
        .evaluate(() => {
          if (typeof (window as unknown as { grecaptcha?: unknown }).grecaptcha !== "undefined") return true;
          const hidden = document.querySelector("textarea[name='g-recaptcha-response'], input[name='g-recaptcha-response'], [id*='g-recaptcha-response']");
          if (hidden) return true;
          const badge = document.querySelector(".grecaptcha-badge, .g-recaptcha-badge, [class*='grecaptcha']");
          return badge !== null;
        })
        .catch(() => false);
    },
    async select(id, value) {
      const locator = await findControl(page, id, controls.get(id));
      if (!locator) throw new Error(`Missing field ${id}`);
      try {
        await locator.selectOption({ label: value }, { timeout: CONTROL_TIMEOUT_MS });
      } catch {
        await locator.selectOption(value, { timeout: CONTROL_TIMEOUT_MS });
      }
    },
    upload: (id, filePath) => (file ? page.locator(cssId(id)).setInputFiles(file) : uploadSessionPath(page, id, filePath)),
    async check(id) {
      const locator = await findControl(page, id, controls.get(id));
      if (!locator) throw new Error(`Missing field ${id}`);
      await locator.check({ timeout: CONTROL_TIMEOUT_MS });
    },
    click: (pattern) => clickNamed(page, pattern, log),
    findButton: (pattern) => findNamed(page, pattern),
    embeddedFormUrl: () => embeddedFormUrl(page),
    openAccordions: () => openAccordions(page),
    openRole: (title) => openRole(page, title),
    async screenshot() {
      return new Uint8Array(await page.screenshot({ type: "jpeg", quality: 60 }));
    },
    async wait(ms) {
      await page.waitForTimeout(ms);
    },
  };
}

/** Up to ~25s for a script-heavy page to render: network quiet, then a form control or an apply button visible. */
export async function settle(page: Page, budgetMs = 25_000): Promise<void> {
  const started = Date.now();
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  const left = Math.max(1_000, budgetMs - (Date.now() - started));
  const ready = page
    .locator("input:not([type=hidden]), textarea, select, button, [role=button], a[href*='apply' i]")
    .first();
  await ready.waitFor({ state: "visible", timeout: left }).catch(() => undefined);
}

export function uploadFile(cv: { bytes: Uint8Array; fileName: string; mime: string }): UploadFile {
  return { name: safeFileName(cv.fileName, cv.mime), mimeType: uploadMime(cv.mime), buffer: Buffer.from(cv.bytes) };
}

export function uploadMime(mime: string): string {
  if (mime.includes("pdf")) return "application/pdf";
  if (mime.includes("word") || mime.includes("officedocument")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (mime.startsWith("text/")) return "text/plain";
  return "application/pdf";
}

export function safeFileName(fileName: string, mime: string): string {
  const cleaned = fileName.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 40);
  if (cleaned.includes(".")) return cleaned;
  if (mime.includes("word") || mime.includes("officedocument")) return "cv.docx";
  return "cv.pdf";
}

const DENY = /\b(sign[\s-]?in|log[\s-]?in|create an account|sign[\s-]?up|register|linkedin|google|facebook)\b/i;

const WORKDAY_APPLY_ORDER = ["adventureButton", "applyButton", "applyManually", "autofillWithResume"] as const;
const WORKDAY_APPLY_WAIT_MS = 12_000;
const APPLY_SELECTOR = [
  '[data-automation-id="adventureButton"]',
  '[data-automation-id="applyButton"]',
  '[data-uxi-widget-type="adventureButton"]',
  '[data-uxi-element-id="Apply_adventureButton"]',
].join(", ");

/** Label Workday puts on an apply control. Empty when the id is not one of those buttons. */
export function workdayApplyLabel(automationId: string): string {
  switch (automationId) {
    case "adventureButton":
    case "applyButton":
      return "Apply";
    case "applyManually":
    case "autofillWithResume":
      return "Apply Manually";
    default:
      return "";
  }
}

/** First Workday apply id whose label matches, ignoring nav links that sit ahead of it. */
export function pickWorkdayApplyId(ids: readonly string[], pattern: RegExp): string {
  for (const id of WORKDAY_APPLY_ORDER) {
    if (!ids.includes(id)) continue;
    const label = workdayApplyLabel(id);
    if (!label || DENY.test(label) || !pattern.test(label)) continue;
    return id;
  }
  return "";
}

function waitsForAdventureButton(pattern: RegExp): boolean {
  if (/manually|autofill/i.test(pattern.source)) return false;
  return pattern.test("Apply");
}

function isWorkdayHost(url: string): boolean {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase().endsWith("myworkdayjobs.com");
  } catch {
    return false;
  }
}

async function clickNamed(page: Page, pattern: RegExp, log: Logger | null): Promise<boolean> {
  if (isWorkdayHost(page.url()) && waitsForAdventureButton(pattern)) {
    if (await waitForWorkdayApply(page)) {
      if (await clickWorkdayApply(page, pattern)) return true;
      if (await clickApplyText(page)) return true;
    }
    const ids = await automationIds(page);
    log?.warn(`Workday apply missing. automation ids: ${ids.join(" ") || "none"}`);
    const applyUrl = workdayApplyUrl(page.url());
    if (!applyUrl) return false;
    await page.goto(applyUrl, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
    return page.url().replace(/\/+$/, "").endsWith("/apply");
  }
  if (isWorkdayHost(page.url()) && /manually|autofill/i.test(pattern.source)) {
    const ready = await page
      .locator('[data-automation-id="applyManually"], [data-automation-id="autofillWithResume"]')
      .first()
      .waitFor({ state: "visible", timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    if (ready && (await clickWorkdayApply(page, pattern))) return true;
  }
  return clickLabeled(page, pattern);
}

async function waitForWorkdayApply(page: Page): Promise<boolean> {
  const deadline = Date.now() + WORKDAY_APPLY_WAIT_MS;
  while (Date.now() < deadline) {
    if (await page.locator(APPLY_SELECTOR).first().isVisible().catch(() => false)) return true;
    const ids = await automationIds(page);
    if (ids.includes("jobPostingPage") && !ids.some((id) => id === "adventureButton" || id === "applyButton")) return false;
    await page.waitForTimeout(250);
  }
  return page.locator(APPLY_SELECTOR).first().isVisible().catch(() => false);
}

async function clickApplyText(page: Page): Promise<boolean> {
  const named = page.getByRole("button", { name: /^apply$/i }).or(page.getByRole("link", { name: /^apply$/i }));
  const item = named.first();
  if (!(await item.isVisible().catch(() => false))) return false;
  try {
    await item.click({ timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

async function automationIds(page: Page): Promise<string[]> {
  const ids = await page
    .locator("[data-automation-id]")
    .evaluateAll((elements) =>
      elements
        .map((element) => element.getAttribute("data-automation-id") ?? "")
        .filter((id) => id.length > 0),
    )
    .catch(() => [] as string[]);
  return [...new Set(ids)].slice(0, 40);
}

function workdayApplyUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.replace(/^www\./, "").toLowerCase().endsWith("myworkdayjobs.com")) return "";
    if (!/\/job\//i.test(parsed.pathname) || /\/apply\/?$/i.test(parsed.pathname)) return "";
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${path}/apply`;
  } catch {
    return "";
  }
}

/** Workday paints Apply after the shell loads. The id is on the page once the job posting hydrates. */
async function clickWorkdayApply(page: Page, pattern: RegExp): Promise<boolean> {
  if (pattern.test("Apply") && !/manually|autofill/i.test(pattern.source)) {
    const direct = page.locator(APPLY_SELECTOR).first();
    if ((await direct.count().catch(() => 0)) > 0) {
      try {
        await direct.click({ timeout: 5_000 });
        return true;
      } catch {
        // The control is in the DOM and not clickable yet. The named ids are next.
      }
    }
  }
  for (const id of WORKDAY_APPLY_ORDER) {
    const item = page.locator(`[data-automation-id="${id}"]`).first();
    if ((await item.count()) === 0) continue;
    const label = workdayApplyLabel(id);
    if (!label || DENY.test(label) || !pattern.test(label)) continue;
    try {
      await item.click({ timeout: 5_000 });
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

async function clickLabeled(page: Page, pattern: RegExp): Promise<boolean> {
  // Main page first, then same-page iframes (embedded career widgets).
  const roots: Array<Page | Frame> = [page, ...page.frames().filter((frame) => frame !== page.mainFrame()).slice(0, 6)];
  const deadline = Date.now() + CLICK_SCAN_BUDGET_MS;
  for (const root of roots) {
    if (await clickLabeledIn(page, root, pattern, deadline)) return true;
  }
  return false;
}

const CLICK_SCAN_LIMIT = 150;
/** A rendered page can expose hundreds of controls; never spend more than this looking for one. */
const CLICK_SCAN_BUDGET_MS = 20_000;
/** Each name probe over CDP is bounded too, so one stuck control cannot eat the budget. */
const PROBE_TIMEOUT_MS = 1_500;

async function clickLabeledIn(page: Page, root: Page | Frame, pattern: RegExp, deadline = Date.now() + CLICK_SCAN_BUDGET_MS): Promise<boolean> {
  const buttons = root.locator("button, [role=button], input[type=submit], input[type=button], a, summary, [aria-expanded], [data-automation-id], [data-qa*=apply], [class*=apply-button], [id*=apply-button]");
  const count = await within(buttons.count(), PROBE_TIMEOUT_MS, 0);
  for (let index = 0; index < Math.min(count, CLICK_SCAN_LIMIT); index += 1) {
    if (Date.now() > deadline) return false;
    const item = buttons.nth(index);
    if (!(await within(item.isVisible(), PROBE_TIMEOUT_MS, false))) continue;
    const visible = (await item.innerText({ timeout: PROBE_TIMEOUT_MS }).catch(() => "")) || (await item.getAttribute("value", { timeout: PROBE_TIMEOUT_MS }).catch(() => "")) || "";
    const aria = (await item.getAttribute("aria-label", { timeout: PROBE_TIMEOUT_MS }).catch(() => "")) ?? "";
    const title = (await item.getAttribute("title", { timeout: PROBE_TIMEOUT_MS }).catch(() => "")) ?? "";
    const automation = (await item.getAttribute("data-automation-id", { timeout: PROBE_TIMEOUT_MS }).catch(() => "")) ?? "";
    const named = workdayApplyLabel(automation);
    // A shadow-DOM button (SmartRecruiters spl-button) shows its slotted text on the host, not on itself.
    const hosted = visible || aria || title || named ? "" : await within(shadowHostText(item), PROBE_TIMEOUT_MS, "");
    const name = (visible || aria || title || named || hosted).replace(/\s+/g, " ").trim();
    if (!name || name.length > 80 || DENY.test(name) || !pattern.test(name)) continue;
    // A link that opens a new tab would leave this page behind: follow it here instead.
    const href = await within(newTabHref(item), PROBE_TIMEOUT_MS, "");
    if (href) {
      const opened = await page
        .goto(href, { waitUntil: "domcontentloaded", timeout: 30_000 })
        .then(() => true)
        .catch(() => false);
      if (opened) return true;
      continue;
    }
    if (await within(item.click({ timeout: 5_000 }).then(() => true).catch(() => false), 6_000, false)) return true;
  }
  return false;
}

/** Settles with fallback when the promise is still pending after ms. */
function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

async function shadowHostText(item: Locator): Promise<string> {
  return item
    .evaluate((node) => {
      const root = node.getRootNode() as ShadowRoot;
      return root.host ? ((root.host as HTMLElement).innerText ?? "").slice(0, 100) : "";
    })
    .catch(() => "");
}

/** The first visible control named by pattern, and whether it can be clicked. Nothing is clicked. */
async function findNamed(page: Page, pattern: RegExp): Promise<"enabled" | "disabled" | null> {
  const buttons = page.locator("button, [role=button], input[type=submit], summary");
  const count = await buttons.count().catch(() => 0);
  for (let index = 0; index < Math.min(count, CLICK_SCAN_LIMIT); index += 1) {
    const item = buttons.nth(index);
    if (!(await item.isVisible().catch(() => false))) continue;
    const own = ((await item.innerText().catch(() => "")) || (await item.getAttribute("value").catch(() => "")) || (await item.getAttribute("aria-label").catch(() => "")) || "").trim();
    const name = (own || (await shadowHostText(item))).replace(/\s+/g, " ").trim();
    if (!name || DENY.test(name) || !pattern.test(name)) continue;
    return (await item.isEnabled().catch(() => false)) ? "enabled" : "disabled";
  }
  return null;
}

/** http(s) href of a link that opens in a new tab, else "". */
async function newTabHref(item: Locator): Promise<string> {
  const tag = await item.evaluate((node) => node.tagName.toLowerCase()).catch(() => "");
  if (tag !== "a") return "";
  const target = ((await item.getAttribute("target").catch(() => "")) ?? "").toLowerCase();
  if (target !== "_blank") return "";
  const href = await item.evaluate((node) => (node as HTMLAnchorElement).href).catch(() => "");
  return /^https?:\/\//i.test(href) ? href : "";
}

/** src of an iframe that holds a known applicant form (Greenhouse, Lever, Ashby, ...), else "". */
export async function embeddedFormUrl(page: Page): Promise<string> {
  const sources = await page
    .locator("iframe[src]")
    .evaluateAll((frames) => frames.map((frame) => (frame as HTMLIFrameElement).src))
    .catch(() => [] as string[]);
  return pickEmbeddedForm(sources);
}

const EMBEDDED_ATS = /^https:\/\/(?:[\w-]+\.)*(?:greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|bamboohr\.com|jobvite\.com|recruitee\.com|personio\.(?:de|com)|teamtailor\.com|breezy\.hr|jazzhr\.com|applytojob\.com)\//i;

export function pickEmbeddedForm(sources: readonly string[]): string {
  return sources.find((src) => EMBEDDED_ATS.test(src) && !/\/(?:analytics|pixel|tracking)\b/i.test(src)) ?? "";
}

const CONTROL_TIMEOUT_MS = 4_000;
const SVG_FALLBACK = /svgs not supported by this browser/gi;

/** Drop the placeholder browsers put inside inline SVGs so it never becomes the question. */
export function cleanFieldLabel(raw: string): string {
  return raw.replace(SVG_FALLBACK, " ").replace(/\s+/g, " ").trim();
}

/** One control as read from the page, before radio buttons that share a name are grouped. */
export interface PageControl {
  id: string;
  tag: string;
  type: string;
  label: string;
  group: string;
  name: string;
  required: boolean;
  options: readonly string[];
  /** File input accept attribute, e.g. ".pdf,.doc" or "image/*". */
  accept?: string;
}

interface ControlHint {
  label: string;
  name: string;
}

function rememberControls(controls: Map<string, ControlHint>, fields: readonly PageField[]): void {
  controls.clear();
  for (const field of fields) {
    controls.set(field.id, { label: field.label, name: field.name ?? "" });
    for (const [option, optionId] of Object.entries(field.optionIds ?? {})) {
      controls.set(optionId, { label: option, name: field.name ?? "" });
    }
  }
}

/** The id Playwright stored may already be gone. The label and name are still on the new node. */
async function findControl(page: Page, id: string, hint: ControlHint | undefined): Promise<Locator | null> {
  // SmartRecruiters puts the same id on a web-component host and its inner <input>; prefer the real control.
  const control = page.locator(`input${cssId(id)}, textarea${cssId(id)}, select${cssId(id)}`);
  if ((await control.count().catch(() => 0)) > 0) return control.first();
  const byId = page.locator(cssId(id));
  if ((await byId.count().catch(() => 0)) > 0) return byId.first();
  const name = hint?.name.trim() ?? "";
  const label = hint?.label.trim() ?? "";
  if (name) {
    const byName = page.locator(`[name="${escapeAttr(name)}"]`);
    const count = await byName.count().catch(() => 0);
    if (count === 1) return byName.first();
    if (count > 1 && label) {
      const named = page.getByRole("radio", { name: label, exact: true });
      if ((await named.count().catch(() => 0)) === 1) return named.first();
    }
  }
  if (!label) return null;
  const exact = page.getByLabel(label, { exact: true });
  if ((await exact.count().catch(() => 0)) === 1) return exact.first();
  const loose = page.getByLabel(label);
  if ((await loose.count().catch(() => 0)) === 1) return loose.first();
  return null;
}

function escapeAttr(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

async function readFields(page: Page): Promise<PageField[]> {
  // Keep this callback free of named helpers: tsx/esbuild wraps them in __name, which the page does not have.
  const raw = await page.locator("input, textarea, select, [role=combobox], [role=checkbox], [role=radio], [role=switch], [role=textbox], [role=spinbutton], [contenteditable=true]").evaluateAll((elements) =>
    elements.map((element, index) => {
      const node = element as HTMLInputElement;
      // A newsletter/subscribe form must never eat the profile email or its submit button.
      const form = node.closest("form");
      if (form) {
        const hay = `${form.innerText} ${form.id} ${form.getAttribute("action") ?? ""}`.toLowerCase();
        if (/subscribe|newsletter|mailing list|get updates|sign up for/.test(hay)) return null;
      }
      const id = node.id || `kngfshr-${index}`;
      if (!node.id) node.id = id;
      const fieldset = node.closest("fieldset");
      const groupNode = node.closest("[role='radiogroup'], [role='group']");
      return {
        id,
        tag: node.tagName.toLowerCase(),
        type: (
          node.getAttribute("type") ||
          (() => {
            const role = (node.getAttribute("role") || "").toLowerCase();
            if (role === "switch") return "checkbox";
            if (role === "combobox" || role === "textbox") return "text";
            if (role === "spinbutton") return "number";
            return role;
          })() ||
          node.tagName
        ).toLowerCase(),
        name: node.getAttribute("name") ?? "",
        accept: node.getAttribute("accept") ?? "",
        labelParts: [
          node.labels?.[0]?.textContent ?? "",
          (node.getAttribute("aria-labelledby") ?? "")
            .split(/\s+/)
            .map((part) => document.getElementById(part)?.textContent ?? "")
            .join(" "),
          node.getAttribute("aria-label") ?? "",
          node.parentElement?.tagName === "LABEL" ? (node.parentElement.textContent ?? "") : "",
          node.previousElementSibling?.textContent ?? "",
          // SmartRecruiters web components keep the visible label on the shadow host (spl-checkbox, spl-input).
          (((node.getRootNode() as ShadowRoot).host as HTMLElement | undefined)?.innerText ?? "").slice(0, 150),
        ],
        placeholder: node.getAttribute("placeholder") ?? "",
        groupParts: [fieldset?.querySelector("legend")?.textContent ?? "", groupNode?.getAttribute("aria-label") ?? "", (groupNode?.getAttribute("aria-labelledby") ?? "")
            .split(/\s+/)
            .map((part) => document.getElementById(part)?.textContent ?? "")
            .join(" ")],
        options: node.tagName === "SELECT" ? [...(node as unknown as HTMLSelectElement).options].map((option) => option.textContent ?? "") : [],
        nativeRequired: node.required === true,
        // A styled dropdown (BambooHR Country) keeps an invisible <select> with one blank-label option already chosen.
        prefilled:
          node.tagName === "SELECT" &&
          (node as unknown as HTMLSelectElement).value !== "" &&
          [...(node as unknown as HTMLSelectElement).options].every((option) => !(option.textContent ?? "").trim()),
        ariaRequired: node.getAttribute("aria-required") === "true" || node.closest("[aria-required='true']") !== null,
      };
    }),
  );
  return assemblePageFields(raw.filter((item) => item !== null).map((item) => controlFromRaw(item)));
}

/** What readFields pulls out of the page, before any cleanup. */
export interface RawPageControl {
  id: string;
  tag: string;
  type: string;
  name: string;
  accept: string;
  labelParts: readonly string[];
  placeholder: string;
  groupParts: readonly string[];
  options: readonly string[];
  nativeRequired: boolean;
  ariaRequired: boolean;
  /** Already answered by the page itself; never asked or overwritten. */
  prefilled?: boolean;
}

/** Strip icon fallback text and squash whitespace. Runs in Node, never inside page.evaluate. */
export function tidyPageText(value: string): string {
  return value.replace(/svgs not supported by this browser\.?/gi, " ").replace(/\s+/g, " ").trim();
}

function humanizeName(value: string): string {
  const last = value.split(/[[\].]/).filter(Boolean).pop() ?? "";
  return last.replace(/[_-]+/g, " ");
}

export function controlFromRaw(raw: RawPageControl): PageControl {
  const label =
    [...raw.labelParts, humanizeName(raw.name), raw.placeholder]
      .map((part) => tidyPageText(part))
      .find((part) => part.length > 1 && part.length < 160 && !/^select\.{0,3}$/i.test(part)) ?? "";
  const group = raw.groupParts.map((part) => tidyPageText(part)).find((part) => part.length > 1 && part.length < 160) ?? "";
  const options = raw.options
    .map((option) => tidyPageText(option))
    .filter((option) => option.length > 0)
    .slice(0, 12);
  const starred = /\*/.test(label) || /\*/.test(group) || raw.labelParts.some((part) => part.trim() === "*");
  if (raw.prefilled) {
    return { id: raw.id, type: "hidden", label, group, name: raw.name, required: false, tag: "input", options: [] };
  }
  // A checkbox with no label and no group text cannot be asked about in WhatsApp; it is noise.
  if (raw.type === "checkbox" && !label && !group) {
    return { id: raw.id, type: "hidden", label, group, name: raw.name, required: false, tag: raw.tag, options: [] };
  }
  return {
    id: raw.id,
    type: raw.type,
    label,
    group,
    name: raw.name,
    required: Boolean(label || group) && (raw.nativeRequired || raw.ariaRequired || starred),
    tag: raw.tag,
    options,
    ...(raw.accept ? { accept: raw.accept } : {}),
  };
}

/** Radios that share a name are one question. The legend is the question; each button is an option. */
export function assemblePageFields(raw: readonly PageControl[]): PageField[] {
  const seen = new Set<string>();
  const fields: PageField[] = [];
  for (const control of raw) {
    const kind = fieldKind(control.tag, control.type);
    if (kind === "checkbox" && control.name) {
      // Checkboxes sharing a name are one multi-choice question (Ashby, Greenhouse).
      const group = raw.filter((item) => fieldKind(item.tag, item.type) === "checkbox" && item.name === control.name);
      if (group.length > 1) {
        if (seen.has(`cb:${control.name}`)) continue;
        seen.add(`cb:${control.name}`);
        fields.push({ ...radioField(group), kind: "checkbox" });
        continue;
      }
    }
    if (kind !== "radio") {
      fields.push(controlField(control, kind));
      continue;
    }
    const key = control.name || control.id;
    if (seen.has(key)) continue;
    seen.add(key);
    const group = raw.filter((item) => fieldKind(item.tag, item.type) === "radio" && (item.name || item.id) === key);
    fields.push(radioField(group));
  }
  return fields;
}

function controlField(control: PageControl, kind: FieldKind): PageField {
  const label = cleanFieldLabel(control.label);
  const options = control.options.map((option) => cleanFieldLabel(option)).filter((option) => option.length > 0);
  return {
    id: control.id,
    kind,
    label,
    required: control.required && label.length > 0,
    ...(control.name ? { name: control.name } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(control.accept ? { accept: control.accept } : {}),
  };
}

function radioField(group: readonly PageControl[]): PageField {
  const first = group[0];
  if (!first) return { id: "", kind: "radio", label: "", required: false };
  const optionIds: Record<string, string> = {};
  const options: string[] = [];
  for (const control of group) {
    const option = cleanFieldLabel(control.label);
    if (!option || optionIds[option]) continue;
    options.push(option);
    optionIds[option] = control.id;
  }
  const legend = group.map((control) => cleanFieldLabel(control.group)).find((label) => label.length > 1 && !/^(yes|no)$/i.test(label));
  return {
    id: first.id,
    kind: "radio",
    label: legend || options.join(" / "),
    required: group.some((control) => control.required),
    ...(first.name ? { name: first.name } : {}),
    ...(options.length > 0 ? { options, optionIds } : {}),
  };
}

function fieldKind(tag: string, type: string): FieldKind {
  if (tag === "select") return "select";
  if (tag === "textarea") return "text";
  switch (type) {
    case "email":
      return "email";
    case "tel":
      return "tel";
    case "url":
      return "url";
    case "number":
      return "number";
    case "date":
      return "date";
    case "file":
      return "file";
    case "radio":
      return "radio";
    case "checkbox":
      return "checkbox";
    case "password":
      return "password";
    case "hidden":
    case "submit":
    case "button":
    case "reset":
    case "image":
      return "hidden";
    case "search":
    case "text":
      return "text";
    default:
      return "text";
  }
}

/** The browser stores uploads inside the session, so the input gets that path over CDP. */
async function uploadSessionPath(page: Page, id: string, filePath: string): Promise<void> {
  try {
    const cdp = await page.context().newCDPSession(page);
    const document = (await cdp.send("DOM.getDocument")) as { root?: { nodeId?: number } };
    const root = document.root?.nodeId;
    if (!root) {
      await page.locator(cssId(id)).setInputFiles(filePath);
      return;
    }
    const found = (await cdp.send("DOM.querySelector", { nodeId: root, selector: cssId(id) })) as { nodeId?: number };
    if (!found.nodeId) {
      await page.locator(cssId(id)).setInputFiles(filePath);
      return;
    }
    await cdp.send("DOM.setFileInputFiles", { files: [filePath], nodeId: found.nodeId });
  } catch {
    await page.locator(cssId(id)).setInputFiles(filePath);
  }
}

/**
 * Pick a visible combobox option. A typed value stays when the control is free text.
 * Returns false when a list opened and nothing matched, so the caller can ask.
 */
const COUNTRY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "united kingdom": ["UK"],
  "united states": ["US"],
  "united states of america": ["US"],
  "united arab emirates": ["UAE"],
};

/**
 * Open a combobox (Greenhouse react-select and similar) without typing and read its options.
 * Bounded to about 2.5 s so one stubborn dropdown cannot eat the session.
 */
async function readComboOptions(page: Page, locator: Locator): Promise<string[]> {
  const names: string[] = [];
  try {
    await locator.click({ timeout: 2_000 });
    await locator.fill("").catch(() => undefined);
    const controls = await locator.getAttribute("aria-controls").catch(() => null);
    const options = controls
      ? page.locator(`[id="${controls.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"] [role="option"]`)
      : page.locator('[role="option"], [class*="select__option"]');
    // Search-as-you-type lists (SmartRecruiters City) fetch suggestions from the server; give them a few seconds.
  await options.first().waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
    const count = Math.min(await options.count(), 60);
    for (let index = 0; index < count; index += 1) {
      const name = ((await options.nth(index).innerText({ timeout: 300 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
      if (name && !names.includes(name) && !/^no options$/i.test(name)) names.push(name);
    }
  } catch {
    // An unreadable list is treated as free text by the caller.
  } finally {
    await page.keyboard.press("Escape").catch(() => undefined);
  }
  return names;
}

async function chooseCombo(page: Page, locator: Locator, value: string): Promise<boolean> {
  if (await pickOption(page, locator, value)) return true;
  for (const alias of COUNTRY_ALIASES[value.trim().toLowerCase()] ?? []) {
    if (await pickOption(page, locator, alias)) return true;
  }
  const token = value.split(/[,(]/)[0]?.trim() ?? "";
  if (token.length >= 3 && token.toLowerCase() !== value.toLowerCase() && (await pickOption(page, locator, token))) return true;
  await locator.fill("").catch(() => undefined);
  await page.keyboard.press("Escape").catch(() => undefined);
  return false;
}

async function pickOption(page: Page, locator: Locator, value: string): Promise<boolean> {
  try {
    await locator.click({ timeout: 5_000 });
    await locator.fill("");
    await locator.pressSequentially(value, { delay: 15 });
  } catch {
    await page.keyboard.press("Escape").catch(() => undefined);
    return false;
  }
  let controls = await locator.getAttribute("aria-controls");
  let expanded = await locator.getAttribute("aria-expanded");
  const deadline = Date.now() + 1_500;
  while (!controls && expanded !== "true" && Date.now() < deadline) {
    await page.waitForTimeout(100);
    controls = await locator.getAttribute("aria-controls");
    expanded = await locator.getAttribute("aria-expanded");
  }
  const options = controls ? page.locator(`[id="${controls.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"] [role="option"]`) : page.locator('[role="option"]');
  // Search-as-you-type lists (SmartRecruiters City) fetch suggestions from the server; give them a few seconds.
  await options.first().waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  const count = await options.count();
  let best = -1;
  let bestRank = 99;
  let visible = 0;
  for (let index = 0; index < Math.min(count, 20); index += 1) {
    const item = options.nth(index);
    if (!(await item.isVisible().catch(() => false))) continue;
    visible += 1;
    const name = ((await item.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
    const rank = optionRank(name, value);
    if (rank < bestRank) {
      bestRank = rank;
      best = index;
    }
  }
  if (best >= 0 && bestRank <= 2) {
    await options.nth(best).click();
    return true;
  }
  await page.keyboard.press("Escape").catch(() => undefined);
  if (visible === 0 && !controls && expanded !== "true") return true;
  await locator.fill("").catch(() => undefined);
  return false;
}

/** Lower is a closer label. 99 means the option is a different choice. */
export function optionRank(option: string, value: string): number {
  const left = option.trim().toLowerCase();
  const right = value.trim().toLowerCase();
  if (!left || !right) return 99;
  if (left === right) return 0;
  if (left.startsWith(`${right},`) || left.startsWith(`${right} `)) return 1;
  const escaped = right.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\b${escaped}\\b`, "i").test(option)) return 2;
  return 99;
}

function cssId(id: string): string {
  return `[id="${id.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]`;
}

/** Expand the role matching the job title, then click that role's own Apply control. */
export async function openRole(page: Page, title: string): Promise<boolean> {
  const target = roleKey(title);
  if (!target) return false;
  const found = await page
    .evaluate((wanted) => {
      let best: HTMLElement | null = null;
      let bestScore = -1;
      for (const node of Array.from(document.querySelectorAll("span, a, button, div, li, p, h3, h4"))) {
        const element = node as HTMLElement;
        const text = (element.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!text || text.length > 80) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const style = getComputedStyle(element);
        if (style.visibility === "hidden" || style.display === "none") continue;
        const key = text
          .toLowerCase()
          .replace(/[^a-z0-9+#. ]/g, " ")
          .replace(/\binternships?\b/g, "intern")
          .replace(/\bengineering\b/g, "engineer")
          .replace(/\s+/g, " ")
          .trim();
        if (!key) continue;
        const wantedTokens = wanted.split(" ").filter((token) => token && token !== "intern");
        let score = -1;
        if (key === wanted) score = 1_000;
        else if (key.includes(wanted) || wanted.includes(key)) score = 500 + Math.min(key.length, wanted.length);
        else if (wantedTokens.length > 0 && wantedTokens.every((token) => key.split(" ").includes(token))) {
          const overlap = key.split(" ").filter((token) => wanted.split(" ").includes(token)).length;
          score = 200 + overlap * 10;
        }
        if (score < 0) continue;
        score -= Math.min(text.length, 60) * 0.1;
        if (score > bestScore) {
          bestScore = score;
          best = element;
        }
      }
      if (!best) return false;
      const header = (best.closest("[aria-expanded]") as HTMLElement | null) ?? best;
      if (header.getAttribute("aria-expanded") === "false") header.click();
      header.setAttribute("data-kngfshr-role", "1");
      return true;
    }, target)
    .catch(() => false);
  if (!found) return false;
  await page.waitForTimeout(500);
  return page
    .evaluate(() => {
      const header = document.querySelector("[data-kngfshr-role='1']");
      if (!header) return false;
      header.removeAttribute("data-kngfshr-role");
      for (let scope = header as HTMLElement | null; scope; scope = scope.parentElement) {
        const buttons = Array.from(scope.querySelectorAll("button, [role=button], a"));
        const button = buttons.find((item) => {
          const text = ((item as HTMLElement).innerText || item.textContent || "").replace(/\s+/g, " ").trim();
          const rect = (item as HTMLElement).getBoundingClientRect();
          return /^apply(?: now)?$/i.test(text) && rect.width > 0 && rect.height > 0;
        });
        if (button) {
          (button as HTMLElement).click();
          return true;
        }
      }
      return false;
    })
    .catch(() => false);
}

function roleKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9+#. ]/g, " ")
    .replace(/\binternships?\b/g, "intern")
    .replace(/\bengineering\b/g, "engineer")
    .replace(/\s+/g, " ")
    .trim();
}

/** Open up to four collapsed accordions that look like role or team lists. Returns how many were clicked. */
export async function openAccordions(page: Page, limit = 4): Promise<number> {
  return page
    .evaluate((max) => {
      const anchor = document.querySelector("#positions");
      if (anchor) anchor.scrollIntoView({ block: "start" });
      window.scrollBy(0, 500);
      const nodes = Array.from(document.querySelectorAll("[aria-expanded='false']"));
      let opened = 0;
      for (const node of nodes) {
        if (opened >= max) break;
        const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!/intern|engineer|software|developer|role|position|job|team|career|design|data/i.test(text)) continue;
        (node as HTMLElement).click();
        opened += 1;
      }
      return opened;
    }, limit)
    .catch(() => 0);
}
