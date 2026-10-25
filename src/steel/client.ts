import type { SteelSessionApi } from "../jobs/fill-sessions.js";
import Steel, { APIError } from "steel-sdk";

type SessionCreateParams = Steel.SessionCreateParams;
import { chromium } from "playwright-core";

import type { CvFile, SignInBrowser } from "../jobs/apply-browsers.js";
import { adaptPlaywrightPage, safeFileName, uploadMime, type CdpBrowser } from "../jobs/browser-page.js";
import { isImage } from "../jobs/proof.js";
import type { Logger, RunSnapshot } from "../types.js";
import {
  fillConfirmedApplication,
  pageWall,
  profileFromTask,
  submitFilledPage,
  type FieldAsk,
  type FilledValue,
  type FillProfile,
  type SteelPage,
} from "./fill.js";

/** Default session length. The hobby plan caps sessions at 15 minutes; set STEEL_SESSION_TIMEOUT_MS to raise it. */
export const STEEL_SESSION_TIMEOUT_MS = 900_000;
export const STEEL_INACTIVITY_TIMEOUT_MS = 300_000;
/** How long a filled captcha page stays up for the student. */
export const CAPTCHA_HOLD_MS = 10 * 60_000;

export type SteelCreateBody = SessionCreateParams & { inactivityTimeout: number };

export interface SteelSessionRecord {
  id: string;
  sessionViewerUrl?: string;
  debugUrl?: string;
  websocketUrl?: string;
}

/** The slice of steel-sdk this client uses. Tests pass a fake. */
export interface SteelGateway {
  create(body: SteelCreateBody): Promise<SteelSessionRecord>;
  release(sessionId: string): Promise<void>;
  captchaStatus(sessionId: string): Promise<unknown>;
  upload(sessionId: string, file: File): Promise<string>;
}

interface HeldSignIn {
  sessionId: string;
  browser: CdpBrowser;
  page: SteelPage;
  startUrl: string;
  task: string;
  extras: Record<string, string>;
  cvPath: string;
  ask: FieldAsk | null;
  image: Uint8Array | null;
  liveUrl: string;
  filled: FilledValue[];
}

interface RunState {
  status: RunSnapshot["status"];
  result?: unknown;
  errorMessage?: string;
  image: Uint8Array | null;
}

const ACTIVE_CAPTCHA = new Set(["detected", "solving", "validating"]);
const FAILED_CAPTCHA = new Set(["failed_to_solve", "failed_to_detect", "validation_failed"]);

/**
 * Steel cloud browser for a login wall, and for a filled page the student has to finish.
 * Sessions are created with the official SDK so the API call is not a raw fetch Cloudflare can sign as a bot.
 */
export class SteelClient implements SignInBrowser {
  private readonly runs = new Map<string, RunState>();
  private readonly held = new Map<string, HeldSignIn>();
  private blockReason = "";
  private gateway: SteelGateway | null = null;

  /** "HTTP 403" or "Cloudflare 403" when sign-in was refused. Empty when Steel was not blocked. */
  signInBlockReason(): string {
    return this.blockReason;
  }

  constructor(
    private readonly options: {
      apiKey: string;
      log: Logger;
      /** APPLY_SESSION_MINUTES, in milliseconds. The create call still uses the quickstart timeout when this is shorter. */
      timeoutMs: number;
      /** Session create timeout. Defaults to STEEL_SESSION_TIMEOUT_MS from the env, else 900000. */
      sessionTimeoutMs?: number;
      /** Send proxy and captcha solving. Defaults to STEEL_PAID from the env. */
      paid?: boolean;
      gateway?: SteelGateway;
      connect?: (websocketUrl: string) => Promise<CdpBrowser>;
      openPage?: (browser: CdpBrowser) => SteelPage;
      captchaWaitMs?: number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {}

  async applicationRun(sessionId: string): Promise<RunSnapshot | null> {
    const run = this.runs.get(sessionId);
    if (!run) return null;
    return {
      runId: sessionId,
      status: run.status,
      ...(run.result !== undefined ? { result: run.result } : {}),
      ...(run.errorMessage ? { errorMessage: run.errorMessage } : {}),
    };
  }

  async confirmationImage(sessionId: string): Promise<Uint8Array | null> {
    const live = this.held.get(sessionId)?.image ?? null;
    if (live && isImage(live)) return live;
    const image = this.runs.get(sessionId)?.image ?? null;
    return image && isImage(image) ? image : null;
  }

  filledFields(sessionId: string): FilledValue[] {
    return this.held.get(sessionId)?.filled ?? [];
  }

  liveUrl(sessionId: string): string {
    return this.held.get(sessionId)?.liveUrl ?? steelLiveUrl(sessionId, null);
  }

  async openSignIn(input: { startUrl: string }): Promise<{ sessionId: string; liveUrl: string } | null> {
    this.blockReason = "";
    const gateway = this.api();
    if (!gateway) {
      this.options.log.warn("Steel sign-in skipped: missing STEEL_API_KEY.");
      return null;
    }
    const session = await this.createSession(gateway);
    if (!session) {
      const blocked = this.blockReason;
      this.options.log.warn(blocked ? `Steel sign-in skipped: ${blocked}.` : "Steel sign-in skipped: session create error.");
      return null;
    }
    return this.attach(gateway, session, input.startUrl);
  }

  /**
   * Open a session, fill the form, and leave it up when a captcha still blocks submit.
   * A clean fill comes back as ready so the student can confirm. Login walls are released.
   */
  async openFilledHandoff(input: {
    startUrl: string;
    task: string;
    cv?: CvFile | null;
  }): Promise<{ kind: "captcha" | "ready"; sessionId: string; liveUrl: string; fields: FilledValue[]; image: Uint8Array | null } | null> {
    const gateway = this.api();
    if (!gateway) return null;
    const session = await this.createSession(gateway);
    if (!session) return null;
    const opened = await this.attach(gateway, session, input.startUrl);
    if (!opened) return null;
    const held = this.held.get(session.id);
    if (!held) return null;
    held.task = input.task;
    try {
      if (input.cv && input.cv.bytes.byteLength > 0) held.cvPath = await this.uploadCv(gateway, session.id, input.cv);
      const outcome = await this.pauseFill(held);
      if (outcome === "captcha" || outcome === "filled") {
        return {
          kind: outcome === "captcha" ? "captcha" : "ready",
          sessionId: session.id,
          liveUrl: held.liveUrl,
          fields: held.filled,
          image: held.image,
        };
      }
    } catch {
      this.options.log.warn("Steel filled handoff failed.");
    }
    await this.closeSignIn(session.id);
    return null;
  }

  async signInState(sessionId: string): Promise<"waiting" | "ready" | "closed"> {
    const held = this.held.get(sessionId);
    if (!held) return "closed";
    try {
      const text = await held.page.text();
      const url = held.page.url();
      const fields = await held.page.fields();
      const wall = pageWall(text, url, fields);
      if (!wall) return "ready";
      if (wall === "captcha") return "waiting";
      if (url !== held.startUrl && !/\b(sign[\s-]?in|log[\s-]?in|password)\b/i.test(text)) return "ready";
      return "waiting";
    } catch {
      return "closed";
    }
  }

  pendingAsk(sessionId: string): { label: string; options: string[] } | null {
    const ask = this.held.get(sessionId)?.ask ?? null;
    return ask ? { label: ask.label, options: ask.options } : null;
  }

  async fillHeld(input: { sessionId: string; task: string; cv?: CvFile | null }): Promise<"filled" | "question" | "blocked" | "captcha" | "closed" | "failed"> {
    const held = this.held.get(input.sessionId);
    if (!held) return "closed";
    held.task = input.task;
    const gateway = this.api();
    try {
      if (gateway && input.cv && input.cv.bytes.byteLength > 0) {
        held.cvPath = await this.uploadCv(gateway, input.sessionId, input.cv);
      }
      return await this.pauseFill(held);
    } catch {
      this.options.log.warn("Steel sign-in fill failed.");
      return "failed";
    }
  }

  async answerHeld(input: { sessionId: string; label: string; value: string }): Promise<"filled" | "ask" | "blocked" | "captcha" | "closed" | "failed"> {
    const held = this.held.get(input.sessionId);
    if (!held) return "closed";
    const label = input.label.trim();
    const value = input.value.trim();
    if (!label || !value) return "failed";
    held.extras[label] = value.slice(0, 500);
    held.ask = null;
    try {
      const paused = await this.pauseFill(held);
      if (paused === "question") return "ask";
      return paused;
    } catch {
      this.options.log.warn("Steel sign-in answer failed.");
      return "failed";
    }
  }

  async submitHeld(sessionId: string): Promise<RunSnapshot | null> {
    const held = this.held.get(sessionId);
    if (!held) return null;
    try {
      const filled = await submitFilledPage(held.page, {
        captchaWaitMs: this.options.captchaWaitMs ?? 8_000,
        onCaptcha: () => this.waitForCaptcha(sessionId),
      });
      const snapshot: RunSnapshot = {
        runId: sessionId,
        status: "COMPLETED",
        result: {
          submitted: filled.submitted,
          confirmation: filled.confirmation,
          notes: filled.notes,
          screenshot: "",
          ...(filled.wall ? { blocker: filled.wall } : {}),
          fields: filled.filled,
        },
      };
      this.runs.set(sessionId, { status: "COMPLETED", result: snapshot.result, image: filled.image });
      return snapshot;
    } catch {
      this.runs.set(sessionId, { status: "FAILED", errorMessage: "The browser session failed.", image: null });
      this.options.log.warn("Steel sign-in submit failed.");
      return null;
    } finally {
      await this.closeSignIn(sessionId);
    }
  }

  async closeSignIn(sessionId: string): Promise<void> {
    const held = this.held.get(sessionId);
    this.held.delete(sessionId);
    await held?.browser.close().catch(() => undefined);
    await this.release(sessionId);
  }

  private async pauseFill(held: HeldSignIn): Promise<"filled" | "question" | "blocked" | "captcha" | "failed"> {
    const filled = await fillConfirmedApplication(held.page, {
      startUrl: held.page.url(),
      profile: withExtras(profileFromTask(held.task), held.extras),
      cvPath: held.cvPath,
      captchaWaitMs: this.options.captchaWaitMs ?? 8_000,
      submit: false,
      stay: true,
      onCaptcha: () => this.waitForCaptcha(held.sessionId),
    });
    held.image = filled.image;
    held.filled = filled.filled;
    if (filled.wall === "captcha") return "captcha";
    if (filled.readyToSubmit) {
      held.ask = null;
      return "filled";
    }
    if (filled.asks.length > 0) {
      held.ask = filled.asks[0] ?? null;
      return "question";
    }
    if (filled.wall) return "blocked";
    return "failed";
  }

  private async waitForCaptcha(sessionId: string): Promise<"clear" | "blocked"> {
    const gateway = this.api();
    if (!gateway) return "blocked";
    const budget = this.options.captchaWaitMs ?? 20_000;
    const sleep = this.options.sleep ?? delay;
    const deadline = Date.now() + Math.max(0, budget);
    for (;;) {
      let pages: unknown = null;
      try {
        pages = await gateway.captchaStatus(sessionId);
      } catch {
        return "clear";
      }
      const decision = captchaPollDecision(pages);
      if (decision === "clear") return "clear";
      if (decision === "blocked") return "blocked";
      if (Date.now() >= deadline) return "blocked";
      await sleep(Math.min(1_000, Math.max(0, deadline - Date.now())));
    }
  }

  private api(): SteelGateway | null {
    if (!this.options.apiKey.trim()) return null;
    if (this.options.gateway) return this.options.gateway;
    if (!this.gateway) this.gateway = officialSteel(this.options.apiKey);
    return this.gateway;
  }

  private async createSession(gateway: SteelGateway): Promise<SteelSessionRecord | null> {
    const timeoutMs = this.options.sessionTimeoutMs ?? steelSessionTimeoutFromEnv();
    const paid = this.options.paid ?? steelPaidFromEnv();
    try {
      return await gateway.create(steelSessionBody(timeoutMs, paid));
    } catch (error) {
      this.noteCreateError(error);
      if (!paid || !paidOptionRejected(error)) return null;
      this.options.log.warn("Steel session retrying without proxy and captcha solving.");
      try {
        const plain = await gateway.create(steelSessionBody(timeoutMs, false));
        this.blockReason = "";
        return plain;
      } catch (retryError) {
        this.noteCreateError(retryError);
        return null;
      }
    }
  }

  private noteCreateError(error: unknown): void {
    const status = error instanceof APIError ? error.status : 0;
    const body = redactSteelBody(errorBody(error));
    this.options.log.warn(`Steel POST /v1/sessions failed status=${status || "network"} body=${body}`);
    if (status === 403 && cloudflareBody(body)) this.blockReason = "Cloudflare 403";
    else if (status) this.blockReason = `HTTP ${status}`;
  }

  private async attach(
    gateway: SteelGateway,
    session: SteelSessionRecord,
    startUrl: string,
  ): Promise<{ sessionId: string; liveUrl: string } | null> {
    const liveUrl = steelLiveUrl(session.id, session);
    let browser: CdpBrowser | null = null;
    try {
      browser = await this.connect(steelConnectUrl(session.id, this.options.apiKey));
      const page = (this.options.openPage ?? adaptPlaywrightPage)(browser);
      await page.goto(startUrl);
      const text = await page.text();
      if (cloudflareWall(text)) {
        this.blockReason = "Cloudflare 403";
        this.options.log.warn("Steel sign-in skipped: Cloudflare 403.");
        await browser.close().catch(() => undefined);
        await this.release(session.id);
        return null;
      }
      this.held.set(session.id, {
        sessionId: session.id,
        browser,
        page,
        startUrl,
        task: "",
        extras: {},
        cvPath: "",
        ask: null,
        image: null,
        liveUrl,
        filled: [],
      });
      return { sessionId: session.id, liveUrl };
    } catch (error) {
      await browser?.close().catch(() => undefined);
      await this.release(session.id);
      const blocked = cloudflareReason(error);
      if (blocked) {
        this.blockReason = blocked;
        this.options.log.warn(`Steel sign-in skipped: ${blocked}.`);
      } else {
        this.options.log.warn(signInSkipReason(error));
      }
      return null;
    }
  }

  private async uploadCv(gateway: SteelGateway, sessionId: string, cv: CvFile): Promise<string> {
    try {
      const file = new File([ownedBytes(cv.bytes)], safeFileName(cv.fileName, cv.mime), { type: uploadMime(cv.mime) });
      const path = await gateway.upload(sessionId, file);
      return path.trim();
    } catch {
      this.options.log.info("Steel CV upload skipped.");
      return "";
    }
  }

  private async release(sessionId: string): Promise<void> {
    if (!sessionId) return;
    const gateway = this.api();
    if (!gateway) return;
    try {
      await gateway.release(sessionId);
    } catch {
      this.options.log.warn("Steel session release failed.");
    }
  }

  private async connect(websocketUrl: string): Promise<CdpBrowser> {
    if (this.options.connect) return this.options.connect(websocketUrl);
    return chromium.connectOverCDP(websocketUrl);
  }
}

/** STEEL_SESSION_TIMEOUT_MS, in ms. Falls back to 900000 when unset or invalid. */
export function steelSessionTimeoutFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number((env.STEEL_SESSION_TIMEOUT_MS ?? "").trim());
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : STEEL_SESSION_TIMEOUT_MS;
}

/** STEEL_PAID turns on proxy and captcha solving. Unset, empty, 0, false, or no means off. */
export function steelPaidFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = (env.STEEL_PAID ?? "").trim().toLowerCase();
  return value !== "" && !["0", "false", "no", "off"].includes(value);
}

/** Quickstart session body. Paid proxy and captcha solving are omitted on the free-plan retry. */
export function steelSessionBody(timeoutMs: number, paid: boolean): SteelCreateBody {
  const body: SteelCreateBody = {
    timeout: Math.max(15_000, timeoutMs),
    inactivityTimeout: STEEL_INACTIVITY_TIMEOUT_MS,
    debugConfig: { interactive: true },
    stealthConfig: { humanizeInteractions: true },
  };
  if (!paid) return body;
  return { ...body, useProxy: true, solveCaptcha: true };
}

export function captchaPollDecision(payload: unknown): "wait" | "clear" | "blocked" {
  const pages = Array.isArray(payload) ? payload : [];
  let active = false;
  let failed = false;
  for (const page of pages) {
    if (!page || typeof page !== "object") continue;
    const record = page as { isSolvingCaptcha?: unknown; tasks?: unknown };
    if (record.isSolvingCaptcha === true) active = true;
    const tasks = Array.isArray(record.tasks) ? record.tasks : [];
    for (const task of tasks) {
      if (!task || typeof task !== "object") continue;
      const status = "status" in task && typeof task.status === "string" ? task.status : "";
      if (ACTIVE_CAPTCHA.has(status)) active = true;
      if (FAILED_CAPTCHA.has(status)) failed = true;
    }
  }
  if (active) return "wait";
  if (failed) return "blocked";
  return "clear";
}

/** A 402 or 403 that is not Cloudflare means the plan rejected proxy or captcha solving. */
export function paidOptionRejected(error: unknown): boolean {
  if (!(error instanceof APIError)) return false;
  if (error.status !== 402 && error.status !== 403) return false;
  return !cloudflareBody(errorBody(error));
}

export function redactSteelBody(value: string): string {
  return value
    .replace(/steel[_-]?api[_-]?key["']?\s*[:=]\s*["']?[^\s"',}]+/gi, "steel-api-key=[redacted]")
    .replace(/\b(bearer\s+)\S+/gi, "$1[redacted]")
    .replace(/\b(sk-|csk_|nvapi-|apikey_|gsk_)[a-z0-9._-]+/gi, "[redacted]")
    .replace(/apiKey=[^&\s]+/gi, "apiKey=[redacted]")
    .replace(/cf-ray[:\s]+[a-z0-9-]+/gi, "cf-ray=[redacted]")
    .replace(/\bRAY-[A-Z0-9-]+/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 360);
}

/** Steel sessions for the form filler when TinyFish cannot open a browser. Paid options fall back to plain. */
export function steelFillApi(apiKey: string, options: { paid?: boolean; gateway?: SteelGateway } = {}): SteelSessionApi {
  const gateway = options.gateway ?? officialSteel(apiKey);
  const paid = options.paid ?? steelPaidFromEnv();
  return {
    async create(timeoutMs) {
      const timeout = Math.max(timeoutMs, steelSessionTimeoutFromEnv());
      try {
        return await gateway.create(steelSessionBody(timeout, paid));
      } catch (error) {
        if (!paid || !paidOptionRejected(error)) throw error;
        return gateway.create(steelSessionBody(timeout, false));
      }
    },
    release: (sessionId) => gateway.release(sessionId),
    connectUrl: (sessionId) => steelConnectUrl(sessionId, apiKey),
  };
}

function officialSteel(apiKey: string): SteelGateway {
  const client = new Steel({ steelAPIKey: apiKey });
  return {
    async create(body) {
      const session = await client.sessions.create(body as SessionCreateParams);
      return {
        id: session.id,
        sessionViewerUrl: session.sessionViewerUrl,
        debugUrl: session.debugUrl,
        websocketUrl: session.websocketUrl,
      };
    },
    async release(sessionId) {
      await client.sessions.release(sessionId);
    },
    async captchaStatus(sessionId) {
      return client.sessions.captchas.status(sessionId);
    },
    async upload(sessionId, file) {
      const uploaded = await client.sessions.files.upload(sessionId, { file });
      return uploaded.path ?? "";
    },
  };
}

function errorBody(error: unknown): string {
  if (error instanceof APIError) {
    const detail = error.error === undefined ? "" : JSON.stringify(error.error);
    return `${error.message} ${detail}`.trim();
  }
  if (error instanceof Error) return error.message;
  return "";
}

function cloudflareBody(value: string): boolean {
  return /cloudflare|cf-ray|cf-browser-verification|attention required|error 1010/i.test(value);
}

/** Shareable interactive live view. The API key and any password query never leave the process. */
export function steelLiveUrl(sessionId: string, payload: { sessionViewerUrl?: string; debugUrl?: string } | null): string {
  const raw = payload?.sessionViewerUrl?.trim() || payload?.debugUrl?.trim() || "";
  const cleaned = raw ? publicHttpUrl(raw) : "";
  if (cleaned) return withInteractive(cleaned);
  return `https://api.steel.dev/v1/sessions/debug?sessionId=${encodeURIComponent(sessionId)}&interactive=true`;
}

function publicHttpUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
  parsed.username = "";
  parsed.password = "";
  for (const key of [...parsed.searchParams.keys()]) {
    if (/api[_-]?key|password|token|secret/i.test(key)) parsed.searchParams.delete(key);
  }
  return parsed.toString();
}

function withInteractive(value: string): string {
  const parsed = new URL(value);
  parsed.searchParams.set("interactive", "true");
  return parsed.toString();
}

/** Playwright attaches with the official connect URL. The API key stays in this process. */
export function steelConnectUrl(sessionId: string, apiKey: string): string {
  return `wss://connect.steel.dev?apiKey=${encodeURIComponent(apiKey)}&sessionId=${encodeURIComponent(sessionId)}`;
}

function ownedBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}

export function steelSignInBlocked(reason: string): boolean {
  return reason === "HTTP 403" || reason === "Cloudflare 403";
}

function cloudflareWall(text: string): boolean {
  return /\b(just a moment|attention required|cf-browser-verification|cf-challenge|sorry, you have been blocked|error 1015|error 1010)\b/i.test(text);
}

function cloudflareReason(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/cloudflare|cf-ray|error 1010|attention required/i.test(message) || /\b403\b/.test(message)) return "Cloudflare 403";
  return "";
}

function signInSkipReason(error: unknown): string {
  if (isTimeoutError(error)) return "Steel sign-in skipped: timeout.";
  return "Steel sign-in skipped: session create error.";
}

function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") return true;
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  return /timeout/i.test(message);
}

function withExtras(profile: FillProfile, extras: Record<string, string>): FillProfile {
  return { ...profile, extras: { ...profile.extras, ...extras } };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
