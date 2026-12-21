/**
 * The student's own account page: GET /me.
 *
 * Login proves the WhatsApp number: the student sends !login in WhatsApp, the bot
 * replies with a one-time link, and that link sets a signed HttpOnly cookie.
 * This page never shows another student's data and never renders a password.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface MeAccount {
  name: string;
  phone: string;
  email: string;
  school: string;
  course: string;
  level: string;
  graduation: string;
  city: string;
  skills: string;
  cvFileName: string;
  applications: number;
  /** WhatsApp profile photo URL, when one was available at login. */
  avatarUrl?: string;
}

export interface MeHooks {
  /** The jid for a one-time !login token, or null when it is unknown, used, or expired. */
  consumeToken: (token: string) => string | null;
  /** Current account details for a jid, or null when there is no profile. */
  read: (jid: string) => MeAccount | null;
  /** HMAC secret for the session cookie. */
  secret: string;
}

const COOKIE = "kngfshr_me";
const SESSION_MS = 12 * 60 * 60 * 1000;

export function handleMe(request: IncomingMessage, response: ServerResponse, url: URL, hooks: MeHooks): void {
  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET" }).end();
    return;
  }
  if (url.searchParams.get("logout")) {
    response.writeHead(303, { "Set-Cookie": `${COOKIE}=; Path=/me; Max-Age=0; HttpOnly; Secure; SameSite=Lax`, Location: "/me" });
    response.end();
    return;
  }
  const token = url.searchParams.get("token") ?? "";
  const jid = token ? hooks.consumeToken(token) : "";
  if (jid) {
    response.writeHead(303, { "Set-Cookie": sessionCookie(jid, hooks.secret), Location: "/me" });
    response.end();
    return;
  }
  const who = jidFromCookie(request.headers.cookie ?? "", hooks.secret);
  const account = who ? hooks.read(who) : null;
  if (!account) {
    writeLogin(response);
    return;
  }
  writePage(response, account);
}

/** A signed session value: base64url(jid).expiry.hmac. Never contains the profile. */
export function sessionCookie(jid: string, secret: string, now = Date.now()): string {
  const expires = now + SESSION_MS;
  const payload = `${Buffer.from(jid).toString("base64url")}.${expires}`;
  const value = `${payload}.${sign(payload, secret)}`;
  return `${COOKIE}=${value}; Path=/me; Max-Age=${Math.floor(SESSION_MS / 1000)}; HttpOnly; Secure; SameSite=Lax`;
}

export function jidFromCookie(cookie: string, secret: string, now = Date.now()): string {
  const value = cookie.split(/;\s*/).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
  const [encoded, expires, mac] = value.split(".");
  if (!encoded || !expires || !mac) return "";
  if (Number(expires) <= now) return "";
  const expected = sign(`${encoded}.${expires}`, secret);
  const given = Buffer.from(mac);
  const want = Buffer.from(expected);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return "";
  try {
    return Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return "";
  }
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function writeLogin(response: ServerResponse): void {
  writeHtml(
    response,
    401,
    page(
      "Your account",
      `<p class="lead">To see your kngfshr account, open WhatsApp and send this to the bot:</p>
       <p class="command">!login</p>
       <p>It replies with a private link that opens this page. The link works once and expires in 10 minutes.</p>`,
    ),
  );
}

function writePage(response: ServerResponse, account: MeAccount): void {
  const rows: Array<[string, string]> = [
    ["Name", account.name],
    ["Phone", account.phone],
    ["Email", account.email],
    ["School", account.school],
    ["Course", account.course],
    ["Level", account.level],
    ["Graduation", account.graduation],
    ["City", account.city],
    ["Skills", account.skills],
    ["CV", account.cvFileName],
    ["Applications", String(account.applications)],
  ];
  const list = rows
    .filter(([, value]) => value.trim())
    .map(([label, value]) => `<div class="row"><span>${escape(label)}</span><b>${escape(value)}</b></div>`)
    .join("");
  const missing = [["name", account.name], ["email", account.email], ["phone", account.phone], ["skills", account.skills], ["CV", account.cvFileName]]
    .filter(([, value]) => !(value ?? "").trim())
    .map(([label]) => label);
  const avatar = /^https:\/\//i.test(account.avatarUrl ?? "")
    ? `<img class="avatar" src="${escape(account.avatarUrl ?? "")}" alt="" referrerpolicy="no-referrer">`
    : "";
  const need = missing.length
    ? `<p class="need">Still needed to apply: <b>${escape(missing.join(", "))}</b>. Send <span class="command">!profile skills: python</span> in WhatsApp to fill them.</p>`
    : "";
  writeHtml(
    response,
    200,
    page(
      `<span class="avatar-slot">${avatar}</span>${escape(account.name) || "Your account"}`,
      `<p class="lead">${escape(account.phone)}</p>${need}<section>${list}</section>
       <p class="hint">Change details by messaging the bot, for example <span class="command">!profile city: Lagos</span>. <a href="/me?logout=1">Sign out</a></p>`,
    ),
  );
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · kngfshr</title>
<style>
:root{color-scheme:light dark}
body{margin:0;padding:32px 20px;font:16px/1.5 system-ui,sans-serif;background:#fffdf7;color:#1d2433}
main{max-width:560px;margin:0 auto}
h1{font-size:1.6rem;margin:0 0 4px;display:flex;align-items:center;gap:12px}
.avatar{width:48px;height:48px;border-radius:50%;object-fit:cover}
.need{background:#fff6e0;border:1px solid #f0dca8;border-radius:12px;padding:10px 14px}
@media (prefers-color-scheme:dark){.need{background:#2a2416;border-color:#4a3d1f}}
.lead{color:#5b6472;margin:0 0 20px}
.command{display:inline-block;font-family:ui-monospace,monospace;background:#f1efe7;border-radius:8px;padding:2px 8px}
section{background:#fff;border:1px solid #e7e3d8;border-radius:14px;padding:8px 16px}
.row{display:flex;justify-content:space-between;gap:16px;padding:8px 0;border-bottom:1px solid #f1efe7}
.row:last-child{border-bottom:0}
.row span{color:#5b6472}
.row b{font-weight:600;text-align:right;overflow-wrap:anywhere}
.hint{color:#5b6472;font-size:.9rem;margin-top:20px}
a{color:#0a6c67}
@media (prefers-color-scheme:dark){body{background:#14161a;color:#eef0f3}section{background:#1c1f25;border-color:#2a2e36}.row{border-color:#2a2e36}.lead,.row span,.hint{color:#a3aab5}.command{background:#2a2e36}a{color:#5fd0c6}}
</style></head><body><main><h1>kngfshr</h1>${body}</main></body></html>`;
}

function writeHtml(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  response.end(body);
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
