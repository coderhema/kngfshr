import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

import type { Logger } from "../types.js";

export interface LiveDesktopOptions {
  log: Logger;
  env?: NodeJS.ProcessEnv;
  /** X display number, such as 99. */
  display?: number;
  /** VNC port x11vnc listens on (localhost only). */
  vncPort?: number;
  /** Port websockify serves noVNC and the WebSocket bridge on (localhost only). */
  webPort?: number;
  novncDir?: string;
  width?: number;
  height?: number;
}

/**
 * A headful Linux desktop for the apply browser: Xvfb, x11vnc and websockify.
 * Everything binds to localhost; the public, authenticated entry point is the
 * app's own live-view route. Used so a student can watch and finish a form the
 * bot filled (captcha, sign-in) on the very same page.
 */
export class LiveDesktop {
  readonly display: string;
  readonly vncPort: number;
  readonly webPort: number;
  private starting: Promise<void> | null = null;
  private started = false;

  constructor(private readonly options: LiveDesktopOptions) {
    const number = options.display ?? 99;
    this.display = `:${number}`;
    this.vncPort = options.vncPort ?? 5900;
    this.webPort = options.webPort ?? 6080;
  }

  /** Start Xvfb, x11vnc and websockify once. Resolves when all ports answer. */
  async ensure(): Promise<void> {
    if (this.started) return;
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  private async start(): Promise<void> {
    const env = this.options.env ?? process.env;
    const display = this.options.display ?? 99;
    if (process.platform !== "linux") {
      // macOS/Windows local dev: use the existing window server. x11vnc is not needed.
      this.started = true;
      return;
    }
    await this.spawn("Xvfb", [this.display, "-screen", "0", `${this.options.width ?? 1280}x${this.options.height ?? 900}x24`, "-nolisten", "tcp"], env);
    await waitFor(() => existsSync(`/tmp/.X11-unix/X${display}`), 10_000, "Xvfb");
    const displayEnv = { ...env, DISPLAY: this.display };
    await this.spawn(
      "x11vnc",
      ["-display", this.display, "-localhost", "-forever", "-shared", "-nopw", "-rfbport", String(this.vncPort)],
      displayEnv,
    );
    await waitFor(() => portOpen(this.vncPort), 10_000, "x11vnc");
    await this.spawn(
      "websockify",
      ["--web", this.options.novncDir ?? "/usr/share/novnc", `127.0.0.1:${this.webPort}`, `localhost:${this.vncPort}`],
      env,
    );
    await waitFor(() => portOpen(this.webPort), 10_000, "websockify");
    this.started = true;
    this.options.log.info(`Live browser view is on display ${this.display} (VNC ${this.vncPort}, web ${this.webPort}).`);
  }

  private async spawn(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
    const child = spawn(command, args, { detached: true, stdio: "ignore", env });
    child.unref();
  }
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    import("node:net").then(({ connect }) => {
      const socket = connect({ host: "127.0.0.1", port });
      const done = (open: boolean) => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(open);
      };
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
      setTimeout(() => done(false), 500).unref?.();
    });
  });
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${what} did not start`);
}