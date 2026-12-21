import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import type { Logger } from "../types.js";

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
    const configured = (this.options.url ?? this.options.env?.TINYBROWSER_CDP_URL ?? process.env.TINYBROWSER_CDP_URL ?? "").trim();
    if (configured) return configured;
    if (this.url) return this.url;
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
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
