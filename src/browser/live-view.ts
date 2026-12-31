import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import type { Duplex } from "node:stream";
import { randomBytes } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";

import type { Logger } from "../types.js";
import type { LiveDesktop } from "./live-desktop.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

export interface LiveViewOptions {
  log: Logger;
  desktop: LiveDesktop;
  /** Public origin the student opens, e.g. https://kngfshr.onrender.com. */
  publicBaseUrl: string;
  novncDir?: string;
  tokenTtlMs?: number;
}

/**
 * Serves the live browser the bot just used as a noVNC page, behind a random
 * short-lived token in the path. The page is the SAME headful Chromium the
 * filler drives, so the student can solve a captcha or finish a form and the
 * bot's own Playwright/CDP session sees it.
 */
export class LiveView {
  private readonly tokens = new Map<string, number>();
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly novncDir: string;

  constructor(private readonly options: LiveViewOptions) {
    this.novncDir = options.novncDir ?? "/usr/share/novnc";
  }

  /** A one-time-ish capability URL for the current desktop. */
  open(ttlMs = this.options.tokenTtlMs ?? 30 * 60_000): { token: string; url: string } {
    const token = randomBytes(18).toString("base64url");
    this.tokens.set(token, Date.now() + ttlMs);
    return { token, url: this.options.publicBaseUrl ? this.viewUrl(token) : "" };
  }

  urlFor(token: string): string {
    return this.options.publicBaseUrl ? this.viewUrl(token) : "";
  }

  revoke(token: string): void {
    this.tokens.delete(token);
  }

  private viewUrl(token: string): string {
    const base = this.options.publicBaseUrl.replace(/\/+$/, "");
    const path = `live/${token}/ws`;
    return `${base}/live/${token}/vnc.html?autoconnect=true&resize=scale&path=${encodeURIComponent(path)}`;
  }

  private valid(token: string): boolean {
    const expiry = this.tokens.get(token);
    if (!expiry) return false;
    if (Date.now() > expiry) {
      this.tokens.delete(token);
      return false;
    }
    return true;
  }

  /** Serve a noVNC static file. Returns false when the path is not a live path. */
  serve(request: IncomingMessage, response: ServerResponse, pathname: string): boolean {
    const match = pathname.match(/^\/live\/([^/]+)(?:\/(.*))?$/);
    if (!match) return false;
    const token = match[1] ?? "";
    if (!this.valid(token)) {
      response.writeHead(401, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      response.end("This live link expired. Ask the bot for a new one.\n");
      return true;
    }
    if (request.method !== "GET") {
      response.writeHead(405).end();
      return true;
    }
    const rest = match[2] || "vnc.html";
    const file = join(this.novncDir, normalize(rest));
    if (!file.startsWith(normalize(this.novncDir)) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return true;
    }
    const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
    response.writeHead(200, {
      "Content-Type": type,
      "Content-Length": String(statSync(file).size),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    createReadStream(file).pipe(response);
    return true;
  }

  /** Upgrade /live/<token>/ws to a WebSocket bridged to the local websockify VNC server. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(request.url ?? "", "http://127.0.0.1");
    const match = url.pathname.match(/^\/live\/([^/]+)\/ws$/);
    if (!match) return false;
    const token = match[1] ?? "";
    if (!this.valid(token)) {
      socket.destroy();
      return true;
    }
    this.wss.handleUpgrade(request, socket, head, (client) => {
      const upstream = new WebSocket(`ws://127.0.0.1:${this.options.desktop.webPort}/websockify`);
      const closeBoth = () => {
        try {
          client.close();
        } catch {
          // already closed
        }
        try {
          upstream.close();
        } catch {
          // already closed
        }
      };
      client.on("message", (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
      });
      upstream.on("message", (data, isBinary) => {
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
      });
      client.on("close", closeBoth);
      client.on("error", closeBoth);
      upstream.on("close", closeBoth);
      upstream.on("error", closeBoth);
    });
    return true;
  }
}
