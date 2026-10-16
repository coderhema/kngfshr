import type { AppConfig } from "../config.js";
import { googleRedirectUri } from "../config.js";
import { listThreadMessages, refreshAccessToken, rfc822, encodeRaw, sendGmailMessage } from "./gmail.js";
import type { OutreachMailer } from "./flow.js";
import type { OutreachRepo } from "./repo.js";

export function gmailMailer(input: {
  config: AppConfig;
  repo: OutreachRepo;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): OutreachMailer {
  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? (() => Date.now());
  return {
    connected(userJid) {
      return Boolean(input.repo.getAccount(userJid));
    },
    ownEmail(userJid) {
      return input.repo.getAccount(userJid)?.email ?? "";
    },
    connectUrl(userJid) {
      const base = input.config.cvPublicBase.replace(/\/$/, "");
      const redirect = googleRedirectUri(input.config);
      if (!input.config.googleOauthClientId || !base || !redirect) return "";
      const state = input.repo.saveState(userJid, now());
      return `${base}/oauth/google/start?state=${encodeURIComponent(state)}`;
    },
    async send(message) {
      const token = await accessToken(input, fetchImpl, now, message.userJid);
      if (!token) return null;
      const account = input.repo.getAccount(message.userJid);
      if (!account) return null;
      const raw = encodeRaw(
        rfc822({
          from: account.email,
          to: message.to,
          subject: message.subject,
          body: message.body,
          ...(message.inReplyTo ? { inReplyTo: message.inReplyTo } : {}),
        }),
      );
      return sendGmailMessage({
        fetchImpl,
        accessToken: token,
        raw,
        ...(message.threadId ? { threadId: message.threadId } : {}),
      });
    },
    async threadMessages(userJid, threadId) {
      const token = await accessToken(input, fetchImpl, now, userJid);
      if (!token || !threadId) return [];
      return listThreadMessages({ fetchImpl, accessToken: token, threadId });
    },
  };
}

async function accessToken(
  input: { config: AppConfig; repo: OutreachRepo },
  fetchImpl: typeof fetch,
  now: () => number,
  userJid: string,
): Promise<string | null> {
  const account = input.repo.getAccount(userJid);
  if (!account) return null;
  if (account.accessToken && account.accessExpiresAt > now() + 30_000) return account.accessToken;
  if (!input.config.googleOauthClientId || !input.config.googleOauthClientSecret) return null;
  const refreshed = await refreshAccessToken({
    fetchImpl,
    clientId: input.config.googleOauthClientId,
    clientSecret: input.config.googleOauthClientSecret,
    refreshToken: account.refreshToken,
  });
  if (!refreshed) return null;
  input.repo.saveAccount({
    ...account,
    accessToken: refreshed.accessToken,
    accessExpiresAt: now() + refreshed.expiresIn * 1000,
  });
  return refreshed.accessToken;
}
