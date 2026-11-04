import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { ContactConfidence } from "../jobs/yc-sheet.js";
import { openToken, sealToken } from "./crypto.js";
import { lagosDayStart } from "./policy.js";

export interface OutreachDraft {
  userJid: string;
  company: string;
  role: string;
  url: string;
  email: string;
  confidence: ContactConfidence;
  provenance: string;
  subject: string;
  body: string;
  stage: "draft" | "edit";
  updatedAt: number;
}

export interface GmailAccount {
  userJid: string;
  email: string;
  refreshToken: string;
  accessToken: string;
  accessExpiresAt: number;
}

export interface OutreachThread {
  id: number;
  userJid: string;
  company: string;
  role: string;
  email: string;
  subject: string;
  body: string;
  gmailThreadId: string;
  gmailMessageId: string;
  sentAt: number;
  followupsSent: number;
  status: "open" | "replied" | "interview" | "cancelled" | "done";
  updatedAt: number;
  /** -1 not asked yet, 0 no, 1 yes. Follow-ups need a yes. */
  followupOk?: number;
  lastCheckedAt?: number;
}

export class OutreachKeyMissingError extends Error {
  constructor() {
    super("OUTREACH_ENC_KEY is not set, so Gmail tokens are not stored.");
    this.name = "OutreachKeyMissingError";
  }
}

export type OutreachEventKind = "drafted" | "sent" | "replied" | "followup";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS outreach_drafts (
  user_jid TEXT PRIMARY KEY,
  company TEXT NOT NULL,
  role TEXT NOT NULL,
  url TEXT NOT NULL,
  email TEXT NOT NULL,
  confidence TEXT NOT NULL,
  provenance TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  stage TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS gmail_accounts (
  user_jid TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  access_token TEXT NOT NULL,
  access_expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outreach_events (
  kind TEXT NOT NULL,
  user_jid TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  user_jid TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outreach_threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_jid TEXT NOT NULL,
  company TEXT NOT NULL,
  role TEXT NOT NULL,
  email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  gmail_thread_id TEXT NOT NULL,
  gmail_message_id TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  followups_sent INTEGER NOT NULL,
  status TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

export class OutreachRepo {
  private constructor(
    private readonly db: DatabaseSync,
    private readonly key: Buffer | null,
  ) {}

  /** key: AES-256 key for Gmail tokens (OUTREACH_ENC_KEY). Without it no Gmail account is stored. */
  static open(path: string, key: Buffer | null = null): OutreachRepo {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    for (const column of ["followup_ok INTEGER NOT NULL DEFAULT -1", "last_checked_at INTEGER NOT NULL DEFAULT 0"]) {
      try {
        db.exec(`ALTER TABLE outreach_threads ADD COLUMN ${column}`);
      } catch {
        // Column already there.
      }
    }
    return new OutreachRepo(db, key);
  }

  canStoreTokens(): boolean {
    return this.key !== null;
  }

  logEvent(kind: OutreachEventKind, userJid: string, at: number): void {
    this.db.prepare("INSERT INTO outreach_events (kind, user_jid, at) VALUES (?, ?, ?)").run(kind, userJid, at);
  }

  /** Counts per Lagos day for the admin page. No addresses, subjects or bodies. */
  dailyCounts(since: number): Array<{ day: string; drafted: number; sent: number; replied: number; followup: number }> {
    const rows = this.db.prepare("SELECT kind, at FROM outreach_events WHERE at >= ? ORDER BY at").all(since);
    const days = new Map<string, { day: string; drafted: number; sent: number; replied: number; followup: number }>();
    for (const row of rows) {
      const record = row as Record<string, unknown>;
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(numberValue(record.at));
      const entry = days.get(day) ?? { day, drafted: 0, sent: 0, replied: 0, followup: 0 };
      const kind = text(record.kind);
      if (kind === "drafted" || kind === "sent" || kind === "replied" || kind === "followup") entry[kind] += 1;
      days.set(day, entry);
    }
    return [...days.values()];
  }

  totals(since: number): { drafted: number; sent: number; replied: number; followup: number; connected: number } {
    const out = { drafted: 0, sent: 0, replied: 0, followup: 0, connected: 0 };
    for (const day of this.dailyCounts(since)) {
      out.drafted += day.drafted;
      out.sent += day.sent;
      out.replied += day.replied;
      out.followup += day.followup;
    }
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM gmail_accounts").get() as Record<string, unknown> | undefined;
    out.connected = numberValue(row?.n);
    return out;
  }

  deleteAccount(userJid: string): void {
    this.db.prepare("DELETE FROM gmail_accounts WHERE user_jid = ?").run(userJid);
  }

  setFollowup(id: number, ok: boolean, now: number): void {
    this.db.prepare("UPDATE outreach_threads SET followup_ok = ?, updated_at = ? WHERE id = ?").run(ok ? 1 : 0, now, id);
  }

  /** The newest sent thread still waiting for a follow-up yes/no. */
  awaitingFollowupChoice(userJid: string): OutreachThread | null {
    const row = this.db
      .prepare("SELECT * FROM outreach_threads WHERE user_jid = ? AND followup_ok = -1 AND status = 'open' ORDER BY sent_at DESC LIMIT 1")
      .get(userJid);
    return row ? threadFrom(row) : null;
  }

  markChecked(id: number, now: number): void {
    this.db.prepare("UPDATE outreach_threads SET last_checked_at = ? WHERE id = ?").run(now, id);
  }

  threadsFor(userJid: string): OutreachThread[] {
    return this.db
      .prepare("SELECT * FROM outreach_threads WHERE user_jid = ? ORDER BY sent_at DESC LIMIT 20")
      .all(userJid)
      .flatMap((row) => {
        const thread = threadFrom(row);
        return thread ? [thread] : [];
      });
  }

  close(): void {
    this.db.close();
  }

  saveDraft(draft: OutreachDraft): void {
    this.db
      .prepare(
        `INSERT INTO outreach_drafts (user_jid, company, role, url, email, confidence, provenance, subject, body, stage, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_jid) DO UPDATE SET
           company = excluded.company, role = excluded.role, url = excluded.url, email = excluded.email,
           confidence = excluded.confidence, provenance = excluded.provenance, subject = excluded.subject,
           body = excluded.body, stage = excluded.stage, updated_at = excluded.updated_at`,
      )
      .run(
        draft.userJid,
        draft.company,
        draft.role,
        draft.url,
        draft.email,
        draft.confidence,
        draft.provenance,
        draft.subject,
        draft.body,
        draft.stage,
        draft.updatedAt,
      );
  }

  getDraft(userJid: string): OutreachDraft | null {
    const row = this.db.prepare("SELECT * FROM outreach_drafts WHERE user_jid = ?").get(userJid);
    return row ? draftFrom(row) : null;
  }

  clearDraft(userJid: string): void {
    this.db.prepare("DELETE FROM outreach_drafts WHERE user_jid = ?").run(userJid);
  }

  saveAccount(account: GmailAccount): void {
    const key = this.key;
    if (!key) throw new OutreachKeyMissingError();
    this.db
      .prepare(
        `INSERT INTO gmail_accounts (user_jid, email, refresh_token, access_token, access_expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_jid) DO UPDATE SET
           email = excluded.email, refresh_token = excluded.refresh_token,
           access_token = excluded.access_token, access_expires_at = excluded.access_expires_at`,
      )
      .run(account.userJid, account.email, sealToken(key, account.refreshToken), sealToken(key, account.accessToken), account.accessExpiresAt);
  }

  getAccount(userJid: string): GmailAccount | null {
    const row = this.db.prepare("SELECT * FROM gmail_accounts WHERE user_jid = ?").get(userJid);
    if (!row || typeof row !== "object") return null;
    const record = row as Record<string, unknown>;
    const email = text(record.email);
    if (!this.key) return null;
    const refreshToken = openToken(this.key, text(record.refresh_token));
    if (!email || !refreshToken) return null;
    return {
      userJid,
      email,
      refreshToken,
      accessToken: openToken(this.key, text(record.access_token)) ?? "",
      accessExpiresAt: numberValue(record.access_expires_at),
    };
  }

  saveState(userJid: string, now: number): string {
    const state = randomBytes(16).toString("hex");
    this.db.prepare("INSERT INTO oauth_states (state, user_jid, created_at) VALUES (?, ?, ?)").run(state, userJid, now);
    return state;
  }

  takeState(state: string, now: number): string | null {
    const row = this.db.prepare("SELECT user_jid, created_at FROM oauth_states WHERE state = ?").get(state);
    this.db.prepare("DELETE FROM oauth_states WHERE state = ?").run(state);
    if (!row || typeof row !== "object") return null;
    const record = row as Record<string, unknown>;
    const created = numberValue(record.created_at);
    if (now - created > 15 * 60_000) return null;
    const user = text(record.user_jid);
    return user || null;
  }

  insertThread(thread: Omit<OutreachThread, "id">): number {
    const result = this.db
      .prepare(
        `INSERT INTO outreach_threads (
           user_jid, company, role, email, subject, body, gmail_thread_id, gmail_message_id,
           sent_at, followups_sent, status, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        thread.userJid,
        thread.company,
        thread.role,
        thread.email,
        thread.subject,
        thread.body,
        thread.gmailThreadId,
        thread.gmailMessageId,
        thread.sentAt,
        thread.followupsSent,
        thread.status,
        thread.updatedAt,
      );
    return Number(result.lastInsertRowid);
  }

  listOpen(now: number): OutreachThread[] {
    const rows = this.db.prepare("SELECT * FROM outreach_threads WHERE status = 'open' AND sent_at <= ?").all(now);
    return rows.flatMap((row) => {
      const thread = threadFrom(row);
      return thread ? [thread] : [];
    });
  }

  markThread(id: number, status: OutreachThread["status"], followupsSent: number, now: number): void {
    this.db
      .prepare("UPDATE outreach_threads SET status = ?, followups_sent = ?, updated_at = ? WHERE id = ?")
      .run(status, followupsSent, now, id);
  }

  cancelOpen(userJid: string, now: number): number {
    const result = this.db
      .prepare("UPDATE outreach_threads SET status = 'cancelled', updated_at = ? WHERE user_jid = ? AND status = 'open'")
      .run(now, userJid);
    return Number(result.changes);
  }

  countSentSince(userJid: string, since: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM outreach_threads WHERE user_jid = ? AND sent_at >= ?")
      .get(userJid, since);
    if (!row || typeof row !== "object") return 0;
    return numberValue((row as Record<string, unknown>).n);
  }

  summary(userJid: string, now: number): { sent: number; replies: number; interviews: number; today: number } {
    const threads = this.db.prepare("SELECT status, sent_at FROM outreach_threads WHERE user_jid = ?").all(userJid);
    let sent = 0;
    let replies = 0;
    let interviews = 0;
    const start = lagosDayStart(now);
    let today = 0;
    for (const row of threads) {
      if (!row || typeof row !== "object") continue;
      const record = row as Record<string, unknown>;
      sent += 1;
      const status = text(record.status);
      if (status === "replied" || status === "interview") replies += 1;
      if (status === "interview") interviews += 1;
      if (numberValue(record.sent_at) >= start) today += 1;
    }
    return { sent, replies, interviews, today };
  }
}

function draftFrom(row: unknown): OutreachDraft | null {
  if (!row || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  const stage = text(record.stage);
  const confidence = text(record.confidence);
  if (stage !== "draft" && stage !== "edit") return null;
  if (confidence !== "published" && confidence !== "unconfirmed" && confidence !== "none") return null;
  return {
    userJid: text(record.user_jid),
    company: text(record.company),
    role: text(record.role),
    url: text(record.url),
    email: text(record.email),
    confidence,
    provenance: text(record.provenance),
    subject: text(record.subject),
    body: text(record.body),
    stage,
    updatedAt: numberValue(record.updated_at),
  };
}

function threadFrom(row: unknown): OutreachThread | null {
  if (!row || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  const status = text(record.status);
  if (status !== "open" && status !== "replied" && status !== "interview" && status !== "cancelled" && status !== "done") {
    return null;
  }
  return {
    id: numberValue(record.id),
    userJid: text(record.user_jid),
    company: text(record.company),
    role: text(record.role),
    email: text(record.email),
    subject: text(record.subject),
    body: text(record.body),
    gmailThreadId: text(record.gmail_thread_id),
    gmailMessageId: text(record.gmail_message_id),
    sentAt: numberValue(record.sent_at),
    followupsSent: numberValue(record.followups_sent),
    status,
    updatedAt: numberValue(record.updated_at),
    followupOk: record.followup_ok === undefined ? -1 : numberValue(record.followup_ok),
    lastCheckedAt: numberValue(record.last_checked_at),
  };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberValue(value: unknown): number {
  return typeof value === "number" || typeof value === "bigint" ? Number(value) : 0;
}
