import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import type { Logger } from "../types.js";
import type { LiveDesktop } from "../browser/live-desktop.js";

const execFileAsync = promisify(execFile);

export interface TinyBrowserDaemonOptions {
  log: Logger;
  /** CDP origin of an already running daemon, such as http://127.0.0.1:9222. */
  url?: string;
  /** tinybrowser executable. Defaults to TINYBROWSER_BIN, then node_modules/.bin. */
  command?: string;
  env?: NodeJS.ProcessEnv;
  /** Profile name, so a test run does not share the default browser profile. */
  profile?: string;
  /** Engine to start or attach. Defaults to TINYBROWSER_ENGINE, then tinybrowser. */
  engine?: "tinybrowser" | "chromium" | "blood-browser";
  /** Headful desktop for the live view (Xvfb + x11vnc + websockify). */
  live?: LiveDesktop | null;
}

/**
 * Starts the tinybrowser daemon once and remembers its loopback CDP address.
 * The daemon stays up across sessions; pages are opened and closed on top of it.
 */
export class TinyBrowserDaemon {
  private url: string | null = null;
  private starting: Promise<string> | null = null;

  constructor(private readonly options: TinyBrowserDaemonOptions) {}

  async ensure(): Promise<string> {
    const env = this.options.env ?? process.env;
    const engine = (this.options.engine ?? (env.TINYBROWSER_ENGINE ?? "").trim()).trim();
    // Each engine reuses its own already-running CDP endpoint, so a fill browser and a read
    // browser can be pointed at two different daemons.
    const cdpVar = engine === "blood-browser" ? "BLOOD_BROWSER_CDP_URL" : "TINYBROWSER_CDP_URL";
    const configured = (this.options.url ?? env[cdpVar] ?? process.env[cdpVar] ?? "").trim();
    if (configured) return configured;
    if (this.url) return this.url;
    if (!this.starting) {
      this.starting = (engine === "chromium" ? this.startChromium() : engine === "blood-browser" ? this.startBloodBrowser() : this.start()).finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  /**
   * Real Chromium is the most compatible engine: full V8, layout, and a normal
   * Chrome fingerprint. Started once per process on a loopback CDP port.
   */
  private async startChromium(): Promise<string> {
    const env = this.options.env ?? process.env;
    const port = Number((env.TINYBROWSER_PORT ?? "9222").trim()) || 9222;
    const url = `http://127.0.0.1:${port}`;
    const already = await fetch(`${url}/json/version`).then((response) => response.ok).catch(() => false);
    if (!already) {
      const command = (env.CHROMIUM_BIN ?? "chromium").trim();
      const live = this.options.live;
      if (live) await live.ensure();
      const args = [
        ...(live ? [] : ["--headless=new"]),
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--window-size=1280,900",
        // A dedicated profile: never forward to another Chromium on this display.
        `--user-data-dir=${(env.TINYBROWSER_PROFILE_DIR ?? "/tmp/kngfshr-chromium").trim() || "/tmp/kngfshr-chromium"}`,
        `--remote-debugging-port=${port}`,
        "--remote-debugging-address=127.0.0.1",
        "about:blank",
      ];
      const child = spawn(command, args, {
        detached: true,
        stdio: "ignore",
        env: live ? { ...env, DISPLAY: live.display } : env,
      });
      child.unref();
      let up = false;
      for (let attempt = 0; attempt < 50 && !up; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        up = await fetch(`${url}/json/version`).then((response) => response.ok).catch(() => false);
      }
      if (!up) throw new Error("chromium did not start");
    }
    this.url = url;
    this.options.log.info(`chromium is listening on ${url}.`);
    return url;
  }

  /**
   * Blood Browser is a lightweight Chromium-free engine, used for cheap reads (page content,
   * Apply-click capture) that do not need Chromium's full form-filling fidelity. It is optional:
   * when it cannot start, the caller falls back to the fill browser.
   */
  private async startBloodBrowser(): Promise<string> {
    const env = this.options.env ?? process.env;
    const port = Number((env.BLOOD_BROWSER_PORT ?? "9333").trim()) || 9333;
    const url = `http://127.0.0.1:${port}`;
    const already = await fetch(`${url}/json/version`).then((response) => response.ok).catch(() => false);
    if (!already) {
      const command = (env.BLOOD_BROWSER_BIN ?? "blood-browser").trim();
      const child = spawn(command, ["serve", "--cdp", `--port=${port}`], { detached: true, stdio: "ignore" });
      child.unref();
      let up = false;
      for (let attempt = 0; attempt < 50 && !up; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        up = await fetch(`${url}/json/version`).then((response) => response.ok).catch(() => false);
      }
      if (!up) throw new Error("blood-browser did not start");
    }
    this.url = url;
    this.options.log.info(`blood-browser is listening on ${url}.`);
    return url;
  }

  private async start(): Promise<string> {
    const command = this.options.command ?? binaryPath(this.options.env ?? process.env);
    const args = ["daemon", "start", "--port", "0"];
    if (this.options.profile) args.push("--profile", this.options.profile);
    const env = this.options.env ?? process.env;
    if ((env.TINYBROWSER_NO_SANDBOX ?? "").trim() === "1") args.push("--no-sandbox");
    // A coherent identity beats the default "tinybrowser" user agent on job sites.
    const identity = (env.TINYBROWSER_IDENTITY ?? "").trim();
    const userAgent = (env.TINYBROWSER_USER_AGENT ?? "").trim();
    if (userAgent) args.push("--user-agent", userAgent);
    else if (identity) args.push("--identity", identity);
    // Datacenter IPs are the strongest block signal; a residential proxy is the real fix.
    const proxy = (env.TINYBROWSER_PROXY ?? "").trim();
    if (proxy) args.push("--proxy", proxy);
    const { stdout } = await execFileAsync(command, args, { timeout: 90_000, maxBuffer: 1024 * 1024 });
    const last = stdout.trim().split("\n").filter(Boolean).at(-1) ?? "";
    let info: { host?: unknown; port?: unknown };
    try {
      info = JSON.parse(last) as { host?: unknown; port?: unknown };
    } catch {
      throw new Error("tinybrowser daemon printed no address");
    }
    if (typeof info.host !== "string" || typeof info.port !== "number") {
      throw new Error("tinybrowser daemon printed no address");
    }
    this.url = `http://${info.host}:${info.port}`;
    this.options.log.info(`tinybrowser daemon is listening on ${this.url}.`);
    return this.url;
  }
}

/** TINYBROWSER_BIN, else the npm bin beside this checkout, else the PATH lookup. */
export function binaryPath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = (env.TINYBROWSER_BIN ?? "").trim();
  if (configured) return configured;
  const local = join(process.cwd(), "node_modules", ".bin", "tinybrowser");
  return existsSync(local) ? local : "tinybrowser";
}
