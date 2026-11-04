import type { IncomingMessage, ServerResponse } from "node:http";

import { exchangeGoogleCode, googleAuthUrl } from "./gmail.js";
import type { OutreachRepo } from "./repo.js";

export interface GoogleOauthHooks {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  repo: () => OutreachRepo | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export async function handleGoogleOauth(
  _request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  hooks: GoogleOauthHooks,
): Promise<void> {
  if (url.pathname === "/oauth/google/start") {
    start(response, url, hooks);
    return;
  }
  if (url.pathname === "/oauth/google/callback") {
    await callback(response, url, hooks);
    return;
  }
  response.writeHead(404).end();
}

function start(response: ServerResponse, url: URL, hooks: GoogleOauthHooks): void {
  if (!hooks.clientId || !hooks.redirectUri) {
    writeText(response, 200, "Google OAuth is not configured. You can still copy the draft in WhatsApp.");
    return;
  }
  const repo = hooks.repo();
  if (!repo) {
    writeText(response, 503, "Still starting. Try the link again in a moment.");
    return;
  }
  if (!hooks.clientSecret || !repo.canStoreTokens()) {
    writeText(response, 200, "Gmail connect is not switched on yet. You can still copy the draft in WhatsApp.");
    return;
  }
  const state = (url.searchParams.get("s") ?? url.searchParams.get("state"))?.trim() ?? "";
  const user = state ? repo.takeState(state, hooks.now?.() ?? Date.now()) : null;
  if (!user) {
    writeText(response, 400, "That connect link has expired. Ask for a new one in WhatsApp.");
    return;
  }
  const next = repo.saveState(user, hooks.now?.() ?? Date.now());
  response.writeHead(302, { Location: googleAuthUrl({ clientId: hooks.clientId, redirectUri: hooks.redirectUri, state: next }) }).end();
}

async function callback(response: ServerResponse, url: URL, hooks: GoogleOauthHooks): Promise<void> {
  const repo = hooks.repo();
  if (!repo) {
    writeText(response, 503, "Still starting. Try the link again in a moment.");
    return;
  }
  const state = url.searchParams.get("state")?.trim() ?? "";
  const code = url.searchParams.get("code")?.trim() ?? "";
  const user = state ? repo.takeState(state, hooks.now?.() ?? Date.now()) : null;
  if (!user || !code || !hooks.clientId || !hooks.clientSecret || !hooks.redirectUri) {
    writeText(response, 400, "Gmail was not connected. Ask for a new link in WhatsApp.");
    return;
  }
  const exchanged = await exchangeGoogleCode({
    fetchImpl: hooks.fetchImpl ?? fetch,
    clientId: hooks.clientId,
    clientSecret: hooks.clientSecret,
    redirectUri: hooks.redirectUri,
    code,
  });
  if (!exchanged) {
    writeText(response, 400, "Gmail was not connected. Ask for a new link in WhatsApp.");
    return;
  }
  const now = hooks.now?.() ?? Date.now();
  if (!repo.canStoreTokens()) {
    writeText(response, 503, "Gmail was not connected: secure storage is not set up on the server. Nothing was saved.");
    return;
  }
  repo.saveAccount({
    userJid: user,
    email: exchanged.email,
    refreshToken: exchanged.refreshToken,
    accessToken: exchanged.accessToken,
    accessExpiresAt: now + exchanged.expiresIn * 1000,
  });
  writeText(response, 200, "Gmail is connected. Go back to WhatsApp and tap Send. Nothing is sent until you do.");
}

function writeText(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  response.end(`${body}\n`);
}
