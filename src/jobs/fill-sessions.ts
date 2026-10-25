import { chromium } from "playwright-core";

import type { CdpBrowser } from "./browser-page.js";
import type { Logger } from "../types.js";

/** A browser the form filler drives when TinyFish cannot open one. */
export interface FillSession {
  sessionId: string;
  connect(): Promise<CdpBrowser>;
}

export interface FillSessionSource {
  /** Short name for logs and the admin report, e.g. "steel". */
  readonly name: string;
  open(input: { url: string; timeoutMs: number }): Promise<FillSession | null>;
  release(sessionId: string): Promise<void>;
  /** Why the last open returned null. */
  failure(): string;
}

/** What a Steel cloud browser needs: create, release, and the CDP connect URL. */
export interface SteelSessionApi {
  create(timeoutMs: number): Promise<{ id: string }>;
  release(sessionId: string): Promise<void>;
  connectUrl(sessionId: string): string;
}

/** Steel cloud browser as a fill fallback. Same Playwright filler, different session. */
export class SteelFillSessions implements FillSessionSource {
  readonly name = "steel";
  private lastFailure = "";
  private open_ = 0;

  constructor(
    private readonly options: {
      api: SteelSessionApi;
      log: Logger;
      /** Concurrent Steel fill sessions. The hobby plan allows a few. */
      limit?: number;
      connect?: (url: string) => Promise<CdpBrowser>;
    },
  ) {}

  failure(): string {
    return this.lastFailure;
  }

  async open(input: { url: string; timeoutMs: number }): Promise<FillSession | null> {
    this.lastFailure = "";
    if (this.open_ >= (this.options.limit ?? 2)) {
      this.lastFailure = "Steel fill sessions are all in use";
      return null;
    }
    let id = "";
    try {
      id = (await this.options.api.create(input.timeoutMs)).id;
    } catch (error) {
      this.lastFailure = `Steel session create failed (${statusOf(error)})`;
      this.options.log.warn(this.lastFailure);
      return null;
    }
    if (!id) {
      this.lastFailure = "Steel session create returned no id";
      return null;
    }
    this.open_ += 1;
    const url = this.options.api.connectUrl(id);
    const connect = this.options.connect ?? ((target: string) => chromium.connectOverCDP(target));
    return { sessionId: `steel:${id}`, connect: () => connect(url) };
  }

  async release(sessionId: string): Promise<void> {
    const id = sessionId.replace(/^steel:/, "");
    this.open_ = Math.max(0, this.open_ - 1);
    try {
      await this.options.api.release(id);
    } catch {
      this.options.log.warn("Steel fill session release failed.");
    }
  }
}

/**
 * Headless Chrome inside this container. Off unless LOCAL_CHROME_PATH names a binary:
 * a Chrome process needs 150-300 MB, too much next to WhatsApp on a 512 MB instance.
 */
export class LocalChromeSessions implements FillSessionSource {
  readonly name = "local";
  private lastFailure = "";
  private readonly running = new Map<string, CdpBrowser>();
  private seq = 0;

  constructor(private readonly options: { executablePath: string; log: Logger; limit?: number }) {}

  failure(): string {
    return this.lastFailure;
  }

  async open(input: { url: string; timeoutMs: number }): Promise<FillSession | null> {
    this.lastFailure = "";
    if (this.running.size >= (this.options.limit ?? 1)) {
      this.lastFailure = "local browser is busy";
      return null;
    }
    try {
      const browser = await chromium.launch({
        executablePath: this.options.executablePath,
        args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-zygote"],
      });
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(input.url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
      this.seq += 1;
      const sessionId = `local:${this.seq}`;
      const held: CdpBrowser = { contexts: () => browser.contexts(), close: () => browser.close() };
      this.running.set(sessionId, held);
      return { sessionId, connect: async () => held };
    } catch (error) {
      this.lastFailure = `local browser failed to start (${error instanceof Error ? error.message.slice(0, 60) : "error"})`;
      this.options.log.warn(this.lastFailure);
      return null;
    }
  }

  async release(sessionId: string): Promise<void> {
    const browser = this.running.get(sessionId);
    this.running.delete(sessionId);
    await browser?.close().catch(() => undefined);
  }
}

function statusOf(error: unknown): string {
  if (error && typeof error === "object" && "status" in error && typeof (error as { status: unknown }).status === "number") {
    return `HTTP ${(error as { status: number }).status}`;
  }
  return error instanceof Error && /timeout|abort/i.test(error.message) ? "timeout" : "network error";
}
