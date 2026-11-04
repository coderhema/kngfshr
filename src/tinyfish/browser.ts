import { chromium, type Page } from "playwright-core";

import { assertNever } from "../assert-never.js";
import type { ApplyFiller, CvFile } from "../jobs/apply-browsers.js";
import { adaptPlaywrightPage, firstPage, uploadFile, type CdpBrowser, type UploadFile } from "../jobs/browser-page.js";
import type { FillSessionSource } from "../jobs/fill-sessions.js";
import { employerUrlFromPages } from "../jobs/linkedin-apply.js";
import { isImage } from "../jobs/proof.js";
import { stepFailureText } from "../jobs/apply.js";
import { fillConfirmedApplication, profileFromTask, submitFilledPage, type FieldAsk, type FillProfile, type SteelPage } from "../steel/fill.js";
import type { Logger, RunSnapshot } from "../types.js";
import { backoffMs, BROWSER_SESSION_LIMIT, retryAfterMs, SlotGate } from "./gate.js";

const API_ORIGIN = "https://api.browser.tinyfish.ai";
/** Creating a session takes 10 to 30 seconds. */
const CREATE_TIMEOUT_MS = 60_000;
const CREATE_ATTEMPTS = 4;
const DELETE_ATTEMPTS = 3;
/** The session opens its start URL on boot. Attaching mid-navigation can land on a blank page. */
const CONNECT_SETTLE_MS = 2_000;
const READ_TIMEOUT_MS = 60_000;

export interface TinyFishBrowserSession {
  sessionId: string;
  cdpUrl: string;
  /** Set on a fallback session (Steel, local Chrome): attach through it instead of the TinyFish cdp_url. */
  connect?: () => Promise<CdpBrowser>;
}

/** After TinyFish says it is out of credits or rejects the key, skip it for this long. */
export const TINYFISH_COOLDOWN_MS = 30 * 60_000;

interface RunState {
  status: RunSnapshot["status"];
  result?: unknown;
  errorMessage?: string;
  image: Uint8Array | null;
}

interface HeldFill {
  browser: CdpBrowser;
  page: SteelPage;
  task: string;
  startUrl: string;
  extras: Record<string, string>;
  cvPath: string;
  ask: FieldAsk | null;
  opened: boolean;
}

type CreateOutcome = { kind: "ready"; session: TinyFishBrowserSession } | { kind: "retry"; waitMs: number } | { kind: "stop" };

/**
 * TinyFish Browser API. Create a session, drive it with Playwright over cdp_url, then DELETE it.
 * Fills a confirmed form when the agent run fails, and reads a slow page. Off when the API key is empty.
 * https://docs.tinyfish.ai/browser-api
 */
export class TinyFishBrowser implements ApplyFiller {
  private readonly runs = new Map<string, RunState>();
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly held = new Map<string, HeldFill>();
  private readonly aborted = new Set<string>();
  private readonly slots: SlotGate;
  private lastFailure = "";
  /** TinyFish refused for credits or key: until this time, go straight to the fallbacks. */
  private tinyfishOffUntil = 0;
  private tinyfishOffReason = "";
  private readonly foreign = new Map<string, FillSessionSource>();

  constructor(
    private readonly options: {
      apiKey: string;
      log: Logger;
      /** APPLY_SESSION_MINUTES, in milliseconds. Sent as timeout_seconds. */
      timeoutMs: number;
      fetchImpl?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
      connect?: (cdpUrl: string) => Promise<CdpBrowser>;
      openPage?: (browser: CdpBrowser, file: UploadFile | null) => SteelPage;
      captchaWaitMs?: number;
      sessionLimit?: number;
      /** Tried in order when TinyFish cannot open a browser for a form fill (credits, 4xx/5xx, timeout). */
      fallbacks?: readonly FillSessionSource[];
      now?: () => number;
    },
  ) {
    this.slots = new SlotGate(options.sessionLimit ?? BROWSER_SESSION_LIMIT);
  }

  /** Tests wait until the background fill has released its session. */
  async settle(): Promise<void> {
    await Promise.all([...this.jobs.values()]);
  }

  holdsBeforeSubmit(): boolean {
    return true;
  }

  /** Why the last session create gave up. Logged so a failed start is never silent. */
  startFailure(): string {
    return this.lastFailure;
  }

  pendingAsk(sessionId: string): { label: string; options: string[]; kind?: FieldAsk["kind"]; multi?: boolean } | null {
    const ask = this.held.get(sessionId)?.ask ?? null;
    return ask
      ? { label: ask.label, options: ask.options, ...(ask.kind ? { kind: ask.kind } : {}), ...(ask.multi ? { multi: true } : {}) }
      : null;
  }

  /** True while TinyFish is skipped after a credits or key refusal. */
  tinyfishCoolingDown(): boolean {
    return this.now() < this.tinyfishOffUntil;
  }

  async startApplication(input: {
    task: string;
    startUrl: string;
    cv?: CvFile | null;
    countryCode?: string | null;
  }): Promise<{ taskId: string } | null> {
    const session = await this.openFillSession(input);
    if (!session) return null;
    this.runs.set(session.sessionId, { status: "RUNNING", image: null });
    const job = this.drive(session, input).finally(() => {
      this.jobs.delete(session.sessionId);
    });
    this.jobs.set(session.sessionId, job);
    return { taskId: session.sessionId };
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
      // A code the site emailed, or a second page of questions after Submit: keep the page and ask the student.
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
      this.runs.set(taskId, { status: snapshot.status, result: snapshot.result, errorMessage: snapshot.errorMessage, image: filled.image });
      this.options.log.info(`Held submit: ${filled.submitted ? "confirmed" : `stopped at ${filled.step || "submit"}`} on ${hostOf(held.page.url())}.`);
      return snapshot;
    } catch {
      const errorMessage = stepFailureText("submit", "The browser session failed.");
      this.runs.set(taskId, { status: "FAILED", errorMessage, image: null });
      this.options.log.warn("TinyFish browser submit failed.");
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
    if (!this.options.apiKey.trim() || this.tinyfishCoolingDown()) return null;
    const session = await this.createSession({ url, timeoutMs: READ_TIMEOUT_MS, countryCode: null });
    if (!session) return null;
    let browser: CdpBrowser | null = null;
    try {
      browser = await this.attach(session);
      const page = firstPage(browser);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
      return await page.content();
    } catch {
      this.options.log.warn("TinyFish browser page read failed.");
      return null;
    } finally {
      await browser?.close().catch(() => undefined);
      await this.release(session.sessionId);
    }
  }

  /**
   * Open a public LinkedIn job and click Apply. The employer URL is the new tab or the page the click navigates to.
   */
  async captureApplyUrl(url: string): Promise<string | null> {
    if (!this.options.apiKey.trim() || this.tinyfishCoolingDown()) return null;
    const session = await this.createSession({ url, timeoutMs: READ_TIMEOUT_MS, countryCode: null });
    if (!session) return null;
    let browser: CdpBrowser | null = null;
    try {
      browser = await this.attach(session);
      const page = firstPage(browser);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
      const found = new Set<string>([page.url()]);
      const context = page.context();
      context.on("page", (next) => {
        const opened = next.url();
        if (opened) found.add(opened);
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
      this.options.log.warn("TinyFish browser apply click failed.");
      return null;
    } finally {
      await browser?.close().catch(() => undefined);
      await this.release(session.sessionId);
    }
  }

  private async drive(
    session: TinyFishBrowserSession,
    input: { task: string; startUrl: string; cv?: CvFile | null },
  ): Promise<void> {
    let browser: CdpBrowser | null = null;
    const file = input.cv && input.cv.bytes.byteLength > 0 ? uploadFile(input.cv) : null;
    try {
      if (this.aborted.has(session.sessionId)) {
        this.runs.set(session.sessionId, { status: "CANCELLED", image: null });
        return;
      }
      browser = await this.attach(session);
      const page = this.options.openPage ? this.options.openPage(browser, file) : adaptPlaywrightPage(browser, file, this.options.log);
      const held: HeldFill = {
        browser,
        page,
        task: input.task,
        startUrl: input.startUrl,
        extras: {},
        cvPath: file?.name ?? "",
        ask: null,
        opened: false,
      };
      this.held.set(session.sessionId, held);
      const outcome = await this.pauseFill(session.sessionId, held);
      if (this.aborted.has(session.sessionId)) {
        this.runs.set(session.sessionId, { status: "CANCELLED", image: null });
        await this.dropHeld(session.sessionId);
        return;
      }
      if (outcome === "filled" || outcome === "ask") return;
      await this.dropHeld(session.sessionId);
    } catch {
      if (!this.aborted.has(session.sessionId)) {
        this.runs.set(session.sessionId, {
          status: "FAILED",
          errorMessage: stepFailureText("open_page", "The browser session failed."),
          image: null,
        });
      }
      this.options.log.warn("TinyFish browser application failed.");
      await this.dropHeld(session.sessionId);
    }
  }

  /** Fill what we know, then hold the session for a question or a confirm. */
  private async pauseFill(sessionId: string, held: HeldFill): Promise<"filled" | "ask" | "blocked" | "failed"> {
    const profile = withExtras(profileFromTask(held.task), held.extras);
    const stay = held.opened;
    held.opened = true;
    const filled = await fillConfirmedApplication(held.page, {
      startUrl: held.startUrl,
      profile,
      cvPath: held.cvPath,
      captchaWaitMs: this.options.captchaWaitMs ?? 8_000,
      submit: false,
      stay,
    });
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
    this.runs.set(sessionId, {
      status: "FAILED",
      errorMessage: stepFailureText(filled.step || "fill_fields", filled.notes || "The form could not be filled."),
      image: filled.image,
    });
    return "failed";
  }

  private async dropHeld(sessionId: string): Promise<void> {
    const held = this.held.get(sessionId);
    this.held.delete(sessionId);
    await held?.browser.close().catch(() => undefined);
    await this.release(sessionId);
  }

  /** TinyFish first, unless it is cooling down; then each fallback in order. Reasons are kept for the log. */
  private async openFillSession(input: { startUrl: string; countryCode?: string | null }): Promise<TinyFishBrowserSession | null> {
    const reasons: string[] = [];
    this.lastFailure = "";
    if (!this.options.apiKey.trim()) {
      reasons.push("TinyFish API key is empty");
    } else if (this.tinyfishCoolingDown()) {
      reasons.push(`${this.tinyfishOffReason} (skipped for ${Math.ceil((this.tinyfishOffUntil - this.now()) / 60_000)} more min)`);
    } else {
      const session = await this.createSession({ url: input.startUrl, timeoutMs: this.options.timeoutMs, countryCode: input.countryCode ?? null });
      if (session) return session;
      reasons.push(this.lastFailure || "TinyFish browser create failed");
    }
    for (const source of this.options.fallbacks ?? []) {
      const opened = await source.open({ url: input.startUrl, timeoutMs: this.options.timeoutMs }).catch(() => null);
      if (opened) {
        this.foreign.set(opened.sessionId, source);
        this.options.log.info(`Form fill fell back to ${source.name} (${reasons.join("; ").slice(0, 160)}).`);
        return { sessionId: opened.sessionId, cdpUrl: "", connect: opened.connect };
      }
      reasons.push(`${source.name}: ${source.failure() || "no session"}`);
    }
    this.lastFailure = reasons.join("; ");
    return null;
  }

  private async createSession(input: { url: string; timeoutMs: number; countryCode: string | null }): Promise<TinyFishBrowserSession | null> {
    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
      await this.slots.acquire();
      const outcome = await this.postSession(input, attempt);
      switch (outcome.kind) {
        case "ready":
          this.slots.hold(outcome.session.sessionId);
          return outcome.session;
        case "stop":
          this.slots.abandon();
          return null;
        case "retry":
          this.slots.abandon();
          await this.sleep(outcome.waitMs);
          break;
        default:
          return assertNever(outcome);
      }
    }
    this.options.log.warn("TinyFish browser session stayed busy. Giving up.");
    this.lastFailure = `TinyFish browser stayed busy after ${CREATE_ATTEMPTS} tries (${this.lastFailure || "busy"})`;
    return null;
  }

  private async postSession(input: { url: string; timeoutMs: number; countryCode: string | null }, attempt: number): Promise<CreateOutcome> {
    const body: Record<string, unknown> = {
      url: input.url,
      timeout_seconds: timeoutSeconds(input.timeoutMs),
    };
    if (input.countryCode) body.proxy_config = { enabled: true, country_code: input.countryCode };
    try {
      const response = await this.fetch(API_ORIGIN, {
        method: "POST",
        headers: {
          "X-API-Key": this.options.apiKey,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
      });
      if (RETRY_CREATE.has(response.status)) {
        this.options.log.info(`TinyFish browser create busy status=${response.status}`);
        this.lastFailure = `HTTP ${response.status}`;
        return { kind: "retry", waitMs: retryAfterMs(response.headers.get("retry-after")) ?? backoffMs(attempt) };
      }
      if (!response.ok) {
        this.options.log.warn(`TinyFish browser create failed status=${response.status}`);
        const text = await response.text().catch(() => "");
        const credits = response.status === 402 || /INSUFFICIENT_CREDITS|insufficient credits|out of credits/i.test(text);
        const keyRejected = response.status === 401 || response.status === 403;
        this.lastFailure = `TinyFish browser create refused (HTTP ${response.status}${keyRejected && !credits ? ", key rejected" : credits ? ", out of credits" : ""})`;
        if (credits || keyRejected) {
          this.tinyfishOffUntil = this.now() + TINYFISH_COOLDOWN_MS;
          this.tinyfishOffReason = credits ? "TinyFish is out of credits" : "TinyFish rejected the API key";
        }
        return { kind: "stop" };
      }
      const record = asRecord((await response.json()) as unknown);
      const sessionId = record ? stringField(record, "session_id") : "";
      const cdpUrl = record ? stringField(record, "cdp_url") : "";
      if (!sessionId || !cdpUrl) {
        if (sessionId) await this.deleteSession(sessionId);
        this.lastFailure = "TinyFish browser create returned no session";
        return { kind: "stop" };
      }
      return { kind: "ready", session: { sessionId, cdpUrl } };
    } catch {
      this.options.log.warn("TinyFish browser create failed status=network");
      this.lastFailure = "TinyFish browser create hit a network error or timeout";
      return { kind: "stop" };
    }
  }

  private async release(sessionId: string): Promise<void> {
    if (!sessionId) return;
    const source = this.foreign.get(sessionId);
    if (source) {
      this.foreign.delete(sessionId);
      await source.release(sessionId);
      return;
    }
    this.slots.finish(sessionId);
    await this.deleteSession(sessionId);
  }

  /** DELETE is idempotent. 404 means it is already gone. 409 and 5xx did not confirm, so try again. */
  private async deleteSession(sessionId: string): Promise<void> {
    for (let attempt = 0; attempt < DELETE_ATTEMPTS; attempt += 1) {
      let waitMs = backoffMs(attempt);
      try {
        const response = await this.fetch(`${API_ORIGIN}/${encodeURIComponent(sessionId)}`, {
          method: "DELETE",
          headers: { "X-API-Key": this.options.apiKey, Accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        });
        if (response.ok || response.status === 404) return;
        if (!RETRY_DELETE.has(response.status)) {
          this.options.log.warn(`TinyFish browser delete failed status=${response.status}`);
          return;
        }
        waitMs = retryAfterMs(response.headers.get("retry-after")) ?? waitMs;
      } catch {
        this.options.log.info("TinyFish browser delete status=network");
      }
      if (attempt < DELETE_ATTEMPTS - 1) await this.sleep(waitMs);
    }
    this.options.log.warn("TinyFish browser delete was not confirmed. The inactivity timeout ends it.");
  }

  private async attach(session: TinyFishBrowserSession): Promise<CdpBrowser> {
    if (session.connect) return session.connect();
    const cdpUrl = session.cdpUrl;
    const browser = this.options.connect ? await this.options.connect(cdpUrl) : await chromium.connectOverCDP(cdpUrl);
    await this.sleep(CONNECT_SETTLE_MS);
    return browser;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private fetch(url: string, init: RequestInit): Promise<Response> {
    return (this.options.fetchImpl ?? fetch)(url, init);
  }

  private sleep(ms: number): Promise<void> {
    return (this.options.sleep ?? delay)(ms);
  }
}

const RETRY_CREATE = new Set([409, 429, 503, 504]);
const RETRY_DELETE = new Set([409, 500, 503, 504]);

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

/** Browser API inactivity timeout. The API takes 5 to 86400 seconds. */
export function timeoutSeconds(timeoutMs: number): number {
  const seconds = Math.ceil(Math.max(0, timeoutMs) / 1000);
  return Math.min(86_400, Math.max(5, seconds));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}

function withExtras(profile: FillProfile, extras: Record<string, string>): FillProfile {
  return { ...profile, extras: { ...profile.extras, ...extras } };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Host only, for logs: never a path or query that could carry a student's details. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "unknown host";
  }
}
