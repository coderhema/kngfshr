import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import type { ApplyFiller, CvFile } from "../jobs/apply-browsers.js";
import { adaptPlaywrightPage, uploadFile, type UploadFile } from "../jobs/browser-page.js";
import { employerUrlFromPages } from "../jobs/linkedin-apply.js";
import { isImage } from "../jobs/proof.js";
import { stepFailureText } from "../jobs/apply.js";
import { fillConfirmedApplication, profileFromTask, submitFilledPage, type FieldAsk, type FillProfile, type BrowserPage } from "../browser/fill.js";
import type { Logger, RunSnapshot } from "../types.js";
import { TinyBrowserDaemon } from "./daemon.js";
import { BrowserAgent, type BrowserAgentModel } from "../agent/browser-agent.js";
import { PageDriver } from "../agent/page-driver.js";
import type { LiveView } from "../browser/live-view.js";

const NAV_TIMEOUT_MS = 30_000;

interface RunState {
  status: RunSnapshot["status"];
  result?: unknown;
  errorMessage?: string;
  image: Uint8Array | null;
}

interface HeldFill {
  page: BrowserPage;
  /** The same page, for the model-driven agent. */
  raw: Page;
  agentTried?: boolean;
  task: string;
  startUrl: string;
  extras: Record<string, string>;
  cvPath: string;
  ask: FieldAsk | null;
  opened: boolean;
}

/**
 * Fills confirmed applications in the local tinybrowser daemon over CDP.
 * Holds the form before submit so the student can confirm, exactly like the old filler.
 * https://tinybrowser.ericc.ch/
 */
export class TinyBrowserFiller implements ApplyFiller {
  private readonly runs = new Map<string, RunState>();
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly held = new Map<string, HeldFill>();
  private readonly pages = new Map<string, Page>();
  private readonly aborted = new Set<string>();
  private readonly daemon: TinyBrowserDaemon;
  private readonly readDaemon: TinyBrowserDaemon | null;
  private readonly liveTokens = new Map<string, string>();
  private browser: Browser | null = null;
  private connecting: Promise<Browser> | null = null;
  private readBrowser: Browser | null = null;
  private readConnecting: Promise<Browser> | null = null;
  private context: import("playwright-core").BrowserContext | null = null;
  private seq = 0;
  private lastFailure = "";

  constructor(
    private readonly options: {
      log: Logger;
      captchaWaitMs?: number;
      /** Concurrent filled pages. */
      sessionLimit?: number;
      daemon?: TinyBrowserDaemon;
      /** Lightweight engine for readPage/captureApplyUrl. Reads fall back to daemon when unset. */
      readDaemon?: TinyBrowserDaemon | null;
      connect?: (url: string) => Promise<Browser>;
      /** Built lazily so the chat client can be created after the filler. */
      agentModel?: () => BrowserAgentModel | null;
      openPage?: (page: Page, file: UploadFile | null) => BrowserPage;
      /** noVNC live view for the student to finish a captcha / sign in. */
      live?: { view: LiveView; publicBaseUrl: string } | null;
    },
  ) {
    this.daemon = options.daemon ?? new TinyBrowserDaemon({ log: options.log });
    this.readDaemon = options.readDaemon ?? null;
  }

  /** Tests wait until the background fill has released its page. */
  async settle(): Promise<void> {
    await Promise.all([...this.jobs.values()]);
  }

  /** Start the daemon and open the CDP connection now, so the first fill does not pay that cost. */
  async warm(): Promise<void> {
    try {
      await this.connection();
    } catch (error) {
      this.lastFailure = `tinybrowser warm-up failed (${error instanceof Error ? error.message.slice(0, 80) : "error"})`;
      this.options.log.warn(this.lastFailure);
    }
    if (this.readDaemon) {
      try {
        await this.readConnection();
      } catch (error) {
        this.options.log.warn(`blood-browser warm-up failed (${error instanceof Error ? error.message.slice(0, 80) : "error"})`);
      }
    }
  }

  holdsBeforeSubmit(): boolean {
    return true;
  }

  startFailure(): string {
    return this.lastFailure;
  }

  pendingAsk(sessionId: string): { label: string; options: string[]; kind?: FieldAsk["kind"]; multi?: boolean } | null {
    const ask = this.held.get(sessionId)?.ask ?? null;
    return ask
      ? { label: ask.label, options: ask.options, ...(ask.kind ? { kind: ask.kind } : {}), ...(ask.multi ? { multi: true } : {}) }
      : null;
  }

  async startApplication(input: { task: string; startUrl: string; cv?: CvFile | null; countryCode?: string | null }): Promise<{ taskId: string } | null> {
    const opened = await this.openPage();
    if (!opened) return null;
    this.runs.set(opened.sessionId, { status: "RUNNING", image: null });
    const job = this.drive(opened.sessionId, opened.page, input).finally(() => {
      this.jobs.delete(opened.sessionId);
    });
    this.jobs.set(opened.sessionId, job);
    return { taskId: opened.sessionId };
  }

  async applicationRun(taskId: string): Promise<RunSnapshot | null> {
    const run = this.runs.get(taskId);
    if (!run) return null;
    return {
      runId: taskId,
      status: run.status,
      ...(run.result !== undefined ? { result: run.result } : {}),
      ...(run.errorMessage ? { errorMessage: run.errorMessage } : {}),
    };
  }

  async cancelApplication(taskId: string): Promise<void> {
    this.aborted.add(taskId);
    const run = this.runs.get(taskId);
    if (run && (run.status === "RUNNING" || run.status === "PENDING" || run.status === "COMPLETED")) {
      this.runs.set(taskId, { status: "CANCELLED", image: null });
    }
    await this.dropHeld(taskId);
  }

  async submitFilled(taskId: string): Promise<RunSnapshot | null> {
    const held = this.held.get(taskId);
    if (!held) return null;
    let keep = false;
    try {
      const filled = await submitFilledPage(held.page, { profile: withExtras(profileFromTask(held.task), held.extras) });
      const ask = filled.submitted ? null : (filled.asks[0] ?? null);
      keep = ask !== null;
      if (ask) held.ask = ask;
      const snapshot: RunSnapshot = {
        runId: taskId,
        status: filled.submitted || keep ? "COMPLETED" : "FAILED",
        result: {
          submitted: filled.submitted,
          confirmation: filled.confirmation,
          notes: filled.notes,
          screenshot: "",
          step: filled.step,
          ...(filled.wall ? { blocker: filled.wall } : {}),
          ...(keep ? { asks: filled.asks } : {}),
          fields: filled.filled,
        },
        ...(filled.submitted || keep ? {} : { errorMessage: stepFailureText(filled.step || "submit", filled.notes) }),
      };
      // The post-submit page can vanish before fill.ts takes its shot; try once more while it is open.
      const image = filled.image ?? (await held.page.screenshot().catch(() => null));
      this.runs.set(taskId, { status: snapshot.status, result: snapshot.result, errorMessage: snapshot.errorMessage, image });
      this.options.log.info(`Held submit: ${filled.submitted ? "confirmed" : `stopped at ${filled.step || "submit"}`} on ${hostOf(held.page.url())}.`);
      return snapshot;
    } catch {
      const errorMessage = stepFailureText("submit", "The browser session failed.");
      this.runs.set(taskId, { status: "FAILED", errorMessage, image: null });
      this.options.log.warn("tinybrowser submit failed.");
      return { runId: taskId, status: "FAILED", errorMessage };
    } finally {
      if (!keep) await this.dropHeld(taskId);
    }
  }

  async answerHeld(input: { sessionId: string; label: string; value: string }): Promise<"filled" | "ask" | "blocked" | "closed" | "failed"> {
    const held = this.held.get(input.sessionId);
    if (!held) return "closed";
    const label = input.label.trim();
    const value = input.value.trim();
    if (!label || !value) return "failed";
    held.extras[label] = value.slice(0, 500);
    held.ask = null;
    return this.pauseFill(input.sessionId, held);
  }

  async confirmationImage(taskId: string): Promise<Uint8Array | null> {
    const image = this.runs.get(taskId)?.image ?? null;
    return image && isImage(image) ? image : null;
  }

  async readPage(url: string): Promise<string | null> {
    const opened = await this.openPage(true);
    if (!opened) return null;
    try {
      await opened.page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
      return await opened.page.content();
    } catch {
      this.options.log.warn("tinybrowser page read failed.");
      return null;
    } finally {
      await this.releasePage(opened.sessionId);
    }
  }

  /** Open a public job page and click Apply. The employer URL is the new tab or the page the click navigates to. */
  async captureApplyUrl(url: string): Promise<string | null> {
    const opened = await this.openPage(true);
    if (!opened) return null;
    try {
      const { page } = opened;
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
      const found = new Set<string>([page.url()]);
      const context = page.context();
      context.on("page", (next) => {
        const current = next.url();
        if (current) found.add(current);
      });
      const popup = page.waitForEvent("popup", { timeout: 4_000 }).catch(() => null);
      await clickPublicApply(page);
      const popped = await popup;
      if (popped) found.add(popped.url());
      await page.waitForTimeout(500).catch(() => undefined);
      found.add(page.url());
      for (const extra of context.pages()) found.add(extra.url());
      return employerUrlFromPages([...found]) || null;
    } catch {
      this.options.log.warn("tinybrowser apply click failed.");
      return null;
    } finally {
      await this.releasePage(opened.sessionId);
    }
  }

  private async drive(sessionId: string, page: Page, input: { task: string; startUrl: string; cv?: CvFile | null }): Promise<void> {
    const file = input.cv && input.cv.bytes.byteLength > 0 ? uploadFile(input.cv) : null;
    try {
      if (this.aborted.has(sessionId)) {
        this.runs.set(sessionId, { status: "CANCELLED", image: null });
        return;
      }
      const adapted = this.options.openPage ? this.options.openPage(page, file) : adaptPlaywrightPage({ contexts: () => [{ pages: () => [page] }], close: async () => undefined }, file, this.options.log);
      const held: HeldFill = {
        page: adapted,
        raw: page,
        task: input.task,
        startUrl: input.startUrl,
        extras: {},
        cvPath: file?.name ?? "",
        ask: null,
        opened: false,
      };
      this.held.set(sessionId, held);
      const outcome = await this.pauseFill(sessionId, held);
      if (this.aborted.has(sessionId)) {
        this.runs.set(sessionId, { status: "CANCELLED", image: null });
        await this.dropHeld(sessionId);
        return;
      }
      if (outcome === "filled" || outcome === "ask") return;
      await this.dropHeld(sessionId);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 140) : "error";
      if (!this.aborted.has(sessionId)) {
        this.runs.set(sessionId, {
          status: "FAILED",
          errorMessage: stepFailureText("open_page", "The browser session failed."),
          image: null,
        });
      }
      this.options.log.warn(`tinybrowser application failed: ${detail}`);
      await this.dropHeld(sessionId);
    }
  }

  /** Fill what we know, then hold the page for a question or a confirm. */
  private async pauseFill(sessionId: string, held: HeldFill): Promise<"filled" | "ask" | "blocked" | "failed"> {
    const profile = withExtras(profileFromTask(held.task), held.extras);
    const stay = held.opened;
    held.opened = true;
    let filled: Awaited<ReturnType<typeof fillConfirmedApplication>>;
    try {
      filled = await fillConfirmedApplication(held.page, {
        startUrl: held.startUrl,
        profile,
        cvPath: held.cvPath,
        captchaWaitMs: this.options.captchaWaitMs ?? 8_000,
        submit: false,
        stay,
        roleTitle: jobTitleFromTask(held.task),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 140) : "error";
      const closed = /has been closed|target closed|crash/i.test(detail);
      this.options.log.warn(`tinybrowser fill failed: ${detail}`);
      this.runs.set(sessionId, {
        status: "FAILED",
        errorMessage: stepFailureText("fill_fields", closed ? "The browser page closed, so nothing was filled." : "The browser session failed."),
        image: null,
      });
      await this.dropHeld(sessionId);
      return "failed";
    }
    // An email application has no form to hold: the note already says where to write.
    if (filled.step === "email_apply") {
      this.runs.set(sessionId, { status: "FAILED", errorMessage: filled.notes, image: filled.image });
      return "failed";
    }
    if (filled.wall === "login" || filled.wall === "account" || filled.wall === "captcha") {
      this.runs.set(sessionId, {
        status: "COMPLETED",
        result: {
          submitted: false,
          confirmation: "",
          notes: filled.notes,
          screenshot: "",
          blocker: filled.wall,
          step: filled.step,
          fields: filled.filled,
        },
        image: filled.image,
      });
      return "blocked";
    }
    if (filled.asks.length > 0) {
      held.ask = filled.asks[0] ?? null;
      this.runs.set(sessionId, {
        status: "COMPLETED",
        result: {
          submitted: false,
          ready: false,
          confirmation: "",
          notes: filled.notes,
          screenshot: "",
          step: "screening",
          asks: filled.asks,
          fields: filled.filled,
        },
        image: filled.image,
      });
      return "ask";
    }
    if (filled.readyToSubmit) {
      held.ask = null;
      this.runs.set(sessionId, {
        status: "COMPLETED",
        result: {
          submitted: false,
          ready: true,
          confirmation: filled.confirmation || "Filled. Waiting for confirm.",
          notes: "",
          screenshot: "",
          step: "confirm",
          fields: filled.filled,
        },
        image: filled.image,
      });
      return "filled";
    }
    // The deterministic filler stopped. Let the model try the same page once before giving up.
    if (this.options.agentModel && !held.agentTried) {
      held.agentTried = true;
      const model = this.options.agentModel();
      if (model) {
        const outcome = await new BrowserAgent({
          driver: new PageDriver(held.raw),
          model,
          maxSteps: 10,
          log: this.options.log,
        }).run(agentGoal(profile, held.startUrl));
        this.options.log.info(`browser agent ${outcome.outcome} after ${outcome.steps} steps.`);
        if (outcome.outcome === "done") return this.pauseFill(sessionId, held);
      }
    }
    this.runs.set(sessionId, {
      status: "FAILED",
      errorMessage: stepFailureText(filled.step || "fill_fields", filled.notes || "The form could not be filled."),
      image: filled.image,
    });
    return "failed";
  }

  private async dropHeld(sessionId: string): Promise<void> {
    this.held.delete(sessionId);
    await this.releasePage(sessionId);
  }

  private async connection(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    if (!this.connecting) {
      this.connecting = (async () => {
        const url = await this.daemon.ensure();
        const browser = await (this.options.connect ?? ((target: string) => chromium.connectOverCDP(target)))(url);
        this.browser = browser;
        return browser;
      })().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  /** Context the fill pages open into: the default, or a fresh proxied context when TINYBROWSER_PROXY is set. */
  private async applyContext(browser: Browser): Promise<BrowserContext | null> {
    const proxy = proxyFromEnv();
    if (!proxy) return browser.contexts()[0] ?? null;
    if (this.context && this.context.browser() !== browser) this.context = null;
    if (!this.context) {
      this.context = await browser.newContext({ proxy, ignoreHTTPSErrors: insecureFromEnv() });
    }
    return this.context;
  }

  private async readConnection(): Promise<Browser> {
    if (this.readBrowser?.isConnected()) return this.readBrowser;
    if (!this.readConnecting) {
      this.readConnecting = (async () => {
        if (!this.readDaemon) throw new Error("no read browser configured");
        const url = await this.readDaemon.ensure();
        const browser = await (this.options.connect ?? ((target: string) => chromium.connectOverCDP(target)))(url);
        this.readBrowser = browser;
        return browser;
      })().finally(() => {
        this.readConnecting = null;
      });
    }
    return this.readConnecting;
  }

  /** @param wantRead open a page in the optional read engine instead of the fill engine. */
  private async openPage(wantRead = false): Promise<{ sessionId: string; page: Page } | null> {
    this.lastFailure = "";
    if (this.pages.size >= (this.options.sessionLimit ?? 2)) {
      this.lastFailure = "tinybrowser pages are all in use";
      return null;
    }
    // A dropped CDP connection is the usual failure: drop it and connect once more.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const useRead = wantRead && this.readDaemon !== null;
      try {
        const browser = await (useRead ? this.readConnection() : this.connection());
        const context = await this.applyContext(browser);
        if (!context) throw new Error(useRead ? "blood-browser has no context" : "tinybrowser has no context");
        const page = await context.newPage();
        this.seq += 1;
        const sessionId = `${useRead ? "read" : "tinybrowser"}:${this.seq}`;
        this.pages.set(sessionId, page);
        return { sessionId, page };
      } catch (error) {
        if (useRead) {
          // The read engine is optional: drop it and fall back to the fill engine once.
          this.readBrowser = null;
          this.options.log.info("blood-browser page failed; falling back to the fill browser.");
          wantRead = false;
          continue;
        }
        this.browser = null;
        if (attempt === 0) {
          this.options.log.info("tinybrowser connection failed; reconnecting once.");
          continue;
        }
        const message = error instanceof Error ? error.message.slice(0, 80) : "error";
        this.lastFailure = `tinybrowser failed to open a page (${message})`;
        this.options.log.warn(this.lastFailure);
        return null;
      }
    }
    return null;
  }

  private async releasePage(sessionId: string): Promise<void> {
    const page = this.pages.get(sessionId);
    this.pages.delete(sessionId);
    if (!page) return;
    await page.close().catch(() => undefined);
  }

  /** Open the page a student will finish (sign-in or captcha) in the same browser the bot drives. */
  async openSignIn(input: { startUrl: string }): Promise<{ sessionId: string; liveUrl: string } | null> {
    const opened = await this.openPage();
    if (!opened) return null;
    try {
      await opened.page.goto(input.startUrl, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
      await opened.page.bringToFront().catch(() => undefined);
      const liveUrl = this.liveUrlFor(opened.sessionId);
      if (!liveUrl) {
        await this.releasePage(opened.sessionId);
        return null;
      }
      return { sessionId: opened.sessionId, liveUrl };
    } catch (error) {
      await this.releasePage(opened.sessionId);
      this.options.log.warn(`live sign-in open failed: ${error instanceof Error ? error.message.slice(0, 100) : "error"}`);
      return null;
    }
  }

  async signInState(sessionId: string): Promise<"waiting" | "ready" | "closed"> {
    const page = this.pages.get(sessionId);
    if (!page || page.isClosed()) return "closed";
    const url = page.url();
    if (!url || url === "about:blank") return "waiting";
    const text = await page.locator("body").innerText({ timeout: 5_000 }).catch(() => "");
    const passwordFields = await page.locator("input[type=password]").count().catch(() => 0);
    if (/sign[\s-]?in|log[\s-]?in|password/i.test(text) && passwordFields > 0) {
      return "waiting";
    }
    return "ready";
  }

  async fillHeld(input: { sessionId: string; task: string; cv?: CvFile | null }): Promise<"filled" | "question" | "blocked" | "captcha" | "closed" | "failed"> {
    const page = this.pages.get(input.sessionId);
    if (!page) return "closed";
    const file = input.cv && input.cv.bytes.byteLength > 0 ? uploadFile(input.cv) : null;
    const adapted = this.options.openPage ? this.options.openPage(page, file) : adaptPlaywrightPage({ contexts: () => [{ pages: () => [page] }], close: async () => undefined }, file, this.options.log);
    try {
      const filled = await fillConfirmedApplication(adapted, {
        startUrl: page.url(),
        profile: profileFromTask(input.task),
        cvPath: file?.name ?? "",
        captchaWaitMs: this.options.captchaWaitMs ?? 8_000,
        submit: false,
        stay: true,
      });
      if (filled.wall === "captcha") return "captcha";
      if (filled.wall) return "blocked";
      if (filled.asks.length > 0) return "question";
      return "filled";
    } catch {
      return "failed";
    }
  }

  /** Fill the page first, then hand the same live session to the student for the captcha. */
  async openFilledHandoff(input: {
    startUrl: string;
    task: string;
    cv?: CvFile | null;
  }): Promise<{ kind: "captcha" | "ready"; sessionId: string; liveUrl: string; fields: Array<{ label: string; value: string }>; image: Uint8Array | null } | null> {
    const opened = await this.openPage();
    if (!opened) return null;
    try {
      const file = input.cv && input.cv.bytes.byteLength > 0 ? uploadFile(input.cv) : null;
      const adapted = this.options.openPage ? this.options.openPage(opened.page, file) : adaptPlaywrightPage({ contexts: () => [{ pages: () => [opened.page] }], close: async () => undefined }, file, this.options.log);
      const filled = await fillConfirmedApplication(adapted, {
        startUrl: input.startUrl,
        profile: profileFromTask(input.task),
        cvPath: file?.name ?? "",
        captchaWaitMs: this.options.captchaWaitMs ?? 8_000,
        submit: false,
        stay: false,
        roleTitle: jobTitleFromTask(input.task),
      });
      await opened.page.bringToFront().catch(() => undefined);
      const liveUrl = this.liveUrlFor(opened.sessionId);
      if (!liveUrl) {
        await this.releasePage(opened.sessionId);
        return null;
      }
      return {
        kind: filled.wall === "captcha" ? "captcha" : "ready",
        sessionId: opened.sessionId,
        liveUrl,
        fields: filled.filled,
        image: filled.image,
      };
    } catch (error) {
      await this.releasePage(opened.sessionId);
      this.options.log.warn(`live handoff fill failed: ${error instanceof Error ? error.message.slice(0, 100) : "error"}`);
      return null;
    }
  }

  async submitHeld(sessionId: string): Promise<RunSnapshot | null> {
    const page = this.pages.get(sessionId);
    if (!page) return null;
    const adapted = this.options.openPage ? this.options.openPage(page, null) : adaptPlaywrightPage({ contexts: () => [{ pages: () => [page] }], close: async () => undefined }, null, this.options.log);
    const filled = await submitFilledPage(adapted, { captchaWaitMs: this.options.captchaWaitMs ?? 8_000 });
    const snapshot: RunSnapshot = {
      runId: sessionId,
      status: filled.submitted ? "COMPLETED" : "FAILED",
      result: { submitted: filled.submitted, confirmation: filled.confirmation, notes: filled.notes, step: filled.step },
      ...(filled.submitted ? {} : { errorMessage: filled.notes }),
    };
    await this.releasePage(sessionId);
    return snapshot;
  }

  async closeSignIn(sessionId: string): Promise<void> {
    await this.releasePage(sessionId);
  }

  liveUrl(sessionId: string): string {
    const token = this.liveTokens.get(sessionId);
    return token ? (this.options.live?.view.urlFor(token) ?? "") : "";
  }

  /** A live noVNC link to the exact page this session filled, for the confirm message. */
  livePageUrl(sessionId: string): string {
    if (!this.options.live) return "";
    const bare = sessionId.replace(/^(?:st|hf|hq):/, "");
    const page = this.pages.get(sessionId) ?? this.pages.get(bare);
    if (!page) return "";
    let token = this.liveTokens.get(bare);
    if (!token) {
      token = this.options.live.view.open().token;
      this.liveTokens.set(bare, token);
    }
    page.bringToFront().catch(() => undefined);
    return this.options.live.view.urlFor(token);
  }

  private liveUrlFor(sessionId: string): string {
    if (!this.options.live) return "";
    const { token, url } = this.options.live.view.open();
    this.liveTokens.set(sessionId, token);
    return url;
  }
}

async function clickPublicApply(page: Page): Promise<void> {
  const buttons = page.locator("button, a");
  const count = await buttons.count();
  for (let index = 0; index < Math.min(count, 40); index += 1) {
    const item = buttons.nth(index);
    const name = ((await item.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (!/^apply(?: now)?$/i.test(name)) continue;
    await item.click();
    return;
  }
}

/** Playwright proxy options from TINYBROWSER_PROXY (http://user:pass@host:port). Null when unset. */
function proxyFromEnv(): { server: string; username?: string; password?: string } | null {
  const raw = (process.env.TINYBROWSER_PROXY ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!url.hostname || !url.port) return null;
    return {
      server: `${url.protocol}//${url.hostname}:${url.port}`,
      ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    };
  } catch {
    return null;
  }
}

function insecureFromEnv(): boolean {
  return (process.env.TINYBROWSER_INSECURE ?? "").trim() === "1";
}

/** The job title line from an application goal. Empty when the goal has none. */
export function jobTitleFromTask(task: string): string {
  return task.match(/^Job title:[ \t]*(.+)$/m)?.[1]?.trim() ?? "";
}

/** The goal for the model-driven fallback: where the form is and the facts it may use. */
export function agentGoal(profile: FillProfile, startUrl: string): string {
  const entries: Array<[string, string]> = [
    ["Full name", profile.name],
    ["Email", profile.email],
    ["Phone", profile.phone],
    ["School", profile.school],
    ["Course", profile.field],
    ["Level", profile.level],
    ["Graduation year", profile.graduationYear],
    ["Location", profile.city],
    ["Links", profile.links],
    ["Skills", profile.skills],
    ...Object.entries(profile.extras),
  ];
  const details = entries
    .map(([label, value]) => [label.trim(), value.trim()] as const)
    .filter(([label, value]) => label.length > 0 && value.length > 0)
    .map(([label, value]) => `- ${label}: ${value.slice(0, 300)}`);
  return [
    `Fill the application form at ${startUrl} as far as possible. Never submit.`,
    ...(details.length > 0 ? ["Student details (use only these; do not invent):", ...details] : []),
  ].join("\n");
}

function withExtras(profile: FillProfile, extras: Record<string, string>): FillProfile {
  return { ...profile, extras: { ...profile.extras, ...extras } };
}

/** Host only, for logs: never a path or query that could carry a student's details. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "unknown host";
  }
}
