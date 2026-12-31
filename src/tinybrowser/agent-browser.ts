import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import type { CvFile, SignInBrowser } from "../jobs/apply-browsers.js";
import { profileFromTask } from "../browser/fill.js";
import type { RunSnapshot } from "../types.js";
import type { Logger } from "../types.js";
import type { LiveView } from "../browser/live-view.js";
import type { LiveDesktop } from "../browser/live-desktop.js";

const execFileAsync = promisify(execFile);

interface AgentField {
  ref: string;
  role: string;
  label: string;
  required: boolean;
}

export interface AgentBrowserOptions {
  log: Logger;
  desktop: LiveDesktop;
  live: LiveView;
  publicBaseUrl: string;
  env?: NodeJS.ProcessEnv;
  binary?: string;
  /** CDP port of the very browser the filler drives, so the live page is the same page. */
  cdpPort?: number;
  /** Starts the shared Chromium before agent-browser attaches to it. */
  ensureBrowser?: () => Promise<void>;
}

/**
 * agent-browser as kngfshr's live/handoff engine. It runs a headful Chrome on the same
 * virtual desktop as the noVNC live view, opens the application and fills the fields it
 * understands, and leaves the tab in the student's hands for the captcha and final submit.
 *
 * Enabled with AGENT_BROWSER=1. It uses the project's own Chromium via
 * AGENT_BROWSER_EXECUTABLE_PATH; session names isolate each open page.
 */
export class AgentBrowserLive implements SignInBrowser {
  private readonly sessions = new Map<
    string,
    { token: string; session: string; fields: Array<{ label: string; value: string }>; image: Uint8Array | null; result: RunSnapshot | null }
  >();
  private readonly env: NodeJS.ProcessEnv;
  private readonly binary: string;
  private seq = 0;

  constructor(private readonly options: AgentBrowserOptions) {
    this.env = {
      ...(options.env ?? process.env),
      AGENT_BROWSER_EXECUTABLE_PATH: (options.env?.AGENT_BROWSER_EXECUTABLE_PATH ?? process.env.AGENT_BROWSER_EXECUTABLE_PATH ?? "/usr/bin/chromium").trim(),
    };
    const local = join(process.cwd(), "node_modules", ".bin", "agent-browser");
    this.binary = options.binary ?? (existsSync(local) ? local : "agent-browser");
  }

  async openSignIn(input: { startUrl: string }): Promise<{ sessionId: string; liveUrl: string } | null> {
    const session = this.sessionName();
    try {
      await this.attach(session);
      await this.run(session, ["open", input.startUrl], 45_000);
      const { token, url } = this.options.live.open();
      this.sessions.set(session, { token, session, fields: [], image: null, result: null });
      return { sessionId: session, liveUrl: url };
    } catch (error) {
      this.options.log.warn(`agent-browser open failed: ${messageOf(error)}`);
      return null;
    }
  }

  async openFilledHandoff(input: {
    startUrl: string;
    task: string;
    cv?: CvFile | null;
  }): Promise<{ kind: "captcha" | "ready"; sessionId: string; liveUrl: string; fields: Array<{ label: string; value: string }>; image: Uint8Array | null } | null> {
    const session = this.sessionName();
    try {
      await this.attach(session);
      await this.run(session, ["open", input.startUrl], 45_000);
      await this.run(session, ["wait", "1500"], 10_000).catch(() => undefined);
      const profile = profileFromTask(input.task);
      const fields = await this.fillKnown(session, profile);
      if (input.cv && input.cv.bytes.byteLength > 0) {
        const dir = "/tmp/kngfshr-agent-cv";
        await mkdir(dir, { recursive: true });
        const file = join(dir, `${Date.now()}-${input.cv.fileName.replace(/[^A-Za-z0-9._-]/g, "").slice(-40) || "cv.pdf"}`);
        await writeFile(file, input.cv.bytes);
        const attached = await this.attachCv(session, file);
        if (attached) fields.push({ label: "CV", value: "attached" });
      }
      const { token, url } = this.options.live.open();
      const image = await this.screenshot(session);
      this.sessions.set(session, { token, session, fields, image, result: null });
      await this.run(session, ["wait", "500"], 5_000).catch(() => undefined);
      return { kind: "captcha", sessionId: session, liveUrl: url, fields, image };
    } catch (error) {
      this.options.log.warn(`agent-browser handoff failed: ${messageOf(error)}`);
      await this.close(session);
      return null;
    }
  }

  async signInState(sessionId: string): Promise<"waiting" | "ready" | "closed"> {
    const held = this.sessions.get(sessionId);
    if (!held) return "closed";
    const url = await this.run(held.session, ["get", "url"], 10_000).catch(() => "");
    if (!url || url === "about:blank") return "waiting";
    const text = await this.run(held.session, ["get", "text", "body"], 15_000).catch(() => "");
    const snapshot = await this.run(held.session, ["snapshot", "-i", "--json"], 15_000).catch(() => "");
    if (/sign[\s-]?in|log[\s-]?in|password/i.test(text) && /password/i.test(snapshot)) return "waiting";
    return "ready";
  }

  async fillHeld(input: { sessionId: string; task: string; cv?: CvFile | null }): Promise<"filled" | "question" | "blocked" | "captcha" | "closed" | "failed"> {
    const held = this.sessions.get(input.sessionId);
    if (!held) return "closed";
    try {
      const profile = profileFromTask(input.task);
      const fields = await this.fillKnown(input.sessionId, profile);
      if (input.cv && input.cv.bytes.byteLength > 0) {
        const dir = "/tmp/kngfshr-agent-cv";
        await mkdir(dir, { recursive: true });
        const file = join(dir, `${Date.now()}-${input.cv.fileName.replace(/[^A-Za-z0-9._-]/g, "").slice(-40) || "cv.pdf"}`);
        await writeFile(file, input.cv.bytes);
        if (await this.attachCv(input.sessionId, file)) fields.push({ label: "CV", value: "attached" });
      }
      held.fields = fields;
      return "filled";
    } catch {
      return "failed";
    }
  }

  async submitHeld(sessionId: string): Promise<RunSnapshot | null> {
    const held = this.sessions.get(sessionId);
    if (!held) return null;
    try {
      const snapshot = await this.snapshot(sessionId);
      const submit = snapshot.find((field) => field.role === "button" && /^(submit|submit application|send|apply)$/i.test(field.label));
      if (!submit) return null;
      await this.run(sessionId, ["click", `@${submit.ref}`], 15_000);
      await this.run(sessionId, ["wait", "2500"], 10_000).catch(() => undefined);
      const text = await this.run(sessionId, ["get", "text", "body"], 15_000).catch(() => "");
      const submitted = /thank you|thanks|application (?:has been |was )?(?:received|submitted)|submitted successfully|successfully submitted/i.test(text);
      const result: RunSnapshot = {
        runId: sessionId,
        status: submitted ? "COMPLETED" : "FAILED",
        result: { submitted, confirmation: submitted ? "Application received." : "", notes: submitted ? "" : "No confirmation after submit.", step: submitted ? "" : "submit_unclear" },
        ...(submitted ? {} : { errorMessage: "No confirmation after submit." }),
      };
      held.result = result;
      return result;
    } catch {
      return null;
    }
  }

  async closeSignIn(sessionId: string): Promise<void> {
    const held = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    if (held) this.options.live.revoke(held.token);
    await this.close(sessionId);
  }

  async applicationRun(sessionId: string): Promise<RunSnapshot | null> {
    return this.sessions.get(sessionId)?.result ?? null;
  }

  async confirmationImage(sessionId: string): Promise<Uint8Array | null> {
    const held = this.sessions.get(sessionId);
    if (!held) return null;
    return this.screenshot(sessionId).catch(() => held.image);
  }

  pendingAsk(): null {
    return null;
  }

  liveUrl(sessionId: string): string {
    const held = this.sessions.get(sessionId);
    return held ? this.options.live.urlFor(held.token) : "";
  }

  async readPage(url: string): Promise<string | null> {
    const session = this.sessionName();
    try {
      await this.attach(session);
      await this.run(session, ["open", url], 45_000);
      const text = await this.run(session, ["get", "text", "body"], 15_000);
      return text;
    } catch {
      return null;
    } finally {
      await this.close(session);
    }
  }

  async captureApplyUrl(url: string): Promise<string | null> {
    const session = this.sessionName();
    try {
      await this.attach(session);
      await this.run(session, ["open", url], 45_000);
      const snapshot = await this.snapshot(session);
      const apply = snapshot.find((field) => (field.role === "button" || field.role === "link") && /^apply(?: now)?$/i.test(field.label));
      if (!apply) return this.run(session, ["get", "url"], 10_000).catch(() => null);
      await this.run(session, ["click", `@${apply.ref}`], 15_000);
      await this.run(session, ["wait", "1500"], 5_000).catch(() => undefined);
      const current = await this.run(session, ["get", "url"], 10_000);
      return current && current !== url ? current : null;
    } catch {
      return null;
    } finally {
      await this.close(session);
    }
  }

  private sessionName(): string {
    this.seq += 1;
    return `kngfshr-${Date.now().toString(36)}-${this.seq}`;
  }

  /** Attach this session to the very Chromium the filler drives, so the student sees the same tabs. */
  private async attach(session: string): Promise<void> {
    if (!this.options.cdpPort) throw new Error("agent-browser live view needs the shared Chromium port");
    await this.options.ensureBrowser?.();
    await this.run(session, ["connect", String(this.options.cdpPort)], 20_000);
  }

  private async run(session: string, args: string[], timeout = 30_000): Promise<string> {
    const { stdout } = await execFileAsync(this.binary, ["--session", session, ...args], {
      env: this.env,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout.toString().trim();
  }

  private async snapshot(sessionId: string): Promise<AgentField[]> {
    const raw = await this.run(sessionId, ["snapshot", "-i", "--json"], 20_000);
    return parseSnapshot(raw);
  }

  private async fillKnown(sessionId: string, profile: ReturnType<typeof profileFromTask>): Promise<Array<{ label: string; value: string }>> {
    const fields = await this.snapshot(sessionId);
    const filled: Array<{ label: string; value: string }> = [];
    const entries: Array<[RegExp, string]> = [
      [/\bfirst name\b/i, profile.name.split(/\s+/)[0] ?? ""],
      [/\b(last name|surname)\b/i, profile.name.split(/\s+/).slice(1).join(" ")],
      [/\b(full name|your name)\b/i, profile.name],
      [/\be-?mail\b/i, profile.email],
      [/\b(phone|mobile|telephone)\b/i, profile.phone],
      [/\b(school|university|college)\b/i, profile.school],
      [/\b(course|major|field of study|programme|program)\b/i, profile.field],
      [/\bgraduation year\b/i, profile.graduationYear],
      [/^(?:city|location)\b/i, profile.city],
      [/\bskills?\b/i, profile.skills],
      [/\b(linkedin|github|portfolio|website)\b/i, profile.links],
    ];
    const country = Object.entries(profile.extras).find(
      ([key, value]) => /\b(country|nationality|citizenship|residence)\b/i.test(key) && value.trim() && !/^(yes|no|other)$/i.test(value.trim()),
    );
    for (const field of fields) {
      if (field.role !== "textbox" && field.role !== "combobox") continue;
      const extra = Object.entries(profile.extras)
        .filter(([key, value]) => key.length > 1 && value.trim() && field.label.toLowerCase().includes(key.toLowerCase()))
        .sort((left, right) => right[0].length - left[0].length)[0];
      const match = entries.find(([pattern]) => pattern.test(field.label));
      const value = (extra?.[1] ?? match?.[1] ?? (country && /\bcountry\b/i.test(field.label) ? country[1] : "")).trim();
      if (!value) continue;
      const ok = await this.fillField(sessionId, field, value);
      if (ok) filled.push({ label: field.label, value });
    }
    return filled;
  }

  private async attachCv(sessionId: string, path: string): Promise<boolean> {
    const fields = await this.snapshot(sessionId);
    const attach = fields.find((field) => field.role === "button" && /attach|resume|cv/i.test(field.label));
    if (!attach) return false;
    try {
      await this.run(sessionId, ["upload", `@${attach.ref}`, path], 20_000);
      return true;
    } catch {
      return false;
    }
  }

  private async fillField(sessionId: string, field: AgentField, value: string): Promise<boolean> {
    try {
      if (field.role === "combobox") {
        // A native <select> takes select; a searchable combobox (react-select) takes typed text + Enter.
        const selected = await this.run(sessionId, ["select", `@${field.ref}`, value], 10_000).then(() => true).catch(() => false);
        if (selected) return true;
        await this.run(sessionId, ["fill", `@${field.ref}`, value], 10_000);
        await this.run(sessionId, ["press", "Enter"], 10_000);
        return true;
      }
      await this.run(sessionId, ["fill", `@${field.ref}`, value], 10_000);
      return true;
    } catch {
      return false;
    }
  }

  private async screenshot(sessionId: string): Promise<Uint8Array | null> {
    try {
      const dir = "/tmp/kngfshr-agent-shots";
      await mkdir(dir, { recursive: true });
      const path = join(dir, `${Date.now()}-${randomBytes(4).toString("hex")}.png`);
      await this.run(sessionId, ["screenshot", path], 20_000);
      return new Uint8Array(await readFile(path));
    } catch {
      return null;
    }
  }

  private async close(sessionId: string): Promise<void> {
    await this.run(sessionId, ["close"], 10_000).catch(() => undefined);
  }
}

/** Parse the `[ref=eN]` lines of agent-browser's interactive snapshot. */
export function parseSnapshot(raw: string): AgentField[] {
  const start = raw.indexOf("{");
  if (start < 0) return [];
  let data: { data?: { refs?: Record<string, { name?: string; role?: string }>; snapshot?: string } };
  try {
    data = JSON.parse(raw.slice(start));
  } catch {
    return [];
  }
  const refs = data.data?.refs ?? {};
  const lines = (data.data?.snapshot ?? "").split("\n");
  const out: AgentField[] = [];
  for (const line of lines) {
    const refMatch = /ref=(e\d+)/.exec(line);
    if (!refMatch?.[1]) continue;
    const ref = refMatch[1];
    const info = refs[ref];
    const role = info?.role ?? line.match(/^-\s*(\w+)/)?.[1] ?? "";
    const label = info?.name ?? line.match(/"([^"]*)"/)?.[1] ?? "";
    const required = /\brequired\b/.test(line) || /\*\s*$/.test(label);
    if (!label && !/button|link/i.test(role)) continue;
    out.push({ ref, role, label: label.trim(), required });
  }
  return out;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 160) : "error";
}
