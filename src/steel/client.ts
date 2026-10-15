import { chromium, type Page } from "playwright-core";

import { isImage } from "../jobs/proof.js";
import type { Logger, RunSnapshot } from "../types.js";
import { fillConfirmedApplication, profileFromTask, type SteelPage } from "./fill.js";

const API_ORIGIN = "https://api.steel.dev";

export interface BrowserApplyClient {
  startApplication(input: {
    task: string;
    startUrl: string;
    cv?: { bytes: Uint8Array; fileName: string; mime: string } | null;
  }): Promise<{ taskId: string } | null>;
  applicationRun(taskId: string): Promise<RunSnapshot | null>;
  cancelApplication(taskId: string): Promise<void>;
  /** Confirmation screenshot captured in the session, when the submit was real. */
  confirmationImage?(taskId: string): Promise<Uint8Array | null>;
  /** Open a slow job page when the fast read and TinyFish both miss. */
  readPage?(url: string): Promise<string | null>;
}

interface SteelSession {
  id: string;
  websocketUrl: string;
}

interface RunState {
  status: RunSnapshot["status"];
  result?: unknown;
  errorMessage?: string;
  image: Uint8Array | null;
}

interface ConnectedBrowser {
  contexts(): Array<{ pages(): Page[] }>;
  close(): Promise<void>;
}

/**
 * Steel cloud browser. https://docs.steel.dev/integrations/playwright
 * A session is created with the apply time limit, driven with Playwright over CDP, and always released.
 * Off when STEEL_API_KEY is empty.
 */
export class SteelClient implements BrowserApplyClient {
  private readonly runs = new Map<string, RunState>();
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly aborted = new Set<string>();

  constructor(
    private readonly options: {
      apiKey: string;
      log: Logger;
      /** APPLY_SESSION_MINUTES, in milliseconds. Steel's session timeout. */
      timeoutMs: number;
      fetchImpl?: typeof fetch;
      connect?: (websocketUrl: string) => Promise<ConnectedBrowser>;
      openPage?: (browser: ConnectedBrowser) => SteelPage;
      captchaWaitMs?: number;
    },
  ) {}

  async startApplication(input: {
    task: string;
    startUrl: string;
    cv?: { bytes: Uint8Array; fileName: string; mime: string } | null;
  }): Promise<{ taskId: string } | null> {
    if (!this.options.apiKey.trim()) return null;
    const session = await this.createSession(this.options.timeoutMs);
    if (!session) return null;
    this.runs.set(session.id, { status: "RUNNING", image: null });
    const job = this.drive(session, input).finally(() => {
      this.jobs.delete(session.id);
    });
    this.jobs.set(session.id, job);
    return { taskId: session.id };
  }

  /** Tests wait until the background fill has released its session. */
  async settle(): Promise<void> {
    await Promise.all([...this.jobs.values()]);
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
    if (run && (run.status === "RUNNING" || run.status === "PENDING")) {
      this.runs.set(taskId, { status: "CANCELLED", image: null });
    }
    await this.release(taskId);
  }

  async confirmationImage(taskId: string): Promise<Uint8Array | null> {
    const image = this.runs.get(taskId)?.image ?? null;
    return image && isImage(image) ? image : null;
  }

  async readPage(url: string): Promise<string | null> {
    if (!this.options.apiKey.trim()) return null;
    const timeoutMs = Math.min(Math.max(this.options.timeoutMs, 15_000), 60_000);
    const session = await this.createSession(timeoutMs);
    if (!session) return null;
    let browser: ConnectedBrowser | null = null;
    try {
      browser = await this.connect(steelSocketUrl(session.websocketUrl, this.options.apiKey));
      const page = firstPage(browser);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
      return await page.content();
    } catch {
      this.options.log.warn("Steel page read failed.");
      return null;
    } finally {
      await browser?.close().catch(() => undefined);
      await this.release(session.id);
    }
  }

  private async drive(
    session: SteelSession,
    input: { task: string; startUrl: string; cv?: { bytes: Uint8Array; fileName: string; mime: string } | null },
  ): Promise<void> {
    let browser: ConnectedBrowser | null = null;
    try {
      if (this.aborted.has(session.id)) {
        this.runs.set(session.id, { status: "CANCELLED", image: null });
        return;
      }
      const cvPath = input.cv && input.cv.bytes.byteLength > 0 ? await this.uploadCv(session.id, input.cv) : "";
      browser = await this.connect(steelSocketUrl(session.websocketUrl, this.options.apiKey));
      const page = (this.options.openPage ?? adaptPage)(browser);
      const filled = await fillConfirmedApplication(page, {
        startUrl: input.startUrl,
        profile: profileFromTask(input.task),
        cvPath,
        captchaWaitMs: this.options.captchaWaitMs ?? 8_000,
      });
      if (this.aborted.has(session.id)) {
        this.runs.set(session.id, { status: "CANCELLED", image: null });
        return;
      }
      this.runs.set(session.id, {
        status: "COMPLETED",
        result: {
          submitted: filled.submitted,
          confirmation: filled.confirmation,
          notes: filled.notes,
          screenshot: "",
        },
        image: filled.image,
      });
    } catch {
      if (!this.aborted.has(session.id)) {
        this.runs.set(session.id, { status: "FAILED", errorMessage: "The browser session failed.", image: null });
      }
      this.options.log.warn("Steel application failed.");
    } finally {
      await browser?.close().catch(() => undefined);
      await this.release(session.id);
    }
  }

  private async createSession(timeoutMs: number): Promise<SteelSession | null> {
    const payload = await this.request("POST", "/v1/sessions", {
      timeout: Math.max(15_000, timeoutMs),
      solveCaptcha: true,
    });
    const id = typeof payload?.id === "string" ? payload.id.trim() : "";
    const websocketUrl = typeof payload?.websocketUrl === "string" ? payload.websocketUrl.trim() : "";
    if (!id || !websocketUrl) {
      if (id) await this.release(id);
      return null;
    }
    return { id, websocketUrl };
  }

  private async uploadCv(
    sessionId: string,
    cv: { bytes: Uint8Array; fileName: string; mime: string },
  ): Promise<string> {
    const fileName = safeFileName(cv.fileName, cv.mime);
    const body = new FormData();
    body.append("file", new File([ownedBytes(cv.bytes)], fileName, { type: uploadMime(cv.mime) }));
    try {
      const response = await (this.options.fetchImpl ?? fetch)(
        `${API_ORIGIN}/v1/sessions/${encodeURIComponent(sessionId)}/files`,
        { method: "POST", headers: { "steel-api-key": this.options.apiKey }, body },
      );
      if (!response.ok) {
        this.options.log.info("Steel CV upload skipped.");
        return "";
      }
      const payload = (await response.json()) as unknown;
      const record = asRecord(payload);
      const path = record && typeof record.path === "string" ? record.path.trim() : "";
      return path;
    } catch {
      this.options.log.info("Steel CV upload skipped.");
      return "";
    }
  }

  private async release(sessionId: string): Promise<void> {
    if (!sessionId) return;
    await this.request("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/release`);
  }

  private async connect(websocketUrl: string): Promise<ConnectedBrowser> {
    if (this.options.connect) return this.options.connect(websocketUrl);
    const browser = await chromium.connectOverCDP(websocketUrl);
    return browser;
  }

  private async request(method: "POST", path: string, body?: unknown): Promise<Record<string, unknown> | null> {
    try {
      const response = await (this.options.fetchImpl ?? fetch)(`${API_ORIGIN}${path}`, {
        method,
        headers: {
          "steel-api-key": this.options.apiKey,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) {
        this.options.log.warn(`Steel ${method} ${path} failed status=${response.status}`);
        return null;
      }
      if (response.status === 204) return {};
      const payload = (await response.json()) as unknown;
      return asRecord(payload) ?? {};
    } catch {
      this.options.log.warn(`Steel ${method} ${path} failed status=network`);
      return null;
    }
  }
}

/** Playwright attaches with the session websocket URL plus the API key. */
export function steelSocketUrl(websocketUrl: string, apiKey: string): string {
  if (!websocketUrl) return "";
  if (/[?&]apiKey=/.test(websocketUrl)) return websocketUrl;
  const joiner = websocketUrl.includes("?") ? "&" : "?";
  return `${websocketUrl}${joiner}apiKey=${encodeURIComponent(apiKey)}`;
}

function adaptPage(browser: ConnectedBrowser): SteelPage {
  const page = firstPage(browser);
  return {
    async goto(url) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    },
    url: () => page.url(),
    async text() {
      return page.locator("body").innerText({ timeout: 5_000 }).catch(() => "");
    },
    fields: () => readFields(page),
    async fill(id, value) {
      await page.locator(cssId(id)).fill(value);
    },
    async select(id, value) {
      await page.locator(cssId(id)).selectOption({ label: value }).catch(async () => {
        await page.locator(cssId(id)).selectOption(value);
      });
    },
    upload: (id, filePath) => uploadToPage(page, id, filePath),
    async check(id) {
      await page.locator(cssId(id)).check();
    },
    click: (pattern) => clickNamed(page, pattern),
    async screenshot() {
      return new Uint8Array(await page.screenshot({ type: "jpeg", quality: 60 }));
    },
    async wait(ms) {
      await page.waitForTimeout(ms);
    },
  };
}

function firstPage(browser: ConnectedBrowser): Page {
  const page = browser.contexts()[0]?.pages()[0];
  if (!page) throw new Error("Steel session has no page");
  return page;
}

const DENY = /\b(sign[\s-]?in|log[\s-]?in|create an account|sign[\s-]?up|register|linkedin|google|facebook)\b/i;

async function clickNamed(page: Page, pattern: RegExp): Promise<boolean> {
  const buttons = page.locator("button, input[type=submit], a");
  const count = await buttons.count();
  for (let index = 0; index < Math.min(count, 40); index += 1) {
    const item = buttons.nth(index);
    const visible = (await item.innerText().catch(() => "")) || (await item.getAttribute("value")) || "";
    const name = visible.replace(/\s+/g, " ").trim();
    if (!name || DENY.test(name) || !pattern.test(name)) continue;
    await item.click();
    return true;
  }
  return false;
}

async function readFields(page: Page): Promise<import("./fill.js").PageField[]> {
  const raw = await page.locator("input, textarea, select").evaluateAll((elements) =>
    elements.map((element, index) => {
      const node = element as HTMLInputElement;
      const id = node.id || `kngfshr-${index}`;
      if (!node.id) node.id = id;
      const type = (node.getAttribute("type") || node.tagName).toLowerCase();
      const labelText = node.labels?.[0]?.textContent ?? "";
      const label = [labelText, node.getAttribute("aria-label") ?? "", node.getAttribute("name") ?? "", node.getAttribute("placeholder") ?? ""]
        .map((part) => part.replace(/\s+/g, " ").trim())
        .find((part) => part.length > 0) ?? "";
      return { id, type, label, required: node.required === true, tag: node.tagName.toLowerCase() };
    }),
  );
  return raw.map((field) => ({ id: field.id, kind: fieldKind(field.tag, field.type), label: field.label, required: field.required }));
}

function fieldKind(tag: string, type: string): import("./fill.js").FieldKind {
  if (tag === "select") return "select";
  if (tag === "textarea") return "text";
  switch (type) {
    case "email":
    case "tel":
    case "file":
    case "password":
    case "checkbox":
    case "hidden":
      return type;
    case "submit":
    case "button":
      return "hidden";
    default:
      return "text";
  }
}

async function uploadToPage(page: Page, id: string, filePath: string): Promise<void> {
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

function cssId(id: string): string {
  return `[id="${id.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]`;
}

function uploadMime(mime: string): string {
  if (mime.includes("pdf")) return "application/pdf";
  if (mime.includes("word") || mime.includes("officedocument")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (mime.startsWith("text/")) return "text/plain";
  return "application/pdf";
}

function safeFileName(fileName: string, mime: string): string {
  const cleaned = fileName.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 40);
  if (cleaned.includes(".")) return cleaned;
  if (mime.includes("word") || mime.includes("officedocument")) return "cv.docx";
  return "cv.pdf";
}

function ownedBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}
