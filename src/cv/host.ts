import { renderReportHtml } from "../report/html.js";
import type { Report } from "../report/report.js";
import { handleAdmin, type AdminStore } from "../admin/profiles.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { handleMe, type MeHooks } from "../web/me.js";

import { handleGoogleOauth, type GoogleOauthHooks } from "../outreach/http.js";

import { dashboardHtml, dashboardJson, publicStatsJson } from "../stats/page.js";
import type { TrafficSnapshot } from "../stats/traffic.js";
import { landingHtml, requestOrigin } from "../web/landing.js";
import { brandIcon, heroWebp, markWebp, exaLogo, stickerWebp, webManifest } from "../web/logo.js";
import { faviconSvg, ogImage } from "../web/og.js";
import { cvTokenFromPath } from "./files.js";

export interface HostedCv {
  path: string;
  mime: string;
  fileName: string;
}

const CV_BIND_ATTEMPTS = 6;
const CV_BIND_DELAY_MS = 250;

/** The latest pairing code. The process keeps this in memory and clears it after WhatsApp links. */
export class PairBoard {
  private value = "";

  set(code: string): void {
    this.value = code;
  }

  clear(): void {
    this.value = "";
  }

  current(): string {
    return this.value;
  }
}

export function startCvHost(options: {
  host: string;
  port: number;
  resolve: (token: string) => HostedCv | null;
  pairToken?: string;
  pair?: PairBoard;
  /** Secret for GET /dashboard. Empty hides the page. */
  dashboardToken?: string;
  dashboard?: () => TrafficSnapshot;
  /** Secret for /admin/profiles. Empty hides the pages. */
  adminToken?: string;
  admin?: () => AdminStore | null;
  /** GET /admin/diag/context-dev: one test people search. Same token as the admin pages. */
  contextDevDiag?: () => Promise<Record<string, unknown>>;
  /** GET /admin/diag/people: one test Exa people search (the fallback). Same token as the admin pages. */
  peopleDiag?: () => Promise<Record<string, unknown>>;
  /** GET /admin/report(.json): student diagnostics for the last N days. Same token as the admin pages. */
  report?: (days: number) => Report | null;
  /** GET /admin/morning-picks?dry=1: what Morning picks would send. Never sends. Same token as the admin pages. */
  morningPreview?: () => Promise<unknown>;
  /** GET /admin/outreach(.json): outreach counts per day. No addresses or bodies. Same token as the admin pages. */
  outreach?: (days: number) => unknown;
  /** GET /me: the student account page. */
  me?: MeHooks;
  /** GET /healthz/storage: whether the WhatsApp login survives a deploy. */
  storage?: () => unknown;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  google?: GoogleOauthHooks;
  /** Live browser view (noVNC), token-gated. */
  live?: {
    serve(request: IncomingMessage, response: ServerResponse, pathname: string): boolean;
    upgrade(request: IncomingMessage, socket: import("stream").Duplex, head: Buffer): boolean;
  };
}): Promise<{ server: Server; port: number }> {
  const pair = options.pair ?? new PairBoard();
  const server = createServer((request, response) => {
    const url = requestUrl(request.url);
    if (url && options.live?.serve(request, response, url.pathname)) return;
    if (url && options.google && (url.pathname === "/oauth/google/start" || url.pathname === "/oauth/google/callback")) {
      void handleGoogleOauth(request, response, url, options.google).catch(() => {
        if (!response.headersSent) response.writeHead(500).end();
      });
      return;
    }
    handleHttp(request, response, {
      resolveFile: options.resolve,
      pairToken: options.pairToken ?? "",
      pair,
      dashboardToken: options.dashboardToken ?? "",
      dashboard: options.dashboard,
      me: options.me,
      storage: options.storage,
      adminToken: options.adminToken ?? "",
      admin: options.admin,
      contextDevDiag: options.contextDevDiag,
      peopleDiag: options.peopleDiag,
      report: options.report,
      morningPreview: options.morningPreview,
      outreach: options.outreach,
    });
  });
  if (options.live) {
    server.on("upgrade", (request, socket, head) => {
      if (!options.live?.upgrade(request, socket, head)) socket.destroy();
    });
  }
  return bindCvHost(server, options);
}

function handleHttp(
  request: IncomingMessage,
  response: ServerResponse,
  options: {
    resolveFile: (token: string) => HostedCv | null;
    pairToken: string;
    pair: PairBoard;
    dashboardToken: string;
    dashboard?: () => TrafficSnapshot;
    me?: MeHooks;
    storage?: () => unknown;
    adminToken?: string;
    admin?: () => AdminStore | null;
    contextDevDiag?: () => Promise<Record<string, unknown>>;
    peopleDiag?: () => Promise<Record<string, unknown>>;
    report?: (days: number) => Report | null;
    morningPreview?: () => Promise<unknown>;
    outreach?: (days: number) => unknown;
  },
): void {
  const url = requestUrl(request.url);
  if (url && /^\/admin\/outreach(?:\.json)?\/?$/.test(url.pathname)) {
    writeOutreach(request, response, url, options.adminToken ?? "", options.outreach);
    return;
  }
  if (url && /^\/admin\/morning-picks(?:\.json)?\/?$/.test(url.pathname)) {
    writeMorningPreview(request, response, url, options.adminToken ?? "", options.morningPreview);
    return;
  }
  if (url && url.pathname === "/admin/diag/context-dev") {
    writeContextDevDiag(request, response, url, options.adminToken ?? "", options.contextDevDiag);
    return;
  }
  if (url && url.pathname === "/admin/diag/people") {
    writeContextDevDiag(request, response, url, options.adminToken ?? "", options.peopleDiag);
    return;
  }
  if (url && /^\/admin\/report(?:\.json)?\/?$/.test(url.pathname)) {
    writeReport(request, response, url, options.adminToken ?? "", options.report);
    return;
  }
  if (url && url.pathname.startsWith("/admin/")) {
    if (!handleAdmin(request, response, url, options.adminToken ?? "", options.admin, tokenMatches, bearer)) response.writeHead(404).end();
    return;
  }
  if (!url || request.method !== "GET") {
    response.writeHead(404).end();
    return;
  }
  if (url.pathname === "/healthz/storage" && options.storage) {
    response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(`${JSON.stringify(options.storage())}\n`);
    return;
  }
  if (url.pathname === "/healthz/version") {
    // Render sets RENDER_GIT_COMMIT on each deploy. Public build info only, never a secret.
    response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(`${JSON.stringify(versionInfo())}\n`);
    return;
  }
  if (url.pathname === "/healthz") {
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("ok\n");
    return;
  }
  if (url.pathname === "/") {
    writeLanding(response, request);
    return;
  }
  const icon = brandIcon(url.pathname);
  if (icon) {
    writeAsset(response, icon.body, icon.type);
    return;
  }
  if (url.pathname === "/site.webmanifest") {
    const body = webManifest();
    response.writeHead(200, {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(body);
    return;
  }
  if (url.pathname === "/favicon.svg") {
    const body = faviconSvg();
    response.writeHead(200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(body);
    return;
  }
  if (url.pathname === "/og.png") {
    writeAsset(response, ogImage(), "image/png");
    return;
  }
  if (url.pathname === "/fischer.webp") {
    writeAsset(response, heroWebp(), "image/webp");
    return;
  }
  if (url.pathname === "/fischer-mark.webp") {
    writeAsset(response, markWebp(), "image/webp");
    return;
  }
  if (url.pathname === "/exa-logo.svg") {
    writeAsset(response, exaLogo(), "image/svg+xml");
    return;
  }
  if (url.pathname.startsWith("/stickers/")) {
    writeAsset(response, stickerWebp(url.pathname.slice("/stickers/".length)), "image/webp");
    return;
  }
  if (url.pathname === "/stats.json") {
    writePublicStats(response, options.dashboard);
    return;
  }
  if (url.pathname === "/pair") {
    writePair(response, request, url, options.pairToken, options.pair);
    return;
  }
  if (url.pathname === "/dashboard" || url.pathname === "/dashboard.json") {
    writeDashboard(response, request, url, options.dashboardToken, options.dashboard, url.pathname === "/dashboard.json");
    return;
  }
  if (url.pathname === "/me" && options.me) {
    handleMe(request, response, url, options.me);
    return;
  }
  const token = cvTokenFromPath(url.pathname);
  const file = token ? options.resolveFile(token) : null;
  if (!file) {
    response.writeHead(404).end();
    return;
  }
  const bytes = readFileSync(file.path);
  response.writeHead(200, {
    "Content-Type": file.mime,
    "Content-Length": String(bytes.length),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `attachment; filename="${asciiFileName(file.fileName)}"`,
  });
  response.end(bytes);
}

function writeAsset(response: ServerResponse, body: Buffer | null, contentType: string): void {
  if (!body) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(body.length),
    "Cache-Control": "public, max-age=86400",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function writeLanding(response: ServerResponse, request: IncomingMessage): void {
  const html = landingHtml(requestOrigin(request));
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, max-age=300",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy":
      "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; img-src 'self'; font-src https://fonts.gstatic.com https://cdn.jsdelivr.net; script-src 'unsafe-inline'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
  });
  response.end(html);
}

function writePublicStats(response: ServerResponse, dashboard: (() => TrafficSnapshot) | undefined): void {
  if (!dashboard) {
    response.writeHead(404).end();
    return;
  }
  let body = "";
  try {
    body = publicStatsJson(dashboard());
  } catch {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=60",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function writePair(
  response: ServerResponse,
  request: IncomingMessage,
  url: URL,
  pairToken: string,
  pair: PairBoard,
): void {
  if (!pairToken) {
    response.writeHead(404).end();
    return;
  }
  const query = url.searchParams.get("token") ?? "";
  const header = bearer(request.headers.authorization);
  if (!tokenMatches(pairToken, query) && !tokenMatches(pairToken, header)) {
    response.writeHead(401, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("Unauthorized\n");
    return;
  }
  const code = pair.current();
  const body = code
    ? `<p>Pairing code</p><p class="code">${escapeHtml(code)}</p><p>On your phone: WhatsApp, Linked devices, Link a device, Link with phone number instead. Type the 8 characters. The hyphen is only a separator.</p>`
    : `<p>No pairing code yet. This page refreshes every few seconds, and a new code replaces the old one when it expires. The same code is printed in the service logs. If the phone is already linked, this page stays empty.</p>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="5"><title>kngfshr pairing</title><style>body{font-family:sans-serif;margin:2rem}.code{font-size:2rem;letter-spacing:.2rem}</style></head><body><h1>kngfshr</h1>${body}</body></html>`;
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  response.end(html);
}

function writeDashboard(
  response: ServerResponse,
  request: IncomingMessage,
  url: URL,
  dashboardToken: string,
  dashboard: (() => TrafficSnapshot) | undefined,
  asJson: boolean,
): void {
  if (!dashboardToken || !dashboard) {
    response.writeHead(404).end();
    return;
  }
  const query = url.searchParams.get("token") ?? "";
  const header = bearer(request.headers.authorization);
  if (!tokenMatches(dashboardToken, query) && !tokenMatches(dashboardToken, header)) {
    response.writeHead(401, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("Unauthorized\n");
    return;
  }
  const stats = dashboard();
  if (asJson) {
    response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(dashboardJson(stats));
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  response.end(dashboardHtml(stats));
}

function writeContextDevDiag(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  token: string,
  diag: (() => Promise<Record<string, unknown>>) | undefined,
): void {
  if (!token || !diag || request.method !== "GET") {
    response.writeHead(404, { "Cache-Control": "no-store" }).end();
    return;
  }
  if (!tokenMatches(token, url.searchParams.get("token") ?? "") && !tokenMatches(token, bearer(request.headers.authorization))) {
    response.writeHead(401, { "Cache-Control": "no-store" }).end();
    return;
  }
  void diag()
    .then((result) => {
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
      response.end(`${JSON.stringify(result, null, 2)}\n`);
    })
    .catch(() => {
      if (!response.headersSent) response.writeHead(500, { "Cache-Control": "no-store" }).end();
    });
}

function writeMorningPreview(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  token: string,
  preview: (() => Promise<unknown>) | undefined,
): void {
  const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" };
  if (!token || !preview || request.method !== "GET") {
    response.writeHead(404, headers).end();
    return;
  }
  const query = url.searchParams.get("token") ?? "";
  if (!tokenMatches(token, query) && !tokenMatches(token, bearer(request.headers.authorization))) {
    response.writeHead(401, headers).end();
    return;
  }
  // The page only previews. Anything other than dry=1 is refused so it can never be mistaken for a send.
  if (url.searchParams.get("dry") !== "1") {
    response.writeHead(400, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end("Add ?dry=1. This page only previews; it never sends.\n");
    return;
  }
  preview()
    .then((body) => {
      if (body === null || body === undefined) {
        response.writeHead(503, headers).end("Store not ready");
        return;
      }
      response.writeHead(200, { ...headers, "Content-Type": "application/json; charset=utf-8" });
      response.end(`${JSON.stringify(body, null, 2)}\n`);
    })
    .catch(() => {
      if (!response.headersSent) response.writeHead(500, headers).end();
    });
}

function writeReport(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  token: string,
  report: ((days: number) => Report | null) | undefined,
): void {
  if (!token || !report || request.method !== "GET") {
    response.writeHead(404, { "Cache-Control": "no-store" }).end();
    return;
  }
  const query = url.searchParams.get("token") ?? "";
  if (!tokenMatches(token, query) && !tokenMatches(token, bearer(request.headers.authorization))) {
    response.writeHead(401, { "Cache-Control": "no-store" }).end();
    return;
  }
  const asked = Number.parseInt(url.searchParams.get("days") ?? "7", 10);
  const days = Number.isFinite(asked) ? Math.min(90, Math.max(1, asked)) : 7;
  let built: Report | null = null;
  try {
    built = report(days);
  } catch {
    built = null;
  }
  if (!built) {
    response.writeHead(503, { "Cache-Control": "no-store" }).end("Store not ready");
    return;
  }
  const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" };
  if (url.pathname.replace(/\/$/, "").endsWith(".json")) {
    response.writeHead(200, { ...headers, "Content-Type": "application/json; charset=utf-8" });
    response.end(`${JSON.stringify(built, null, 2)}\n`);
    return;
  }
  response.writeHead(200, {
    ...headers,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  response.end(renderReportHtml(built, tokenMatches(token, query) ? query : ""));
}

function requestUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    return new URL(raw, "http://127.0.0.1");
  } catch {
    return null;
  }
}

function bearer(header: string | undefined): string {
  if (!header) return "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? "";
}

function tokenMatches(expected: string, given: string): boolean {
  if (!expected || !given) return false;
  const left = createHash("sha256").update(expected).digest();
  const right = createHash("sha256").update(given).digest();
  return timingSafeEqual(left, right);
}

function escapeHtml(value: string): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (char) => entities[char] ?? char);
}

async function bindCvHost(
  server: Server,
  options: {
    host: string;
    port: number;
    attempts?: number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<{ server: Server; port: number }> {
  const attempts = options.attempts ?? CV_BIND_ATTEMPTS;
  const sleep = options.sleep ?? delay;
  let last: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const port = await listen(server, options.port, options.host);
      return { server, port };
    } catch (error) {
      last = error;
      if (!isAddrInUse(error) || attempt === attempts) {
        server.close();
        throw error;
      }
      await sleep(CV_BIND_DELAY_MS);
    }
  }
  server.close();
  throw last instanceof Error ? last : new Error("CV file server did not start");
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const fail = (error: Error) => {
      server.off("listening", ready);
      reject(error);
    };
    const ready = () => {
      server.off("error", fail);
      const address = server.address();
      resolve(address && typeof address === "object" ? address.port : port);
    };
    server.once("error", fail);
    server.once("listening", ready);
    try {
      server.listen(port, host);
    } catch (error) {
      server.off("error", fail);
      server.off("listening", ready);
      reject(error instanceof Error ? error : new Error("CV file server did not start"));
    }
  });
}

function isAddrInUse(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "EADDRINUSE");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function asciiFileName(fileName: string): string {
  const cleaned = fileName.replace(/[^\w.\- ]+/g, "").trim().slice(0, 80);
  return cleaned || "cv";
}

const BOOTED_AT = new Date().toISOString();

export function versionInfo(env: NodeJS.ProcessEnv = process.env): { commit: string; bootedAt: string } {
  const commit = (env.RENDER_GIT_COMMIT ?? "").trim();
  return { commit: /^[0-9a-f]{7,40}$/i.test(commit) ? commit.slice(0, 12) : "", bootedAt: BOOTED_AT };
}

function writeOutreach(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  token: string,
  outreach: ((days: number) => unknown) | undefined,
): void {
  if (!token || !outreach || request.method !== "GET") {
    response.writeHead(404, { "Cache-Control": "no-store" }).end();
    return;
  }
  const query = url.searchParams.get("token") ?? "";
  if (!tokenMatches(token, query) && !tokenMatches(token, bearer(request.headers.authorization))) {
    response.writeHead(401, { "Cache-Control": "no-store" }).end();
    return;
  }
  const asked = Number.parseInt(url.searchParams.get("days") ?? "30", 10);
  const days = Number.isFinite(asked) ? Math.min(90, Math.max(1, asked)) : 30;
  const data = outreach(days) as
    | { days: number; enabled: boolean; totals: Record<string, number>; daily: Array<Record<string, string | number>> }
    | null;
  const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" };
  if (!data) {
    response.writeHead(503, headers).end("Store not ready");
    return;
  }
  if (url.pathname.replace(/\/$/, "").endsWith(".json")) {
    response.writeHead(200, { ...headers, "Content-Type": "application/json; charset=utf-8" });
    response.end(`${JSON.stringify(data)}\n`);
    return;
  }
  const cell = (value: unknown) => String(value).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const rows = data.daily
    .slice()
    .reverse()
    .map((d) => `<tr><td>${cell(d.day)}</td><td>${cell(d.drafted)}</td><td>${cell(d.sent)}</td><td>${cell(d.replied)}</td><td>${cell(d.followup)}</td></tr>`)
    .join("");
  const t = data.totals;
  response.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" });
  response.end(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>kngfshr outreach</title><style>body{font-family:system-ui;margin:24px;max-width:760px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}</style>` +
      `<h1>Outreach (last ${data.days} days)</h1><p>${data.enabled ? "On" : "Off until GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are set"}. Gmail connected: ${cell(t.connected ?? 0)}.</p>` +
      `<p>Drafted ${cell(t.drafted ?? 0)} · Sent ${cell(t.sent ?? 0)} · Replied ${cell(t.replied ?? 0)} · Follow-ups ${cell(t.followup ?? 0)}</p>` +
      `<table><tr><th>Day (WAT)</th><th>Drafted</th><th>Sent</th><th>Replied</th><th>Follow-ups</th></tr>${rows || '<tr><td colspan="5">Nothing yet.</td></tr>'}</table><p><small>Counts only. No addresses, subjects or bodies are shown.</small></p>`,
  );
}
