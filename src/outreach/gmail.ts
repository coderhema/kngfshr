export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
/** Headers and labels only, never message bodies. Enough to see that someone replied in a thread we sent. */
export const GMAIL_READ_SCOPE = "https://www.googleapis.com/auth/gmail.metadata";
export const GMAIL_SCOPES = [GMAIL_SEND_SCOPE, GMAIL_READ_SCOPE] as const;

export function googleAuthUrl(input: { clientId: string; redirectUri: string; state: string }): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GMAIL_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", input.state);
  return url.toString();
}

export function rfc822(input: {
  from: string;
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
}): string {
  const lines = [
    `From: ${input.from}`,
    `To: ${input.to}`,
    `Subject: ${input.subject.replace(/[\r\n]+/g, " ")}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
  ];
  if (input.inReplyTo) {
    lines.push(`In-Reply-To: ${input.inReplyTo}`);
    lines.push(`References: ${input.inReplyTo}`);
  }
  return `${lines.join("\r\n")}\r\n\r\n${input.body}`;
}

export function encodeRaw(message: string): string {
  return Buffer.from(message, "utf8").toString("base64url");
}

/** A message whose From is not the student's own address. */
export function threadHasReply(messages: readonly { from: string; snippet: string }[], ownEmail: string): boolean {
  const own = ownEmail.trim().toLowerCase();
  if (!own) return false;
  return messages.some((message) => {
    const from = message.from.toLowerCase();
    return from.length > 0 && !from.includes(own);
  });
}

export function replyMentionsInterview(messages: readonly { from: string; snippet: string }[], ownEmail: string): boolean {
  const own = ownEmail.trim().toLowerCase();
  return messages.some((message) => !message.from.toLowerCase().includes(own) && /interview/i.test(message.snippet));
}

export async function exchangeGoogleCode(input: {
  fetchImpl: typeof fetch;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
}): Promise<{ accessToken: string; refreshToken: string; expiresIn: number; email: string } | null> {
  const body = new URLSearchParams({
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
  });
  const token = await postForm(input.fetchImpl, "https://oauth2.googleapis.com/token", body);
  const accessToken = stringField(token, "access_token");
  const refreshToken = stringField(token, "refresh_token");
  const expiresIn = numberField(token, "expires_in");
  if (!accessToken || !refreshToken) return null;
  const email = await gmailAddress(input.fetchImpl, accessToken);
  if (!email) return null;
  return { accessToken, refreshToken, expiresIn: expiresIn || 3600, email };
}

export async function refreshAccessToken(input: {
  fetchImpl: typeof fetch;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}): Promise<{ accessToken: string; expiresIn: number } | null> {
  const body = new URLSearchParams({
    client_id: input.clientId,
    client_secret: input.clientSecret,
    refresh_token: input.refreshToken,
    grant_type: "refresh_token",
  });
  const token = await postForm(input.fetchImpl, "https://oauth2.googleapis.com/token", body);
  const accessToken = stringField(token, "access_token");
  if (!accessToken) return null;
  return { accessToken, expiresIn: numberField(token, "expires_in") || 3600 };
}

export async function sendGmailMessage(input: {
  fetchImpl: typeof fetch;
  accessToken: string;
  raw: string;
  threadId?: string;
}): Promise<{ threadId: string; messageId: string } | null> {
  const payload: Record<string, string> = { raw: input.raw };
  if (input.threadId) payload.threadId = input.threadId;
  const response = await input.fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${input.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) return null;
  const body: unknown = await response.json().catch(() => null);
  const threadId = stringField(body, "threadId");
  const messageId = stringField(body, "id");
  if (!threadId || !messageId) return null;
  return { threadId, messageId };
}

/** Metadata for one thread the bot already stored. This does not list the mailbox. */
export async function listThreadMessages(input: {
  fetchImpl: typeof fetch;
  accessToken: string;
  threadId: string;
}): Promise<{ id: string; from: string; snippet: string }[]> {
  const url = `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(input.threadId)}?format=metadata&metadataHeaders=From`;
  const response = await input.fetchImpl(url, { headers: { Authorization: `Bearer ${input.accessToken}` } });
  if (!response.ok) return [];
  const body: unknown = await response.json().catch(() => null);
  const record = asRecord(body);
  const messages = Array.isArray(record?.messages) ? record.messages : [];
  return messages.flatMap((item) => {
    const message = asRecord(item);
    if (!message) return [];
    const id = stringField(message, "id");
    const snippet = stringField(message, "snippet");
    const payload = asRecord(message.payload);
    const headers = Array.isArray(payload?.headers) ? payload.headers : [];
    const fromHeader = headers.find((header) => stringField(asRecord(header), "name").toLowerCase() === "from");
    const from = stringField(asRecord(fromHeader), "value");
    if (!id) return [];
    return [{ id, from, snippet }];
  });
}

/** Revokes the grant at Google. Best effort: the local copy is deleted either way. */
export async function revokeGoogleToken(fetchImpl: typeof fetch, token: string): Promise<boolean> {
  if (!token) return false;
  try {
    const response = await fetchImpl("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function gmailAddress(fetchImpl: typeof fetch, accessToken: string): Promise<string> {
  const response = await fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) return "";
  const body: unknown = await response.json().catch(() => null);
  return stringField(body, "emailAddress");
}

async function postForm(fetchImpl: typeof fetch, url: string, body: URLSearchParams): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringField(value: unknown, key: string): string {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === "string" ? field.trim() : "";
}

function numberField(value: unknown, key: string): number {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === "number" && Number.isFinite(field) ? field : 0;
}
