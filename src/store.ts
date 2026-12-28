import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import { assertNever } from "./assert-never.js";
import type { StudentLanguage } from "./chat/language.js";
import type { GeoHit } from "./geo/nominatim.js";
import { jidUser } from "./jid.js";
import { classifyFire, snoozeFireAt, type ReminderDraft, type ReminderKind, type ReminderView } from "./reminders/schedule.js";
import type { StoredPoll } from "./whatsapp/interactive.js";
import { knownEducation } from "./opportunities/student.js";
import type {
  AccessFlag,
  CatalogListing,
  EducationLevel,
  OpportunityType,
  RemoteMode,
  WorkAuth,
} from "./opportunities/types.js";
import { sanitizeIdentity } from "./commands/profile.js";
import { reusableAnswers } from "./profile/facts.js";
import { NEW_PROFILE_COLUMNS, fieldSpec, PROFILE_FIELDS, isSecretLabel, type ProfileFieldSpec, type ProfileSource } from "./profile/fields.js";
import { FORM_FIELD_KEYS, type FormFieldKey, type NeededField } from "./jobs/form.js";
import { parseStoredDraft, type SearchDraft } from "./jobs/search-draft.js";
import { atsOf, scrub, type EventInput } from "./report/events.js";
import { WALL_SUMMARY } from "./jobs/apply-wall.js";
import { addBucket, emptyCounts, hashUser, recentDays, utcDay, type TrafficHit, type TrafficSnapshot } from "./stats/traffic.js";
import type {
  ApplicationRecord,
  ApplicationStatus,
  Listing,
  ListingDraft,
  Profile,
  ReplyBind,
  SavedSearch,
} from "./types.js";

/** Saved searches and chat filters belong to one JID and are ignored after this. */
/**
 * Fill-first applications: "await" fills the form and waits for the student's ok on a
 * screenshot; "approved" means the student already said yes, so a re-fill submits.
 */
export type FillFirst = "off" | "await" | "approved";
const FILL_FIRST_CODE: Record<FillFirst, number> = { off: 0, await: 1, approved: 2 };
function fillFirstFrom(value: unknown): FillFirst {
  const code = Number(value ?? 0);
  return code === 1 ? "await" : code === 2 ? "approved" : "off";
}

/** A running application with no update for this long no longer holds the one-at-a-time slot. */
const STALE_APPLY_LOCK_MS = 3 * 60 * 60 * 1000;
const SAVED_STATE_TTL_MS = 6 * 60 * 60 * 1000;
/** Sent list and summary ids stay lookupable for a week. */
const OUTBOUND_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const POLL_TTL_MS = OUTBOUND_TTL_MS;

export interface OutboundRef {
  messageId: string;
  chatJid: string;
  kind: ReplyBind["kind"];
  searchId: string;
  applicationId: string;
  createdAt: number;
}

export type ApplyStage = "need_cv" | "cv_review" | "fields";

export interface ApplyIntake {
  userJid: string;
  url: string;
  title: string;
  company: string;
  location: string;
  fields: NeededField[];
  extras: Record<string, string>;
  eligibilityNote: string;
  createdAt: number;
  /** need_cv waits for a file, cv_review waits for a correction, fields collects the form. */
  stage: ApplyStage;
  /** The student said they have no CV for this application. */
  cvDeclined: boolean;
  /** Catalog or saved-page listing this application belongs to. */
  listingId: string;
}

export interface ChatFilters {
  type: OpportunityType | null;
  country: string;
  level: EducationLevel | null;
  location: string;
  remote: boolean;
}

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS profiles (
  user_jid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  cv_url TEXT NOT NULL,
  skills TEXT NOT NULL,
  education TEXT NOT NULL DEFAULT 'bsc',
  study_year INTEGER,
  field TEXT NOT NULL DEFAULT '',
  based_country TEXT NOT NULL DEFAULT '',
  nationality TEXT NOT NULL DEFAULT '',
  work_auth TEXT NOT NULL DEFAULT 'unknown',
  wants_remote INTEGER,
  experience TEXT NOT NULL DEFAULT '',
  cv_token TEXT NOT NULL DEFAULT '',
  cv_file_name TEXT NOT NULL DEFAULT '',
  cv_mime TEXT NOT NULL DEFAULT '',
  school TEXT NOT NULL DEFAULT '',
  graduation_year INTEGER,
  city TEXT NOT NULL DEFAULT '',
  links TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS searches (
  id TEXT PRIMARY KEY,
  user_jid TEXT NOT NULL,
  role TEXT NOT NULL,
  location TEXT NOT NULL,
  query TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY,
  search_id TEXT NOT NULL,
  rank INTEGER NOT NULL,
  title TEXT NOT NULL,
  site_name TEXT NOT NULL,
  url TEXT NOT NULL,
  snippet TEXT NOT NULL,
  FOREIGN KEY (search_id) REFERENCES searches(id)
);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  user_jid TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  status TEXT NOT NULL,
  run_id TEXT,
  summary TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  proof_path TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (listing_id) REFERENCES listings(id)
);

CREATE TABLE IF NOT EXISTS decision_cache (
  cache_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  listing_key TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_actions (
  user_jid TEXT PRIMARY KEY,
  application_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS searches_user_created ON searches(user_jid, created_at DESC);
CREATE INDEX IF NOT EXISTS listings_search_rank ON listings(search_id, rank);
CREATE INDEX IF NOT EXISTS applications_user_created ON applications(user_jid, created_at DESC);
CREATE INDEX IF NOT EXISTS applications_status ON applications(status);

CREATE TABLE IF NOT EXISTS catalog (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  organisation TEXT NOT NULL,
  url TEXT NOT NULL,
  type TEXT NOT NULL,
  field TEXT NOT NULL,
  skills_json TEXT NOT NULL,
  country TEXT NOT NULL,
  city TEXT NOT NULL,
  remote TEXT NOT NULL,
  visa TEXT NOT NULL,
  international TEXT NOT NULL,
  education_json TEXT NOT NULL,
  final_year_only INTEGER NOT NULL,
  student_eligible INTEGER NOT NULL,
  deadline_at INTEGER,
  snippet TEXT NOT NULL,
  active INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  UNIQUE(source_id, external_id)
);

CREATE INDEX IF NOT EXISTS catalog_rankable ON catalog(active, student_eligible);
CREATE INDEX IF NOT EXISTS catalog_source ON catalog(source_id);

CREATE TABLE IF NOT EXISTS chat_memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_jid TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS apply_intake (
  user_jid TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  extras_json TEXT NOT NULL,
  eligibility_note TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  stage TEXT NOT NULL DEFAULT 'fields',
  cv_declined INTEGER NOT NULL DEFAULT 0,
  listing_id TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS cv_prompt (
  user_jid TEXT PRIMARY KEY,
  prompted INTEGER NOT NULL DEFAULT 0,
  declined INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS chat_memory_user ON chat_memory(user_jid, id);

CREATE TABLE IF NOT EXISTS traffic_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS traffic_users (
  user_hash TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS traffic_days (
  day TEXT NOT NULL,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, bucket)
);

CREATE TABLE IF NOT EXISTS chat_filters (
  user_jid TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  remote INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS apply_queue (
  application_id TEXT PRIMARY KEY,
  user_jid TEXT NOT NULL,
  enqueued_at INTEGER NOT NULL,
  started_at INTEGER,
  provider TEXT NOT NULL DEFAULT '',
  fallback_used INTEGER NOT NULL DEFAULT 0,
  extras_json TEXT NOT NULL DEFAULT '{}',
  upload_cv INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS apply_queue_wait ON apply_queue (started_at, enqueued_at);

CREATE TABLE IF NOT EXISTS apply_kept (
  application_id TEXT PRIMARY KEY,
  extras_json TEXT NOT NULL DEFAULT '{}',
  upload_cv INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS apply_usage (
  application_id TEXT PRIMARY KEY,
  user_jid TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS apply_usage_user ON apply_usage (user_jid, created_at);

CREATE TABLE IF NOT EXISTS apply_outcomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  success INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_seen (
  jid TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  updates_off INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS announcements_sent (
  version TEXT PRIMARY KEY,
  sent_at INTEGER NOT NULL,
  delivered INTEGER NOT NULL,
  skipped INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS search_drafts (
  user_jid TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_notes (
  user_jid TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_jid, note)
);

CREATE TABLE IF NOT EXISTS outbound_refs (
  message_id TEXT PRIMARY KEY,
  chat_jid TEXT NOT NULL,
  kind TEXT NOT NULL,
  search_id TEXT NOT NULL DEFAULT '',
  application_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS outbound_refs_chat ON outbound_refs(chat_jid, created_at DESC);

CREATE TABLE IF NOT EXISTS polls (
  id TEXT PRIMARY KEY,
  chat_jid TEXT NOT NULL,
  creator_jid TEXT NOT NULL,
  secret BLOB NOT NULL,
  options_json TEXT NOT NULL,
  creator_jids_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS poll_votes (
  poll_id TEXT NOT NULL,
  voter_key TEXT NOT NULL,
  selection TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (poll_id, voter_key)
);

CREATE TABLE IF NOT EXISTS chat_prefs (
  chat_jid TEXT PRIMARY KEY,
  polls TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  user_jid TEXT NOT NULL,
  user_key TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  url TEXT NOT NULL,
  place TEXT NOT NULL,
  fire_at INTEGER NOT NULL,
  time_zone TEXT NOT NULL,
  language TEXT NOT NULL,
  status TEXT NOT NULL,
  card_sent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS reminders_due ON reminders(status, fire_at);
CREATE INDEX IF NOT EXISTS reminders_user ON reminders(user_key, status);

CREATE TABLE IF NOT EXISTS geocodes (
  query TEXT PRIMARY KEY,
  lat REAL,
  lon REAL,
  name TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 0,
  found INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS location_pins (
  user_jid TEXT NOT NULL,
  job_key TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (user_jid, job_key)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  student TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  ms INTEGER,
  detail TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS events_ts ON events (ts);

CREATE TABLE IF NOT EXISTS profile_meta (
  user_jid TEXT NOT NULL,
  field TEXT NOT NULL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_jid, field)
);

CREATE TABLE IF NOT EXISTS profile_facts (
  user_jid TEXT NOT NULL,
  fact_key TEXT NOT NULL,
  label TEXT NOT NULL,
  value TEXT NOT NULL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_jid, fact_key)
);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS people_cache (
  cache_key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS people_usage (
  user_jid TEXT NOT NULL,
  used_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS people_last (
  user_jid TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  shown_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS morning_picks (
  user_jid TEXT PRIMARY KEY,
  enabled INTEGER,
  last_sent_day TEXT NOT NULL DEFAULT '',
  sends INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS morning_seen (
  user_jid TEXT NOT NULL,
  item_key TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (user_jid, item_key)
);

CREATE TABLE IF NOT EXISTS morning_cache (
  cache_key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS morning_usage (
  day TEXT PRIMARY KEY,
  queries INTEGER NOT NULL
);
`;

const APPLICATION_SELECT = `
SELECT
  a.id, a.user_jid, a.listing_id, a.status, a.run_id, a.summary,
  a.created_at, a.updated_at, a.attempts, a.source_message_id, a.source_chat_jid, a.proof_path,
  l.title, l.url, l.site_name, l.rank
FROM applications a
JOIN listings l ON l.id = a.listing_id
`;

export class Store {
  private constructor(private readonly db: DatabaseSync) {}

  private trafficSalt(): string {
    const existing = this.db.prepare("SELECT value FROM traffic_meta WHERE key = 'salt'").get();
    const saved = existing ? text(existing, "value") : "";
    if (saved) return saved;
    const salt = randomBytes(32).toString("hex");
    this.db.prepare("INSERT OR IGNORE INTO traffic_meta (key, value) VALUES ('salt', ?)").run(salt);
    const row = this.db.prepare("SELECT value FROM traffic_meta WHERE key = 'salt'").get();
    return text(row ?? {}, "value") || salt;
  }

  static open(path: string): Store {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec("PRAGMA foreign_keys = ON");
    if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
    db.exec(SCHEMA);
    migrateProfiles(db);
    migrateApplications(db);
    migrateListings(db);
    migrateCatalog(db);
    migrateApplyIntake(db);
    migrateApplyQueue(db);
    migrateProfileRecord(db);
    return new Store(db);
  }

  close(): void {
    this.db.close();
  }

  getProfile(userJid: string): Profile | null {
    const row = this.db.prepare("SELECT * FROM profiles WHERE user_jid = ?").get(userJid);
    if (!row) return null;
    const profile = profileFrom(row);
    const clean = sanitizeIdentity(profile);
    if (clean.name === profile.name && clean.email === profile.email && clean.phone === profile.phone) return profile;
    const next = { ...profile, name: clean.name, email: clean.email, phone: clean.phone };
    this.saveProfile(next);
    return next;
  }

  /** Writes the core profile columns. New-style fields (roles, links, pay, ...) are left as they are. */
  saveProfile(profile: Profile, source: ProfileSource = "chat"): void {
    const before = this.db.prepare("SELECT * FROM profiles WHERE user_jid = ?").get(profile.userJid) as
      | Record<string, SQLOutputValue>
      | undefined;
    this.db
      .prepare(
        `INSERT INTO profiles (
           user_jid, name, email, phone, cv_url, skills, education, study_year, field,
           based_country, nationality, work_auth, wants_remote, experience, cv_token,
           cv_file_name, cv_mime, school, graduation_year, city, links, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_jid) DO UPDATE SET
           name = excluded.name,
           email = excluded.email,
           phone = excluded.phone,
           cv_url = excluded.cv_url,
           skills = excluded.skills,
           education = excluded.education,
           study_year = excluded.study_year,
           field = excluded.field,
           based_country = excluded.based_country,
           nationality = excluded.nationality,
           work_auth = excluded.work_auth,
           wants_remote = excluded.wants_remote,
           experience = excluded.experience,
           cv_token = excluded.cv_token,
           cv_file_name = excluded.cv_file_name,
           cv_mime = excluded.cv_mime,
           school = excluded.school,
           graduation_year = excluded.graduation_year,
           city = excluded.city,
           links = excluded.links,
           updated_at = excluded.updated_at`,
      )
      .run(
        profile.userJid,
        profile.name,
        profile.email,
        profile.phone,
        profile.cvUrl,
        profile.skills,
        profile.education,
        profile.studyYear,
        profile.field,
        profile.basedCountry,
        profile.nationality,
        profile.workAuth,
        remoteFlag(profile.wantsRemote),
        profile.experience,
        profile.cvToken,
        profile.cvFileName,
        profile.cvMime,
        profile.school ?? "",
        profile.graduationYear ?? null,
        profile.city ?? "",
        profile.links ?? "",
        profile.updatedAt,
      );
    const after = this.db.prepare("SELECT * FROM profiles WHERE user_jid = ?").get(profile.userJid) as Record<string, SQLOutputValue>;
    for (const spec of PROFILE_FIELDS) {
      const was = before ? before[spec.column] : undefined;
      const now = after[spec.column];
      if (!before && (now === null || now === "" || now === undefined || now === spec.blank)) continue;
      if (before && String(was ?? "") === String(now ?? "")) continue;
      this.noteProfileField(profile.userJid, spec.key, source, profile.updatedAt);
    }
  }

  private noteProfileField(userJid: string, field: string, source: ProfileSource, now: number): void {
    this.db
      .prepare(
        `INSERT INTO profile_meta (user_jid, field, source, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_jid, field) DO UPDATE SET source = excluded.source, updated_at = excluded.updated_at`,
      )
      .run(userJid, field, source, now);
  }

  /** Sets one profile column (already validated by the caller), creating the row when needed. */
  setProfileField(userJid: string, spec: ProfileFieldSpec, value: string | number | null, source: ProfileSource, now: number): void {
    if (!PROFILE_FIELDS.includes(spec) || !/^[a-z_]+$/.test(spec.column)) throw new Error(`Unknown profile column ${spec.column}`);
    this.db
      .prepare(
        `INSERT INTO profiles (user_jid, name, email, phone, cv_url, skills, updated_at) VALUES (?, '', '', '', '', '', ?)
         ON CONFLICT(user_jid) DO NOTHING`,
      )
      .run(userJid, now);
    this.db.prepare(`UPDATE profiles SET ${spec.column} = ?, updated_at = ? WHERE user_jid = ?`).run(value, now, userJid);
    if (value === null || value === "" || value === spec.blank) {
      this.db.prepare("DELETE FROM profile_meta WHERE user_jid = ? AND field = ?").run(userJid, spec.key);
    } else {
      this.noteProfileField(userJid, spec.key, source, now);
    }
  }

  forgetProfileField(userJid: string, spec: ProfileFieldSpec, now: number): void {
    if (spec.key === "cv") {
      this.db
        .prepare("UPDATE profiles SET cv_url = '', cv_token = '', cv_file_name = '', cv_mime = '', updated_at = ? WHERE user_jid = ?")
        .run(now, userJid);
      this.db.prepare("DELETE FROM profile_meta WHERE user_jid = ? AND field = 'cv'").run(userJid);
      return;
    }
    if (!this.db.prepare("SELECT 1 FROM profiles WHERE user_jid = ?").get(userJid)) return;
    this.setProfileField(userJid, spec, spec.blank, "chat", now);
  }

  profileMeta(userJid: string): Record<string, { source: ProfileSource; updatedAt: number }> {
    const rows = this.db.prepare("SELECT field, source, updated_at FROM profile_meta WHERE user_jid = ?").all(userJid) as Array<{
      field: string;
      source: string;
      updated_at: number;
    }>;
    const meta: Record<string, { source: ProfileSource; updatedAt: number }> = {};
    for (const row of rows) meta[String(row.field)] = { source: String(row.source) as ProfileSource, updatedAt: Number(row.updated_at) };
    return meta;
  }

  /** Reusable answers outside the fixed fields ("how did you hear about us", pronouns the student gave). Never secrets. */
  saveFact(userJid: string, fact: { key: string; label: string; value: string }, source: ProfileSource, now: number): boolean {
    const key = fact.key.trim().slice(0, 80);
    const value = fact.value.trim().slice(0, 300);
    if (!key || !value || isSecretLabel(fact.label) || isSecretLabel(key)) return false;
    this.db
      .prepare(
        `INSERT INTO profile_facts (user_jid, fact_key, label, value, source, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_jid, fact_key) DO UPDATE SET label = excluded.label, value = excluded.value, source = excluded.source, updated_at = excluded.updated_at`,
      )
      .run(userJid, key, fact.label.trim().slice(0, 120) || key, value, source, now);
    return true;
  }

  facts(userJid: string): Array<{ key: string; label: string; value: string; source: ProfileSource; updatedAt: number }> {
    const rows = this.db
      .prepare("SELECT fact_key, label, value, source, updated_at FROM profile_facts WHERE user_jid = ? ORDER BY updated_at DESC")
      .all(userJid) as Array<{ fact_key: string; label: string; value: string; source: string; updated_at: number }>;
    return rows.map((row) => ({
      key: String(row.fact_key),
      label: String(row.label),
      value: String(row.value),
      source: String(row.source) as ProfileSource,
      updatedAt: Number(row.updated_at),
    }));
  }

  forgetFact(userJid: string, key: string): boolean {
    return Number(this.db.prepare("DELETE FROM profile_facts WHERE user_jid = ? AND fact_key = ?").run(userJid, key).changes) > 0;
  }

  /** Admin list: newest first. */
  /** One report event. Student hashed, error scrubbed; never throws. */
  recordEvent(event: EventInput, now: number): void {
    try {
      const student = event.student ? hashUser(event.student, this.trafficSalt()).slice(0, 16) : "";
      const detail = event.detail ? JSON.stringify(event.detail).slice(0, 2_000) : "";
      this.db
        .prepare("INSERT INTO events (ts, student, type, source, outcome, error, ms, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(
          now,
          student,
          event.type,
          scrub(event.source ?? "", 60),
          scrub(event.outcome ?? "", 40),
          scrub(event.error ?? "", 160),
          typeof event.ms === "number" && Number.isFinite(event.ms) ? Math.round(event.ms) : null,
          detail,
        );
    } catch {
      // Reporting never breaks a turn.
    }
  }

  /** Raw, anonymized rows for the admin report. */
  /** Boards where a recent fill hit a captcha or login wall, keyed like wallKey(url). */
  walledApplyUrls(since: number): string[] {
    const rows = this.db
      .prepare(
        `SELECT l.url AS url, a.summary AS summary FROM applications a JOIN listings l ON l.id = a.listing_id
         WHERE a.status = 'failed' AND a.updated_at >= ? ORDER BY a.updated_at DESC LIMIT 500`,
      )
      .all(since) as Array<{ url: string; summary: string | null }>;
    return rows.filter((row) => WALL_SUMMARY.test(row.summary ?? "")).map((row) => row.url);
  }

  reportRows(since: number): ReportRows {
    const salt = this.trafficSalt();
    const hash = (jid: string) => hashUser(jid, salt).slice(0, 16);
    const searches = (
      this.db
        .prepare(
          `SELECT s.id AS id, s.user_jid AS user_jid, s.role AS role, s.location AS location, s.created_at AS at,
             (SELECT COUNT(*) FROM listings l WHERE l.search_id = s.id) AS results,
             (SELECT COUNT(*) FROM applications a JOIN listings l ON l.id = a.listing_id WHERE l.search_id = s.id) AS picked
           FROM searches s WHERE s.created_at >= ? ORDER BY s.created_at`,
        )
        .all(since) as Array<{ id: string; user_jid: string; role: string; location: string; at: number; results: number; picked: number }>
    ).map((row) => ({
      student: hash(row.user_jid),
      role: scrub(row.role, 60),
      location: scrub(row.location, 60),
      at: Number(row.at),
      results: Number(row.results),
      picked: Number(row.picked) > 0,
    }));
    const applications = (
      this.db
        .prepare(
          `SELECT a.user_jid AS user_jid, a.status AS status, a.summary AS summary, a.created_at AS at, a.updated_at AS updated, l.url AS url
           FROM applications a JOIN listings l ON l.id = a.listing_id WHERE a.created_at >= ? OR a.updated_at >= ? ORDER BY a.created_at`,
        )
        .all(since, since) as Array<{ user_jid: string; status: string; summary: string | null; at: number; updated: number; url: string }>
    ).map((row) => ({
      student: hash(row.user_jid),
      status: row.status,
      error: row.status === "failed" ? scrub(row.summary ?? "", 160) : "",
      at: Number(row.at),
      updated: Number(row.updated),
      ats: atsOf(row.url),
    }));
    const events = this.db
      .prepare("SELECT ts, student, type, source, outcome, error, ms, detail FROM events WHERE ts >= ? ORDER BY ts")
      .all(since) as unknown as ReportRows["events"];
    const first = this.db.prepare("SELECT MIN(ts) AS ts FROM events").get() as { ts: number | null } | undefined;
    const firstSearch = this.db.prepare("SELECT MIN(created_at) AS ts FROM searches").get() as { ts: number | null } | undefined;
    return {
      searches,
      applications,
      events: events.map((row) => ({ ...row, ts: Number(row.ts), ms: row.ms === null ? null : Number(row.ms) })),
      trackingSince: first?.ts ? Number(first.ts) : null,
      historySince: firstSearch?.ts ? Number(firstSearch.ts) : null,
    };
  }

  listProfiles(limit = 500): Profile[] {
    const rows = this.db.prepare("SELECT * FROM profiles ORDER BY updated_at DESC LIMIT ?").all(limit) as Array<Record<string, SQLOutputValue>>;
    return rows.map((row) => profileFrom(row));
  }


  upsertCatalog(listings: readonly CatalogListing[]): void {
    if (listings.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO catalog (
         id, source_id, external_id, title, organisation, url, type, field, skills_json,
         country, city, remote, visa, international, education_json, final_year_only,
         student_eligible, deadline_at, posted_at, commitment, summary, snippet, active, fetched_at, pay
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id, external_id) DO UPDATE SET
         id = excluded.id,
         title = excluded.title,
         organisation = excluded.organisation,
         url = excluded.url,
         type = excluded.type,
         field = excluded.field,
         skills_json = excluded.skills_json,
         country = excluded.country,
         city = excluded.city,
         remote = excluded.remote,
         visa = excluded.visa,
         international = excluded.international,
         education_json = excluded.education_json,
         final_year_only = excluded.final_year_only,
         student_eligible = excluded.student_eligible,
         deadline_at = excluded.deadline_at,
         posted_at = excluded.posted_at,
         commitment = excluded.commitment,
         summary = excluded.summary,
         snippet = excluded.snippet,
         active = excluded.active,
         fetched_at = excluded.fetched_at,
         pay = excluded.pay`,
    );
    this.transaction(() => {
      for (const listing of listings) {
        stmt.run(
          listing.id,
          listing.sourceId,
          listing.externalId,
          listing.title,
          listing.organisation,
          listing.url,
          listing.type,
          listing.field,
          JSON.stringify(listing.skills),
          listing.country,
          listing.city,
          listing.remote,
          listing.visa,
          listing.international,
          JSON.stringify(listing.educationLevels),
          listing.finalYearOnly ? 1 : 0,
          listing.studentEligible ? 1 : 0,
          listing.deadlineAt,
          listing.postedAt,
          listing.commitment,
          listing.summary,
          listing.snippet,
          listing.active ? 1 : 0,
          listing.fetchedAt,
          listing.pay ?? "",
        );
      }
    });
  }

  /** Drops active rows whose source is no longer in the catalog list. */
  retireSources(activeIds: readonly string[], now: number): void {
    const keep = new Set(activeIds);
    const rows = this.db.prepare("SELECT DISTINCT source_id FROM catalog WHERE active = 1").all();
    for (const row of rows) {
      const id = text(row, "source_id");
      if (!keep.has(id)) this.deactivateMissing(id, [], now);
    }
  }

  /** Turns catalog rows off when their posting link is dead. */
  deactivateCatalog(ids: readonly string[], now: number): void {
    const unique = [...new Set(ids.filter((id) => id.length > 0))];
    if (unique.length === 0) return;
    const stmt = this.db.prepare("UPDATE catalog SET active = 0, fetched_at = ? WHERE id = ? AND active = 1");
    this.transaction(() => {
      for (const id of unique) stmt.run(now, id);
    });
  }

  deactivateMissing(sourceId: string, externalIds: readonly string[], now: number): void {
    const keep = new Set(externalIds);
    const rows = this.db.prepare("SELECT external_id FROM catalog WHERE source_id = ? AND active = 1").all(sourceId);
    const drop = rows.map((row) => text(row, "external_id")).filter((id) => !keep.has(id));
    if (drop.length === 0) return;
    const stmt = this.db.prepare(
      "UPDATE catalog SET active = 0, fetched_at = ? WHERE source_id = ? AND external_id = ?",
    );
    this.transaction(() => {
      for (const externalId of drop) stmt.run(now, sourceId, externalId);
    });
  }

  profileByCvToken(token: string): { fileName: string } | null {
    if (!/^[a-f0-9]{32}$/.test(token)) return null;
    const row = this.db.prepare("SELECT cv_file_name FROM profiles WHERE cv_token = ?").get(token);
    if (!row) return null;
    return { fileName: text(row, "cv_file_name") || "cv" };
  }

  /** Counts one inbound message. Stores a salted hash of the sender, never the JID or the text. */
  recordTraffic(hit: TrafficHit): void {
    const sender = hit.senderJid.trim();
    if (!sender) return;
    const hash = hashUser(sender, this.trafficSalt());
    const day = utcDay(hit.at);
    const buckets = ["messages", hit.isGroup ? "groups" : "dms"];
    if (hit.isGroup && hit.community) buckets.push("community");
    this.transaction(() => {
      this.db.prepare("INSERT OR IGNORE INTO traffic_users (user_hash) VALUES (?)").run(hash);
      const bump = this.db.prepare(
        `INSERT INTO traffic_days (day, bucket, count) VALUES (?, ?, 1)
         ON CONFLICT(day, bucket) DO UPDATE SET count = count + 1`,
      );
      for (const bucket of buckets) bump.run(day, bucket);
    });
  }

  trafficSnapshot(now: number): TrafficSnapshot {
    const usersRow = this.db.prepare("SELECT COUNT(*) AS n FROM traffic_users").get();
    const rows = this.db.prepare("SELECT day, bucket, count FROM traffic_days").all();
    const all = emptyCounts();
    const today = emptyCounts();
    const week = emptyCounts();
    const todayKey = utcDay(now);
    const weekKeys = new Set(recentDays(now, 7));
    for (const row of rows) {
      const day = text(row, "day");
      const bucket = text(row, "bucket");
      const count = integer(row, "count");
      addBucket(all, bucket, count);
      if (day === todayKey) addBucket(today, bucket, count);
      if (weekKeys.has(day)) addBucket(week, bucket, count);
    }
    return {
      users: integer(usersRow ?? {}, "n"),
      messages: all.messages,
      dms: all.dms,
      groups: all.groups,
      community: all.community,
      today,
      week,
    };
  }

  deleteStudent(userJid: string): void {
    const hash = hashUser(userJid, this.trafficSalt());
    this.transaction(() => {
      this.db.prepare("DELETE FROM events WHERE student = ?").run(hash.slice(0, 16));
      this.db.prepare("DELETE FROM traffic_users WHERE user_hash = ?").run(hash);
      this.db
        .prepare(
          `DELETE FROM outbound_refs
           WHERE chat_jid = ?
              OR search_id IN (SELECT id FROM searches WHERE user_jid = ?)
              OR application_id IN (SELECT id FROM applications WHERE user_jid = ?)`,
        )
        .run(userJid, userJid, userJid);
      this.db.prepare("DELETE FROM pending_actions WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM applications WHERE user_jid = ?").run(userJid);
      this.db
        .prepare("DELETE FROM listings WHERE search_id IN (SELECT id FROM searches WHERE user_jid = ?)")
        .run(userJid);
      this.db.prepare("DELETE FROM searches WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM profiles WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM chat_memory WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM chat_filters WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM search_drafts WHERE user_jid = ?").run(userJid);
      this.db
        .prepare("DELETE FROM user_notes WHERE user_jid = ? OR user_jid = ? OR user_jid = ?")
        .run(userJid, profileNoteKey(userJid), phoneNoteJid(userJid));
      this.db.prepare("DELETE FROM apply_intake WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM cv_prompt WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM apply_queue WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM apply_usage WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM people_usage WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM profile_meta WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM profile_facts WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM people_last WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM chat_seen WHERE jid = ?").run(userJid);
      const userKey = jidUser(userJid) || userJid;
      this.db.prepare("DELETE FROM reminders WHERE user_key = ? OR user_jid = ?").run(userKey, userJid);
      this.db.prepare("DELETE FROM location_pins WHERE user_jid = ? OR user_jid = ?").run(userKey, userJid);
    });
  }

  /** Cached Context.dev people results (public work info only), or null when missing or older than maxAgeMs. */
  peopleCache(key: string, now: number, maxAgeMs: number): string | null {
    const row = this.db.prepare("SELECT payload, fetched_at FROM people_cache WHERE cache_key = ?").get(key) as
      | { payload: string; fetched_at: number }
      | undefined;
    if (!row || now - Number(row.fetched_at) > maxAgeMs) return null;
    return String(row.payload);
  }

  savePeopleCache(key: string, payload: string, now: number, maxAgeMs: number): void {
    this.db.prepare("DELETE FROM people_cache WHERE fetched_at < ?").run(now - maxAgeMs);
    this.db
      .prepare(
        "INSERT INTO people_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at",
      )
      .run(key, payload, now);
  }

  peopleLookupsSince(userJid: string, since: number): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM people_usage WHERE user_jid = ? AND used_at >= ?").get(userJid, since) as
      | { n: number }
      | undefined;
    return Number(row?.n ?? 0);
  }

  notePeopleLookup(userJid: string, now: number): void {
    this.db.prepare("DELETE FROM people_usage WHERE used_at < ?").run(now - 3 * 24 * 60 * 60 * 1000);
    this.db.prepare("INSERT INTO people_usage (user_jid, used_at) VALUES (?, ?)").run(userJid, now);
  }

  saveLastPeople(userJid: string, payload: string, now: number): void {
    this.db
      .prepare(
        "INSERT INTO people_last (user_jid, payload, shown_at) VALUES (?, ?, ?) ON CONFLICT(user_jid) DO UPDATE SET payload = excluded.payload, shown_at = excluded.shown_at",
      )
      .run(userJid, payload, now);
  }

  lastPeople(userJid: string): string | null {
    const row = this.db.prepare("SELECT payload FROM people_last WHERE user_jid = ?").get(userJid) as { payload: string } | undefined;
    return row ? String(row.payload) : null;
  }

  enqueueApply(
    applicationId: string,
    userJid: string,
    now: number,
    extras: Readonly<Record<string, string>> = {},
    uploadField = false,
    fillFirst: FillFirst = "off",
  ): void {
    this.db
      .prepare(
        `INSERT INTO apply_queue (application_id, user_jid, enqueued_at, started_at, provider, fallback_used, extras_json, upload_cv, fill_first)
         VALUES (?, ?, ?, NULL, '', 0, ?, ?, ?)
         ON CONFLICT(application_id) DO NOTHING`,
      )
      .run(applicationId, userJid, now, JSON.stringify(extras), uploadField ? 1 : 0, FILL_FIRST_CODE[fillFirst]);
  }

  noteApplyUse(userJid: string, applicationId: string, now: number): void {
    this.db
      .prepare("INSERT OR IGNORE INTO apply_usage (application_id, user_jid, created_at) VALUES (?, ?, ?)")
      .run(applicationId, userJid, now);
  }

  forgetApplyUse(applicationId: string): void {
    this.db.prepare("DELETE FROM apply_usage WHERE application_id = ?").run(applicationId);
  }

  applyUseExists(applicationId: string): boolean {
    const row = this.db.prepare("SELECT 1 AS ok FROM apply_usage WHERE application_id = ?").get(applicationId);
    return Boolean(row);
  }

  saveApplyExtras(applicationId: string, extras: Readonly<Record<string, string>>): void {
    this.db.prepare("UPDATE apply_queue SET extras_json = ? WHERE application_id = ?").run(JSON.stringify(extras), applicationId);
  }

  applyUsesSince(userJid: string, since: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS total FROM apply_usage WHERE user_jid = ? AND created_at >= ?")
      .get(userJid, since);
    return row ? integer(row, "total") : 0;
  }

  /**
   * The student's one live apply slot. A queue row whose application already ended
   * (cancelled, failed, submitted, or gone) is a stale lock: drop it instead of blocking.
   */
  activeApply(userJid: string, now: number = Date.now()): { applicationId: string } | null {
    const rows = this.db
      .prepare(
        `SELECT q.application_id AS application_id, a.status AS status, a.updated_at AS updated_at
         FROM apply_queue q LEFT JOIN applications a ON a.id = q.application_id
         WHERE q.user_jid = ? ORDER BY q.enqueued_at ASC`,
      )
      .all(userJid) as Array<Record<string, SQLOutputValue>>;
    for (const row of rows) {
      const id = text(row, "application_id");
      const status = row.status === null || row.status === undefined ? "" : String(row.status);
      const updatedAt = typeof row.updated_at === "number" ? row.updated_at : Number(row.updated_at ?? 0);
      const live = status === "running" || status === "awaiting_confirm";
      if (live && now - updatedAt < STALE_APPLY_LOCK_MS) return { applicationId: id };
      if (live) this.markApplication(id, "failed", "Stopped: no progress for hours.", now);
      this.finishApply(id);
    }
    return null;
  }

  applyTicket(applicationId: string): {
    applicationId: string;
    userJid: string;
    startedAt: number | null;
    provider: string;
    fallbackUsed: boolean;
    extras: Record<string, string>;
    uploadField: boolean;
    fillFirst: FillFirst;
  } | null {
    const row = this.db.prepare("SELECT * FROM apply_queue WHERE application_id = ?").get(applicationId);
    if (!row) return null;
    const started = integer(row, "started_at");
    return {
      applicationId: text(row, "application_id"),
      userJid: text(row, "user_jid"),
      startedAt: started > 0 ? started : null,
      provider: text(row, "provider"),
      fallbackUsed: integer(row, "fallback_used") === 1,
      extras: parseStringMap(text(row, "extras_json")),
      uploadField: integer(row, "upload_cv") === 1,
      fillFirst: fillFirstFrom(row.fill_first),
    };
  }

  runningApplyCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS total FROM apply_queue WHERE started_at IS NOT NULL").get();
    return row ? integer(row, "total") : 0;
  }

  nextWaitingApply(): { applicationId: string; userJid: string } | null {
    const row = this.db
      .prepare("SELECT application_id, user_jid FROM apply_queue WHERE started_at IS NULL ORDER BY enqueued_at ASC LIMIT 1")
      .get();
    if (!row) return null;
    return { applicationId: text(row, "application_id"), userJid: text(row, "user_jid") };
  }

  applyQueuePosition(applicationId: string): number {
    const mine = this.db.prepare("SELECT enqueued_at, started_at FROM apply_queue WHERE application_id = ?").get(applicationId);
    if (!mine || integer(mine, "started_at") > 0) return 1;
    const row = this.db
      .prepare("SELECT COUNT(*) AS total FROM apply_queue WHERE started_at IS NULL AND enqueued_at <= ?")
      .get(integer(mine, "enqueued_at"));
    return Math.max(1, row ? integer(row, "total") : 1);
  }

  markApplyStarted(applicationId: string, provider: string, now: number, fallbackUsed: boolean): void {
    this.db
      .prepare("UPDATE apply_queue SET started_at = ?, provider = ?, fallback_used = ? WHERE application_id = ?")
      .run(now, provider, fallbackUsed ? 1 : 0, applicationId);
  }

  setFillFirst(applicationId: string, fillFirst: FillFirst): void {
    this.db.prepare("UPDATE apply_queue SET fill_first = ? WHERE application_id = ?").run(FILL_FIRST_CODE[fillFirst], applicationId);
  }

  finishApply(applicationId: string): void {
    // Keep the student's answers so a retry refills the same form without asking again.
    this.db
      .prepare(
        "INSERT OR REPLACE INTO apply_kept (application_id, extras_json, upload_cv) SELECT application_id, extras_json, upload_cv FROM apply_queue WHERE application_id = ?",
      )
      .run(applicationId);
    this.db.prepare("DELETE FROM apply_queue WHERE application_id = ?").run(applicationId);
  }

  /** Answers kept from the last run of an application, for a retry. */
  keptApply(applicationId: string): { extras: Record<string, string>; uploadField: boolean } {
    const row = this.db.prepare("SELECT extras_json, upload_cv FROM apply_kept WHERE application_id = ?").get(applicationId) as
      | { extras_json: string; upload_cv: number }
      | undefined;
    if (!row) return { extras: {}, uploadField: false };
    let extras: Record<string, string> = {};
    try {
      const parsed = JSON.parse(row.extras_json) as unknown;
      if (parsed && typeof parsed === "object") extras = parsed as Record<string, string>;
    } catch {
      extras = {};
    }
    return { extras, uploadField: row.upload_cv === 1 };
  }

  recordApplyOutcome(provider: string, success: boolean, now: number): void {
    this.db.prepare("INSERT INTO apply_outcomes (provider, success, created_at) VALUES (?, ?, ?)").run(provider, success ? 1 : 0, now);
  }

  touchChat(jid: string, kind: "dm" | "group", now: number): void {
    this.db
      .prepare(
        `INSERT INTO chat_seen (jid, kind, last_seen, updates_off) VALUES (?, ?, ?, 0)
         ON CONFLICT(jid) DO UPDATE SET last_seen = excluded.last_seen, kind = excluded.kind`,
      )
      .run(jid, kind, now);
  }

  setUpdates(jid: string, enabled: boolean, now: number): void {
    this.db
      .prepare(
        `INSERT INTO chat_seen (jid, kind, last_seen, updates_off) VALUES (?, 'dm', ?, ?)
         ON CONFLICT(jid) DO UPDATE SET updates_off = excluded.updates_off, last_seen = excluded.last_seen`,
      )
      .run(jid, now, enabled ? 0 : 1);
  }

  seenChats(): Array<{ jid: string; kind: "dm" | "group"; lastSeen: number; updatesOff: boolean }> {
    return this.db
      .prepare("SELECT jid, kind, last_seen, updates_off FROM chat_seen")
      .all()
      .map((row) => {
        const kind = text(row, "kind") === "group" ? "group" : "dm";
        return {
          jid: text(row, "jid"),
          kind,
          lastSeen: integer(row, "last_seen"),
          updatesOff: integer(row, "updates_off") === 1,
        };
      });
  }

  announcementSent(version: string): boolean {
    const row = this.db.prepare("SELECT version FROM announcements_sent WHERE version = ?").get(version);
    return Boolean(row);
  }

  saveAnnouncement(version: string, now: number, delivered: number, skipped: number): void {
    this.db
      .prepare(
        `INSERT INTO announcements_sent (version, sent_at, delivered, skipped) VALUES (?, ?, ?, ?)
         ON CONFLICT(version) DO NOTHING`,
      )
      .run(version, now, delivered, skipped);
  }

  getIntake(userJid: string): ApplyIntake | null {
    const row = this.db.prepare("SELECT * FROM apply_intake WHERE user_jid = ?").get(userJid);
    if (!row) return null;
    return {
      userJid: text(row, "user_jid"),
      url: text(row, "url"),
      title: text(row, "title"),
      company: text(row, "company"),
      location: text(row, "location"),
      fields: parseFields(text(row, "fields_json")),
      extras: parseExtras(text(row, "extras_json")),
      eligibilityNote: text(row, "eligibility_note"),
      createdAt: integer(row, "created_at"),
      stage: asStage(text(row, "stage")),
      cvDeclined: integer(row, "cv_declined") === 1,
      listingId: text(row, "listing_id"),
    };
  }

  saveIntake(intake: ApplyIntake): void {
    const before = this.db.prepare("SELECT url FROM apply_intake WHERE user_jid = ?").get(intake.userJid) as { url?: string } | undefined;
    if (!before || before.url !== intake.url) {
      this.recordEvent({ type: "apply_started", student: intake.userJid, source: atsOf(intake.url) }, intake.createdAt || Date.now());
    }
    this.db
      .prepare(
        `INSERT INTO apply_intake (
           user_jid, url, title, company, location, fields_json, extras_json, eligibility_note, created_at,
           stage, cv_declined, listing_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_jid) DO UPDATE SET
           url = excluded.url,
           title = excluded.title,
           company = excluded.company,
           location = excluded.location,
           fields_json = excluded.fields_json,
           extras_json = excluded.extras_json,
           eligibility_note = excluded.eligibility_note,
           created_at = excluded.created_at,
           stage = excluded.stage,
           cv_declined = excluded.cv_declined,
           listing_id = excluded.listing_id`,
      )
      .run(
        intake.userJid,
        intake.url,
        intake.title,
        intake.company,
        intake.location,
        JSON.stringify(intake.fields),
        JSON.stringify(intake.extras),
        intake.eligibilityNote,
        intake.createdAt,
        intake.stage,
        intake.cvDeclined ? 1 : 0,
        intake.listingId,
      );
  }

  cvPrompt(userJid: string): { prompted: boolean; declined: boolean } {
    const row = this.db.prepare("SELECT prompted, declined FROM cv_prompt WHERE user_jid = ?").get(userJid);
    if (!row) return { prompted: false, declined: false };
    return { prompted: integer(row, "prompted") === 1, declined: integer(row, "declined") === 1 };
  }

  markCvPrompt(userJid: string, patch: { prompted?: boolean; declined?: boolean }): void {
    const current = this.cvPrompt(userJid);
    const prompted = patch.prompted ?? current.prompted;
    const declined = patch.declined ?? current.declined;
    this.db
      .prepare(
        `INSERT INTO cv_prompt (user_jid, prompted, declined) VALUES (?, ?, ?)
         ON CONFLICT(user_jid) DO UPDATE SET prompted = excluded.prompted, declined = excluded.declined`,
      )
      .run(userJid, prompted ? 1 : 0, declined ? 1 : 0);
  }

  clearIntake(userJid: string): void {
    this.db.prepare("DELETE FROM apply_intake WHERE user_jid = ?").run(userJid);
  }

  setApplicationSource(id: string, messageId: string, chatJid: string): void {
    this.db
      .prepare("UPDATE applications SET source_message_id = ?, source_chat_jid = ? WHERE id = ?")
      .run(messageId, chatJid, id);
  }

  /** Last few spoken turns. Tool traces and contact details are not stored here. */
  recentChat(userJid: string, limit = 8): Array<{ role: "user" | "assistant"; content: string }> {
    const rows = this.db
      .prepare(
        `SELECT role, content FROM chat_memory WHERE user_jid = ? ORDER BY id DESC LIMIT ?`,
      )
      .all(userJid, limit);
    const turns: Array<{ role: "user" | "assistant"; content: string }> = [];
    for (const row of rows.reverse()) {
      const role = text(row, "role");
      if (role !== "user" && role !== "assistant") continue;
      turns.push({ role, content: text(row, "content") });
    }
    return turns;
  }

  hasUserNote(userJid: string, note: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS n FROM user_notes WHERE note = ? AND user_jid IN (?, ?, ?)")
      .get(note, userJid, profileNoteKey(userJid), phoneNoteJid(userJid));
    return row !== undefined;
  }

  /** True when this call stored the note. A second call for the same phone user id returns false. */
  addUserNote(userJid: string, note: string, now: number): boolean {
    const inserted = this.db
      .prepare(
        `INSERT INTO user_notes (user_jid, note, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_jid, note) DO NOTHING`,
      )
      .run(profileNoteKey(userJid), note, now);
    return Number(inserted.changes) > 0;
  }

  /** `maxAgeMs` defaults to the saved-state TTL. A search passes its session gap so last week's filters do not return. */
  getChatFilters(userJid: string, now?: number, maxAgeMs = SAVED_STATE_TTL_MS): ChatFilters | null {
    const row = this.db.prepare("SELECT * FROM chat_filters WHERE user_jid = ?").get(userJid) as
      | Record<string, SQLOutputValue>
      | undefined;
    if (!row) return null;
    if (now !== undefined && now - integer(row, "updated_at") > maxAgeMs) return null;
    const type = text(row, "type");
    const level = text(row, "level");
    return {
      type: type === "job" || type === "internship" || type === "opportunity" ? type : null,
      country: text(row, "country"),
      level: level === "ond" || level === "hnd" || level === "bsc" || level === "fresh_grad" ? level : null,
      location: text(row, "location"),
      remote: integer(row, "remote") === 1,
    };
  }

  getSearchDraft(userJid: string, now?: number): SearchDraft | null {
    const row = this.db.prepare("SELECT payload, updated_at FROM search_drafts WHERE user_jid = ?").get(userJid) as
      | Record<string, SQLOutputValue>
      | undefined;
    if (!row) return null;
    const updatedAt = integer(row, "updated_at");
    if (now !== undefined && now - updatedAt > SAVED_STATE_TTL_MS) return null;
    return parseStoredDraft(text(row, "payload"), updatedAt);
  }

  saveSearchDraft(userJid: string, draft: SearchDraft, now: number): void {
    this.db
      .prepare(
        `INSERT INTO search_drafts (user_jid, payload, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_jid) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
      )
      .run(userJid, JSON.stringify({ ...draft, updatedAt: now }), now);
  }

  saveChatFilters(userJid: string, filters: ChatFilters, now: number): void {
    this.db
      .prepare(
        `INSERT INTO chat_filters (user_jid, type, country, level, location, remote, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_jid) DO UPDATE SET
           type = excluded.type,
           country = excluded.country,
           level = excluded.level,
           location = excluded.location,
           remote = excluded.remote,
           updated_at = excluded.updated_at`,
      )
      .run(
        userJid,
        filters.type ?? "",
        filters.country,
        filters.level ?? "",
        filters.location,
        filters.remote ? 1 : 0,
        now,
      );
  }

  appendChat(userJid: string, userText: string, assistantText: string, now: number): void {
    const insert = this.db.prepare(
      `INSERT INTO chat_memory (user_jid, role, content, created_at) VALUES (?, ?, ?, ?)`,
    );
    this.transaction(() => {
      insert.run(userJid, "user", userText.slice(0, 500), now);
      insert.run(userJid, "assistant", assistantText.slice(0, 500), now);
      this.db
        .prepare(
          `DELETE FROM chat_memory WHERE user_jid = ? AND id NOT IN (
             SELECT id FROM chat_memory WHERE user_jid = ? ORDER BY id DESC LIMIT 8
           )`,
        )
        .run(userJid, userJid);
    });
  }

  listRankableCatalog(now: number, limit = 2000): CatalogListing[] {
    return this.db
      .prepare(
        `SELECT * FROM catalog
         WHERE active = 1 AND student_eligible = 1 AND (deadline_at IS NULL OR deadline_at >= ?)
         ORDER BY fetched_at DESC
         LIMIT ?`,
      )
      .all(now, limit)
      .map(catalogFrom);
  }

  saveSearch(input: {
    userJid: string;
    role: string;
    location: string;
    query: string;
    createdAt: number;
    listings: ListingDraft[];
  }): SavedSearch {
    const id = randomUUID();
    const listings: Listing[] = [];
    this.transaction(() => {
      this.db
        .prepare("INSERT INTO searches (id, user_jid, role, location, query, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, input.userJid, input.role, input.location, input.query, input.createdAt);
      const insert = this.db.prepare(
        `INSERT INTO listings (
           id, search_id, rank, title, site_name, url, snippet, place, deadline,
           posted_at, commitment, workplace, summary, pay
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      input.listings.forEach((listing, index) => {
        const listingId = randomUUID();
        const rank = index + 1;
        const place = listing.place ?? "";
        const deadline = listing.deadline ?? "";
        const postedAt = listing.postedAt ?? null;
        const commitment = listing.commitment ?? "";
        const workplace = listing.workplace ?? "";
        const summary = listing.summary ?? "";
        const pay = (listing.pay ?? "").slice(0, 60);
        insert.run(
          listingId,
          id,
          rank,
          listing.title,
          listing.siteName,
          listing.url,
          listing.snippet,
          place,
          deadline,
          postedAt,
          commitment,
          workplace,
          summary,
          pay,
        );
        listings.push({
          id: listingId,
          searchId: id,
          rank,
          title: listing.title,
          siteName: listing.siteName,
          url: listing.url,
          snippet: listing.snippet,
          place,
          deadline,
          postedAt,
          commitment,
          workplace,
          summary,
          pay,
        });
      });
    });
    return {
      id,
      userJid: input.userJid,
      role: input.role,
      location: input.location,
      query: input.query,
      createdAt: input.createdAt,
      listings,
    };
  }

  latestSearch(userJid: string, now?: number): SavedSearch | null {
    const row = this.db
      .prepare("SELECT * FROM searches WHERE user_jid = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(userJid);
    return this.savedSearch(row, now);
  }

  searchById(id: string, now?: number): SavedSearch | null {
    if (!id) return null;
    const row = this.db.prepare("SELECT * FROM searches WHERE id = ?").get(id);
    return this.savedSearch(row, now);
  }

  rememberOutbound(input: {
    messageId: string;
    chatJid: string;
    kind: ReplyBind["kind"];
    searchId: string;
    applicationId: string;
    now: number;
  }): void {
    const messageId = input.messageId.trim();
    if (!messageId) return;
    this.db
      .prepare(
        `INSERT INTO outbound_refs (message_id, chat_jid, kind, search_id, application_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(message_id) DO UPDATE SET
           chat_jid = excluded.chat_jid,
           kind = excluded.kind,
           search_id = excluded.search_id,
           application_id = excluded.application_id,
           created_at = excluded.created_at`,
      )
      .run(messageId, input.chatJid, input.kind, input.searchId, input.applicationId, input.now);
    this.db.prepare("DELETE FROM outbound_refs WHERE created_at < ?").run(input.now - OUTBOUND_TTL_MS);
  }

  savePoll(poll: StoredPoll): void {
    const id = poll.id.trim();
    if (!id || poll.secret.byteLength !== 32) return;
    this.db
      .prepare(
        `INSERT INTO polls (id, chat_jid, creator_jid, secret, options_json, creator_jids_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           chat_jid = excluded.chat_jid,
           creator_jid = excluded.creator_jid,
           secret = excluded.secret,
           options_json = excluded.options_json,
           creator_jids_json = excluded.creator_jids_json,
           created_at = excluded.created_at`,
      )
      .run(
        id,
        poll.chatJid,
        poll.creatorJid,
        poll.secret,
        JSON.stringify(poll.options),
        JSON.stringify(poll.creatorJids),
        poll.createdAt,
      );
    const cutoff = poll.createdAt - POLL_TTL_MS;
    this.db.prepare("DELETE FROM poll_votes WHERE poll_id IN (SELECT id FROM polls WHERE created_at < ?)").run(cutoff);
    this.db.prepare("DELETE FROM polls WHERE created_at < ?").run(cutoff);
  }

  getPoll(id: string, now?: number): StoredPoll | null {
    const pollId = id.trim();
    if (!pollId) return null;
    const row = this.db.prepare("SELECT * FROM polls WHERE id = ?").get(pollId);
    if (!row) return null;
    const createdAt = integer(row, "created_at");
    if (now !== undefined && now - createdAt > POLL_TTL_MS) return null;
    const secret = bytes(row, "secret");
    if (secret.byteLength !== 32) return null;
    return {
      id: text(row, "id"),
      chatJid: text(row, "chat_jid"),
      creatorJid: text(row, "creator_jid"),
      creatorJids: stringList(text(row, "creator_jids_json")),
      secret,
      options: pollOptions(text(row, "options_json")),
      createdAt,
    };
  }

  lastPollSelection(pollId: string, voterKey: string): string | null {
    const row = this.db
      .prepare("SELECT selection FROM poll_votes WHERE poll_id = ? AND voter_key = ?")
      .get(pollId, voterKey);
    if (!row) return null;
    return text(row, "selection");
  }

  rememberPollSelection(pollId: string, voterKey: string, selection: string, now: number): void {
    if (!pollId || !voterKey) return;
    this.db
      .prepare(
        `INSERT INTO poll_votes (poll_id, voter_key, selection, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(poll_id, voter_key) DO UPDATE SET
           selection = excluded.selection,
           updated_at = excluded.updated_at`,
      )
      .run(pollId, voterKey, selection, now);
  }

  chatPollsEnabled(chatJid: string): boolean | null {
    const row = this.db.prepare("SELECT polls FROM chat_prefs WHERE chat_jid = ?").get(chatJid);
    if (!row) return null;
    const value = text(row, "polls");
    if (value === "on") return true;
    if (value === "off") return false;
    return null;
  }

  setChatPolls(chatJid: string, enabled: boolean, now: number): void {
    const jid = chatJid.trim();
    if (!jid) return;
    this.db
      .prepare(
        `INSERT INTO chat_prefs (chat_jid, polls, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(chat_jid) DO UPDATE SET
           polls = excluded.polls,
           updated_at = excluded.updated_at`,
      )
      .run(jid, enabled ? "on" : "off", now);
  }

  outboundRef(messageId: string, now?: number): OutboundRef | null {
    const id = messageId.trim();
    if (!id) return null;
    const row = this.db.prepare("SELECT * FROM outbound_refs WHERE message_id = ?").get(id);
    if (!row) return null;
    const createdAt = integer(row, "created_at");
    if (now !== undefined && now - createdAt > OUTBOUND_TTL_MS) return null;
    const kind = asOutboundKind(text(row, "kind"));
    if (!kind) return null;
    return {
      messageId: text(row, "message_id"),
      chatJid: text(row, "chat_jid"),
      kind,
      searchId: text(row, "search_id"),
      applicationId: text(row, "application_id"),
      createdAt,
    };
  }

  private savedSearch(row: Record<string, SQLOutputValue> | undefined, now?: number): SavedSearch | null {
    if (!row) return null;
    const createdAt = integer(row, "created_at");
    if (now !== undefined && now - createdAt > SAVED_STATE_TTL_MS) return null;
    const id = text(row, "id");
    return {
      id,
      userJid: text(row, "user_jid"),
      role: text(row, "role"),
      location: text(row, "location"),
      query: text(row, "query"),
      createdAt,
      listings: this.listingsFor(id),
    };
  }

  createPendingApplication(input: {
    userJid: string;
    listingId: string;
    now: number;
    expiresAt: number;
  }): ApplicationRecord {
    const existing = this.db.prepare("SELECT application_id FROM pending_actions WHERE user_jid = ?").get(input.userJid);
    const id = randomUUID();
    this.transaction(() => {
      if (existing) {
        this.db
          .prepare(
            `UPDATE applications
             SET status = 'cancelled', summary = 'Replaced by a newer preview.', updated_at = ?
             WHERE id = ? AND status = 'awaiting_confirm'`,
          )
          .run(input.now, text(existing, "application_id"));
        this.db.prepare("DELETE FROM pending_actions WHERE user_jid = ?").run(input.userJid);
      }
      this.db
        .prepare(
          `INSERT INTO applications (id, user_jid, listing_id, status, run_id, summary, created_at, updated_at, attempts)
           VALUES (?, ?, ?, 'awaiting_confirm', NULL, NULL, ?, ?, 0)`,
        )
        .run(id, input.userJid, input.listingId, input.now, input.now);
      this.db
        .prepare("INSERT INTO pending_actions (user_jid, application_id, expires_at) VALUES (?, ?, ?)")
        .run(input.userJid, id, input.expiresAt);
    });
    const application = this.getApplication(id);
    if (!application) throw new Error("Failed to store the application preview");
    this.recordEvent({ type: "apply_answered", student: input.userJid, source: atsOf(application.url) }, input.now);
    return application;
  }

  peekPending(
    userJid: string,
    now: number,
  ):
    | { kind: "none" }
    | { kind: "expired"; applicationId: string }
    | { kind: "ready"; application: ApplicationRecord } {
    const row = this.db.prepare("SELECT application_id, expires_at FROM pending_actions WHERE user_jid = ?").get(userJid);
    if (!row) return { kind: "none" };
    const applicationId = text(row, "application_id");
    if (integer(row, "expires_at") <= now) return { kind: "expired", applicationId };
    const application = this.getApplication(applicationId);
    if (!application || application.status !== "awaiting_confirm") return { kind: "none" };
    return { kind: "ready", application };
  }

  takePending(
    userJid: string,
    now: number,
  ):
    | { kind: "none" }
    | { kind: "expired"; applicationId: string }
    | { kind: "ready"; application: ApplicationRecord } {
    const row = this.db.prepare("SELECT application_id, expires_at FROM pending_actions WHERE user_jid = ?").get(userJid);
    if (!row) return { kind: "none" };
    const applicationId = text(row, "application_id");
    const expiresAt = integer(row, "expires_at");
    this.db.prepare("DELETE FROM pending_actions WHERE user_jid = ?").run(userJid);
    if (expiresAt <= now) {
      this.markApplication(applicationId, "cancelled", "Confirmation expired.", now);
      return { kind: "expired", applicationId };
    }
    const application = this.getApplication(applicationId);
    if (!application || application.status !== "awaiting_confirm") return { kind: "none" };
    return { kind: "ready", application };
  }

  expirePending(now: number): Array<{ userJid: string; applicationId: string }> {
    const rows = this.db
      .prepare("SELECT user_jid, application_id FROM pending_actions WHERE expires_at <= ?")
      .all(now);
    const expired: Array<{ userJid: string; applicationId: string }> = [];
    for (const row of rows) {
      const userJid = text(row, "user_jid");
      const applicationId = text(row, "application_id");
      this.db.prepare("DELETE FROM pending_actions WHERE user_jid = ?").run(userJid);
      this.markApplication(applicationId, "cancelled", "Confirmation expired.", now);
      expired.push({ userJid, applicationId });
    }
    return expired;
  }

  saveProof(applicationId: string, path: string): void {
    this.db.prepare("UPDATE applications SET proof_path = ? WHERE id = ?").run(path, applicationId);
  }

  markApplication(id: string, status: ApplicationStatus, summary: string, now: number, runId?: string): void {
    if (status === "submitted" || status === "failed") {
      const row = this.db
        .prepare("SELECT a.user_jid AS user_jid, a.status AS status, l.url AS url FROM applications a JOIN listings l ON l.id = a.listing_id WHERE a.id = ?")
        .get(id) as { user_jid: string; status: string; url: string } | undefined;
      if (row && row.status !== status) {
        this.recordEvent(
          { type: status === "submitted" ? "apply_submitted" : "apply_failed", student: row.user_jid, source: atsOf(row.url), error: status === "failed" ? summary : "" },
          now,
        );
      }
    }
    this.db
      .prepare(
        `UPDATE applications
         SET status = ?, summary = ?, updated_at = ?, run_id = COALESCE(?, run_id)
         WHERE id = ?`,
      )
      .run(status, summary, now, runId ?? null, id);
  }

  getApplication(id: string): ApplicationRecord | null {
    const row = this.db.prepare(`${APPLICATION_SELECT} WHERE a.id = ?`).get(id);
    return row ? toApplication(row) : null;
  }

  listApplications(userJid: string, limit: number): ApplicationRecord[] {
    return this.db
      .prepare(`${APPLICATION_SELECT} WHERE a.user_jid = ? ORDER BY a.created_at DESC LIMIT ?`)
      .all(userJid, limit)
      .map(toApplication);
  }

  /** Listing ranks of a search that already have a terminal application (submitted or failed). */
  appliedListingRanks(searchId: string): Set<number> {
    const rows = this.db
      .prepare(
        `SELECT l.rank AS rank FROM applications a JOIN listings l ON l.id = a.listing_id
         WHERE l.search_id = ? AND a.status IN ('submitted','failed')`,
      )
      .all(searchId) as Array<{ rank: number }>;
    return new Set(rows.map((row) => integer(row, "rank")));
  }

  /** The application currently in flight (awaiting confirm, running, or held) for a listing rank, if any. */
  activeListingApplication(searchId: string, rank: number): ApplicationRecord | null {
    const row = this.db
      .prepare(
        `SELECT a.id FROM applications a JOIN listings l ON l.id = a.listing_id
         WHERE l.search_id = ? AND l.rank = ? AND a.status IN ('awaiting_confirm','running') ORDER BY a.created_at DESC LIMIT 1`,
      )
      .get(searchId, rank) as { id: string } | undefined;
    return row ? this.getApplication(row.id) : null;
  }

  /** After finishing a spreadsheet application, the next unapplied listing (title + how many remain). */
  spreadsheetNext(applicationId: string): { title: string; remaining: number } | null {
    const row = this.db
      .prepare(
        `SELECT l.search_id AS search_id, s.role AS role
         FROM applications a JOIN listings l ON l.id = a.listing_id JOIN searches s ON s.id = l.search_id
         WHERE a.id = ?`,
      )
      .get(applicationId) as { search_id: string; role: string } | undefined;
    if (!row || row.role !== "Spreadsheet") return null;
    const listings = this.db
      .prepare("SELECT title, rank FROM listings WHERE search_id = ? ORDER BY rank ASC")
      .all(row.search_id) as Array<{ title: string; rank: number }>;
    const applied = this.appliedListingRanks(row.search_id);
    const pending = listings.filter((listing) => !applied.has(listing.rank));
    const next = pending[0];
    if (!next) return null;
    return { title: next.title, remaining: pending.length };
  }

  findByPrefix(userJid: string, prefix: string): ApplicationRecord[] {
    if (!/^[a-f0-9-]{1,36}$/i.test(prefix)) return [];
    return this.db
      .prepare(`${APPLICATION_SELECT} WHERE a.user_jid = ? AND a.id LIKE ? ORDER BY a.created_at DESC LIMIT 5`)
      .all(userJid, `${prefix}%`)
      .map(toApplication);
  }

  listByStatus(status: ApplicationStatus, limit: number): ApplicationRecord[] {
    return this.db
      .prepare(`${APPLICATION_SELECT} WHERE a.status = ? ORDER BY a.updated_at ASC LIMIT ?`)
      .all(status, limit)
      .map(toApplication);
  }

  bumpAttempts(id: string): void {
    this.db.prepare("UPDATE applications SET attempts = attempts + 1 WHERE id = ?").run(id);
  }

  readDecision(key: string, now: number, ttlMs: number): string | null {
    if (ttlMs <= 0) return null;
    const row = this.db.prepare("SELECT result_json, created_at FROM decision_cache WHERE cache_key = ?").get(key);
    if (!row) return null;
    if (now - integer(row, "created_at") > ttlMs) return null;
    return text(row, "result_json");
  }

  writeDecision(input: { key: string; kind: string; listingKey: string; profileKey: string; json: string; now: number }): void {
    this.db
      .prepare(
        `INSERT INTO decision_cache (cache_key, kind, listing_key, profile_key, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           kind = excluded.kind,
           listing_key = excluded.listing_key,
           profile_key = excluded.profile_key,
           result_json = excluded.result_json,
           created_at = excluded.created_at`,
      )
      .run(input.key, input.kind, input.listingKey, input.profileKey, input.json, input.now);
  }

  latestByStatus(userJid: string, status: ApplicationStatus): ApplicationRecord | null {
    const row = this.db
      .prepare(`${APPLICATION_SELECT} WHERE a.user_jid = ? AND a.status = ? ORDER BY a.updated_at DESC LIMIT 1`)
      .get(userJid, status);
    return row ? toApplication(row) : null;
  }

  insertReminders(drafts: readonly ReminderDraft[], now: number): ReminderView[] {
    const inserted: ReminderView[] = [];
    const statement = this.db.prepare(
      `INSERT OR IGNORE INTO reminders (
         id, user_jid, user_key, dedupe_key, kind, title, company, url, place,
         fire_at, time_zone, language, status, card_sent, created_at, sent_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, NULL)`,
    );
    for (const draft of drafts) {
      if (!draft.dedupeKey || !draft.userJid) continue;
      const id = randomUUID();
      const result = statement.run(
        id,
        draft.userJid,
        draft.userKey || jidUser(draft.userJid) || draft.userJid,
        draft.dedupeKey,
        draft.kind,
        draft.title,
        draft.company,
        draft.url,
        draft.place,
        draft.fireAt,
        draft.timeZone,
        draft.language,
        now,
      );
      if (Number(result.changes) > 0) {
        inserted.push({
          id,
          userJid: draft.userJid,
          kind: draft.kind,
          title: draft.title,
          company: draft.company,
          url: draft.url,
          place: draft.place,
          fireAt: draft.fireAt,
          timeZone: draft.timeZone,
          language: draft.language,
        });
      }
    }
    return inserted;
  }

  takeUnsentReminderCards(userJid?: string): ReminderView[] {
    const taken: ReminderView[] = [];
    const key = userJid ? jidUser(userJid) || userJid : "";
    this.transaction(() => {
      const rows = key
        ? this.db
            .prepare(
              `SELECT * FROM reminders WHERE status = 'pending' AND card_sent = 0 AND user_key = ? ORDER BY fire_at ASC`,
            )
            .all(key)
        : this.db
            .prepare(`SELECT * FROM reminders WHERE status = 'pending' AND card_sent = 0 ORDER BY fire_at ASC`)
            .all();
      const mark = this.db.prepare(`UPDATE reminders SET card_sent = 1 WHERE id = ? AND card_sent = 0`);
      for (const row of rows) {
        const view = reminderFrom(row);
        if (!view) continue;
        if (Number(mark.run(view.id).changes) > 0) taken.push(view);
      }
    });
    return taken;
  }

  claimDueReminders(now: number, graceMs: number): ReminderView[] {
    const due: ReminderView[] = [];
    const rows = this.db
      .prepare(`SELECT * FROM reminders WHERE status = 'pending' AND fire_at <= ? ORDER BY fire_at ASC`)
      .all(now);
    const sent = this.db.prepare(
      `UPDATE reminders SET status = 'sent', sent_at = ? WHERE id = ? AND status = 'pending'`,
    );
    const missed = this.db.prepare(`UPDATE reminders SET status = 'missed' WHERE id = ? AND status = 'pending'`);
    for (const row of rows) {
      const view = reminderFrom(row);
      if (!view) continue;
      const action = classifyFire(view.fireAt, now, graceMs);
      switch (action) {
        case "wait":
          break;
        case "send":
          if (Number(sent.run(now, view.id).changes) > 0) due.push(view);
          break;
        case "miss":
          missed.run(view.id);
          break;
        default:
          return assertNever(action);
      }
    }
    return due;
  }

  listReminders(userJid: string): ReminderView[] {
    const key = jidUser(userJid) || userJid;
    return this.db
      .prepare(
        `SELECT * FROM reminders WHERE user_key = ? AND status = 'pending' ORDER BY fire_at ASC`,
      )
      .all(key)
      .map(reminderFrom)
      .filter((reminder): reminder is ReminderView => reminder !== null);
  }

  cancelReminders(userJid: string): number {
    const key = jidUser(userJid) || userJid;
    const result = this.db
      .prepare(`UPDATE reminders SET status = 'cancelled' WHERE user_key = ? AND status = 'pending'`)
      .run(key);
    return Number(result.changes);
  }

  snoozeLatest(userJid: string, now: number, timeZone: string): ReminderView | null {
    const key = jidUser(userJid) || userJid;
    const row = this.db
      .prepare(
        `SELECT * FROM reminders WHERE user_key = ? AND status = 'sent' ORDER BY sent_at DESC LIMIT 1`,
      )
      .get(key);
    if (!row) return null;
    const current = reminderFrom(row);
    if (!current) return null;
    const zone = timeZone.trim() || current.timeZone;
    const fireAt = snoozeFireAt(now, zone);
    this.db
      .prepare(
        `UPDATE reminders SET fire_at = ?, time_zone = ?, status = 'pending', card_sent = 0, sent_at = NULL WHERE id = ?`,
      )
      .run(fireAt, zone, current.id);
    return { ...current, fireAt, timeZone: zone };
  }

  listingBrief(id: string): {
    title: string;
    siteName: string;
    url: string;
    place: string;
    deadline: string;
    workplace: string;
  } | null {
    if (!id) return null;
    const row = this.db
      .prepare(`SELECT title, site_name, url, place, deadline, workplace FROM listings WHERE id = ?`)
      .get(id);
    if (!row) return null;
    return {
      title: text(row, "title"),
      siteName: text(row, "site_name"),
      url: text(row, "url"),
      place: text(row, "place"),
      deadline: text(row, "deadline"),
      workplace: text(row, "workplace"),
    };
  }

  readGeocode(query: string): { hit: GeoHit | null } | null {
    const row = this.db
      .prepare(`SELECT lat, lon, name, address, confidence, found FROM geocodes WHERE query = ?`)
      .get(query);
    if (!row) return null;
    if (integer(row, "found") !== 1) return { hit: null };
    return {
      hit: {
        latitude: real(row, "lat"),
        longitude: real(row, "lon"),
        name: text(row, "name"),
        address: text(row, "address"),
        confidence: real(row, "confidence"),
      },
    };
  }

  writeGeocode(query: string, hit: GeoHit | null, now: number): void {
    this.db
      .prepare(
        `INSERT INTO geocodes (query, lat, lon, name, address, confidence, found, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(query) DO UPDATE SET
           lat = excluded.lat,
           lon = excluded.lon,
           name = excluded.name,
           address = excluded.address,
           confidence = excluded.confidence,
           found = excluded.found,
           fetched_at = excluded.fetched_at`,
      )
      .run(
        query,
        hit?.latitude ?? null,
        hit?.longitude ?? null,
        hit?.name ?? "",
        hit?.address ?? "",
        hit?.confidence ?? 0,
        hit ? 1 : 0,
        now,
      );
  }

  /** Morning picks switch. enabled is null until the student says on or off. */
  morningState(userJid: string): { enabled: boolean | null; lastSentDay: string; sends: number } {
    const row = this.db.prepare("SELECT enabled, last_sent_day, sends FROM morning_picks WHERE user_jid = ?").get(userJid);
    if (!row) return { enabled: null, lastSentDay: "", sends: 0 };
    const raw = row.enabled;
    return {
      enabled: raw === null || raw === undefined ? null : Number(raw) === 1,
      lastSentDay: text(row, "last_sent_day"),
      sends: integer(row, "sends"),
    };
  }

  setMorningPicks(userJid: string, enabled: boolean, now: number): void {
    this.db
      .prepare(
        `INSERT INTO morning_picks (user_jid, enabled, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_jid) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
      )
      .run(userJid, enabled ? 1 : 0, now);
  }

  /** Marks today's picks as taken. False when this day was already claimed, so a pick never goes out twice. */
  claimMorningDay(userJid: string, day: string, now: number): boolean {
    this.db
      .prepare(`INSERT INTO morning_picks (user_jid, enabled, updated_at) VALUES (?, NULL, ?) ON CONFLICT(user_jid) DO NOTHING`)
      .run(userJid, now);
    const result = this.db
      .prepare(`UPDATE morning_picks SET last_sent_day = ?, sends = sends + 1, updated_at = ? WHERE user_jid = ? AND last_sent_day <> ?`)
      .run(day, now, userJid, day);
    return Number(result.changes) > 0;
  }

  morningSeenKeys(userJid: string, since: number): Set<string> {
    const rows = this.db
      .prepare("SELECT item_key FROM morning_seen WHERE user_jid = ? AND sent_at >= ?")
      .all(userJid, since);
    return new Set(rows.map((row) => text(row, "item_key")));
  }

  rememberMorningSeen(userJid: string, keys: readonly string[], now: number): void {
    const stmt = this.db.prepare(
      `INSERT INTO morning_seen (user_jid, item_key, sent_at) VALUES (?, ?, ?)
       ON CONFLICT(user_jid, item_key) DO UPDATE SET sent_at = excluded.sent_at`,
    );
    for (const key of keys) if (key) stmt.run(userJid, key, now);
  }

  /** Links already shown to this student in search results. */
  shownListingUrls(userJid: string, since: number, limit = 500): string[] {
    return this.db
      .prepare(
        `SELECT l.url FROM listings l JOIN searches s ON s.id = l.search_id
         WHERE s.user_jid = ? AND s.created_at >= ? ORDER BY s.created_at DESC LIMIT ?`,
      )
      .all(userJid, since, limit)
      .map((row) => text(row, "url"));
  }

  readMorningCache(key: string, since: number): string | null {
    const row = this.db.prepare("SELECT payload FROM morning_cache WHERE cache_key = ? AND created_at >= ?").get(key, since);
    return row ? text(row, "payload") : null;
  }

  writeMorningCache(key: string, payload: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO morning_cache (cache_key, payload, created_at) VALUES (?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at`,
      )
      .run(key, payload, now);
    this.db.prepare("DELETE FROM morning_cache WHERE created_at < ?").run(now - 3 * 86_400_000);
  }

  morningQueries(day: string): number {
    const row = this.db.prepare("SELECT queries FROM morning_usage WHERE day = ?").get(day);
    return row ? integer(row, "queries") : 0;
  }

  addMorningQueries(day: string, count: number): void {
    this.db
      .prepare(
        `INSERT INTO morning_usage (day, queries) VALUES (?, ?)
         ON CONFLICT(day) DO UPDATE SET queries = queries + excluded.queries`,
      )
      .run(day, count);
  }

  pinSent(userJid: string, jobKey: string): boolean {
    const key = jidUser(userJid) || userJid;
    const row = this.db
      .prepare(`SELECT 1 AS n FROM location_pins WHERE user_jid = ? AND job_key = ?`)
      .get(key, jobKey);
    return Boolean(row);
  }

  rememberPin(userJid: string, jobKey: string, now: number): void {
    const key = jidUser(userJid) || userJid;
    if (!key || !jobKey) return;
    this.db
      .prepare(
        `INSERT INTO location_pins (user_jid, job_key, sent_at) VALUES (?, ?, ?)
         ON CONFLICT(user_jid, job_key) DO UPDATE SET sent_at = excluded.sent_at`,
      )
      .run(key, jobKey, now);
  }

  private listingsFor(searchId: string): Listing[] {
    return this.db
      .prepare("SELECT * FROM listings WHERE search_id = ? ORDER BY rank ASC")
      .all(searchId)
      .map((row) => ({
        id: text(row, "id"),
        searchId: text(row, "search_id"),
        rank: integer(row, "rank"),
        title: text(row, "title"),
        siteName: text(row, "site_name"),
        url: text(row, "url"),
        snippet: text(row, "snippet"),
        place: text(row, "place"),
        deadline: text(row, "deadline"),
        postedAt: positiveTime(optionalInteger(row, "posted_at")),
        commitment: text(row, "commitment"),
        workplace: text(row, "workplace"),
        summary: text(row, "summary"),
        pay: text(row, "pay"),
      }));
  }

  private transaction(work: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

function toApplication(row: Record<string, SQLOutputValue>): ApplicationRecord {
  return {
    id: text(row, "id"),
    userJid: text(row, "user_jid"),
    listingId: text(row, "listing_id"),
    status: asStatus(text(row, "status")),
    runId: text(row, "run_id") || null,
    summary: text(row, "summary") || null,
    createdAt: integer(row, "created_at"),
    updatedAt: integer(row, "updated_at"),
    attempts: integer(row, "attempts"),
    title: text(row, "title"),
    url: text(row, "url"),
    siteName: text(row, "site_name"),
    rank: integer(row, "rank"),
    sourceMessageId: text(row, "source_message_id"),
    sourceChatJid: text(row, "source_chat_jid"),
    proofPath: text(row, "proof_path"),
  };
}

function asStatus(value: string): ApplicationStatus {
  switch (value) {
    case "awaiting_confirm":
    case "running":
    case "submitted":
    case "failed":
    case "cancelled":
      return value;
    default:
      return "failed";
  }
}

function asOutboundKind(value: string): ReplyBind["kind"] | null {
  switch (value) {
    case "results":
    case "summary":
      return value;
    default:
      return null;
  }
}

function bytes(row: Record<string, SQLOutputValue>, key: string): Uint8Array {
  const value = row[key];
  if (value instanceof Uint8Array) return new Uint8Array(value);
  return new Uint8Array();
}

function pollOptions(value: string): StoredPoll["options"] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    const options: StoredPoll["options"] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const name = "name" in item && typeof item.name === "string" ? item.name : "";
      const id = "id" in item && typeof item.id === "string" ? item.id : "";
      if (name && id) options.push({ name, id });
    }
    return options;
  } catch {
    return [];
  }
}

function text(row: Record<string, SQLOutputValue>, key: string): string {
  const value = row[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return "";
}

/** Profile tip notes are shared by a phone JID and any `:device` suffix of that phone. */
function profileNoteKey(userJid: string): string {
  const user = jidUser(userJid);
  return user ? `user:${user}` : userJid;
}

/** Plain phone JID, so a device message still finds a note stored on the phone JID. */
function phoneNoteJid(userJid: string): string {
  const user = jidUser(userJid);
  return user ? `${user}@s.whatsapp.net` : userJid;
}

function real(row: Record<string, SQLOutputValue>, key: string): number {
  const value = row[key];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value) return Number(value);
  return 0;
}

function reminderFrom(row: Record<string, SQLOutputValue>): ReminderView | null {
  const kind = asReminderKind(text(row, "kind"));
  if (!kind) return null;
  return {
    id: text(row, "id"),
    userJid: text(row, "user_jid"),
    kind,
    title: text(row, "title"),
    company: text(row, "company"),
    url: text(row, "url"),
    place: text(row, "place"),
    fireAt: integer(row, "fire_at"),
    timeZone: text(row, "time_zone") || "UTC",
    language: asStudentLanguage(text(row, "language")),
  };
}

function asReminderKind(value: string): ReminderKind | null {
  switch (value) {
    case "deadline":
    case "followup":
      return value;
    default:
      return null;
  }
}

function asStudentLanguage(value: string): StudentLanguage {
  switch (value) {
    case "en":
    case "pcm":
    case "fr":
    case "other":
      return value;
    default:
      return "en";
  }
}

function integer(row: Record<string, SQLOutputValue>, key: string): number {
  const value = optionalInteger(row, key);
  return value ?? 0;
}

function optionalInteger(row: Record<string, SQLOutputValue>, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value) return Number(value);
  return null;
}

function profileFrom(row: Record<string, SQLOutputValue>): Profile {
  const remote = optionalInteger(row, "wants_remote");
  return {
    userJid: text(row, "user_jid"),
    name: text(row, "name"),
    email: text(row, "email"),
    phone: text(row, "phone"),
    cvUrl: text(row, "cv_url"),
    skills: text(row, "skills"),
    education: asEducation(text(row, "education")),
    studyYear: optionalInteger(row, "study_year"),
    field: text(row, "field"),
    basedCountry: text(row, "based_country"),
    nationality: text(row, "nationality"),
    workAuth: asWorkAuth(text(row, "work_auth")),
    wantsRemote: remote === null ? null : remote !== 0,
    experience: text(row, "experience"),
    cvToken: text(row, "cv_token"),
    cvFileName: text(row, "cv_file_name"),
    cvMime: text(row, "cv_mime"),
    school: text(row, "school"),
    graduationYear: optionalInteger(row, "graduation_year"),
    city: text(row, "city"),
    links: text(row, "links"),
    targetRoles: optionalText(row, "target_roles"),
    careerLevel: optionalText(row, "career_level"),
    linkedin: optionalText(row, "linkedin"),
    github: optionalText(row, "github"),
    portfolio: optionalText(row, "portfolio"),
    payExpectation: optionalText(row, "pay_expectation"),
    availability: optionalText(row, "availability"),
    languages: optionalText(row, "languages"),
    updatedAt: integer(row, "updated_at"),
  };
}

function optionalText(row: Record<string, SQLOutputValue>, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function catalogFrom(row: Record<string, SQLOutputValue>): CatalogListing {
  return {
    id: text(row, "id"),
    sourceId: text(row, "source_id"),
    externalId: text(row, "external_id"),
    title: text(row, "title"),
    organisation: text(row, "organisation"),
    url: text(row, "url"),
    type: asOpportunityType(text(row, "type")),
    field: text(row, "field"),
    skills: stringList(text(row, "skills_json")),
    country: text(row, "country"),
    city: text(row, "city"),
    remote: asRemote(text(row, "remote")),
    visa: asAccess(text(row, "visa")),
    international: asAccess(text(row, "international")),
    educationLevels: stringList(text(row, "education_json")).flatMap(asEducationItem),
    finalYearOnly: integer(row, "final_year_only") === 1,
    studentEligible: integer(row, "student_eligible") === 1,
    deadlineAt: optionalInteger(row, "deadline_at"),
    postedAt: positiveTime(optionalInteger(row, "posted_at")),
    commitment: text(row, "commitment"),
    pay: text(row, "pay"),
    summary: text(row, "summary"),
    snippet: text(row, "snippet"),
    active: integer(row, "active") === 1,
    fetchedAt: integer(row, "fetched_at"),
  };
}

function remoteFlag(value: boolean | null): number | null {
  if (value === null) return null;
  return value ? 1 : 0;
}

function migrateListings(db: DatabaseSync): void {
  addColumn(db, "listings", "place", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "listings", "deadline", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "listings", "posted_at", "INTEGER");
  addColumn(db, "listings", "commitment", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "listings", "workplace", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "listings", "summary", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "listings", "pay", "TEXT NOT NULL DEFAULT ''");
}

function migrateCatalog(db: DatabaseSync): void {
  addColumn(db, "catalog", "posted_at", "INTEGER");
  addColumn(db, "catalog", "commitment", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "catalog", "summary", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "catalog", "pay", "TEXT NOT NULL DEFAULT ''");
}

function columnNames(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => text(row, "name")),
  );
}

function positiveTime(value: number | null): number | null {
  if (value === null || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

function migrateApplyQueue(db: DatabaseSync): void {
  addColumn(db, "apply_queue", "extras_json", "TEXT NOT NULL DEFAULT '{}'");
  addColumn(db, "apply_queue", "fill_first", "INTEGER NOT NULL DEFAULT 0");
  addColumn(db, "apply_queue", "upload_cv", "INTEGER NOT NULL DEFAULT 0");
}

function migrateApplyIntake(db: DatabaseSync): void {
  addColumn(db, "apply_intake", "stage", "TEXT NOT NULL DEFAULT 'fields'");
  addColumn(db, "apply_intake", "cv_declined", "INTEGER NOT NULL DEFAULT 0");
  addColumn(db, "apply_intake", "listing_id", "TEXT NOT NULL DEFAULT ''");
}

function migrateApplications(db: DatabaseSync): void {
  addColumn(db, "applications", "attempts", "INTEGER NOT NULL DEFAULT 0");
  addColumn(db, "applications", "source_message_id", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "applications", "source_chat_jid", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "applications", "proof_path", "TEXT NOT NULL DEFAULT ''");
  const columns = db.prepare("PRAGMA table_info(applications)").all() as Array<Record<string, SQLOutputValue>>;
  if (columns.some((column) => text(column, "name") === "tinyfish_run_id")) {
    db.exec("ALTER TABLE applications RENAME COLUMN tinyfish_run_id TO run_id");
  }
}

const PROFILE_RECORD_MARK = "profile_record_v1";

/**
 * One-time fold of older scattered context into the profile record. Idempotent: columns are added only when
 * missing, every fill only touches empty values, and a marker stops a second pass from refilling a field
 * the student later cleared with "forget".
 */
function migrateProfileRecord(db: DatabaseSync): void {
  for (const [name, definition] of NEW_PROFILE_COLUMNS) addColumn(db, "profiles", name, definition);
  if (db.prepare("SELECT 1 AS done FROM app_meta WHERE key = ?").get(PROFILE_RECORD_MARK)) return;
  const now = Date.now();
  db.exec("BEGIN");
  try {
    const rows = db.prepare("SELECT * FROM profiles").all() as Array<Record<string, SQLOutputValue>>;
    const setIfEmpty = (userJid: string, column: string, value: string | number) =>
      db.prepare(`UPDATE profiles SET ${column} = ? WHERE user_jid = ? AND (${column} IS NULL OR ${column} = '')`).run(value, userJid);
    const meta = db.prepare("INSERT OR IGNORE INTO profile_meta (user_jid, field, source, updated_at) VALUES (?, ?, ?, ?)");
    for (const row of rows) {
      const userJid = text(row, "user_jid");
      // Links read from a CV were one text blob; split them into their own fields.
      for (const link of text(row, "links").split(/[\s,]+/).filter((part) => /^https?:\/\//i.test(part))) {
        const column = /linkedin\.com/i.test(link) ? "linkedin" : /github\.com/i.test(link) ? "github" : "portfolio";
        setIfEmpty(userJid, column, link.slice(0, 300));
      }
      const role = db.prepare("SELECT role FROM searches WHERE user_jid = ? AND role != '' ORDER BY created_at DESC LIMIT 1").get(userJid) as
        | { role: string }
        | undefined;
      if (role?.role) setIfEmpty(userJid, "target_roles", String(role.role).slice(0, 200));
      const filters = db.prepare("SELECT type, remote FROM chat_filters WHERE user_jid = ?").get(userJid) as
        | { type: string; remote: number }
        | undefined;
      if (filters?.type === "internship") setIfEmpty(userJid, "career_level", "intern");
      if (filters?.type === "job") setIfEmpty(userJid, "career_level", "entry");
      if (Number(filters?.remote) === 1) db.prepare("UPDATE profiles SET wants_remote = 1 WHERE user_jid = ? AND wants_remote IS NULL").run(userJid);
    }
    // Every filled field gets a source. Older values have no record of where they came from.
    for (const row of db.prepare("SELECT * FROM profiles").all() as Array<Record<string, SQLOutputValue>>) {
      const userJid = text(row, "user_jid");
      const at = integer(row, "updated_at") || now;
      for (const spec of PROFILE_FIELDS) {
        const value = row[spec.column];
        if (value === null || value === undefined || value === "" || value === spec.blank) continue;
        meta.run(userJid, spec.key, "earlier", at);
      }
    }
    // Answers typed on earlier application forms become reusable facts.
    const forms = db
      .prepare(
        `SELECT q.user_jid AS user_jid, q.extras_json AS extras_json, q.enqueued_at AS at FROM apply_queue q
         UNION ALL
         SELECT a.user_jid AS user_jid, k.extras_json AS extras_json, a.created_at AS at FROM apply_kept k JOIN applications a ON a.id = k.application_id`,
      )
      .all() as Array<{ user_jid: string; extras_json: string; at: number }>;
    const fact = db.prepare(
      "INSERT OR IGNORE INTO profile_facts (user_jid, fact_key, label, value, source, updated_at) VALUES (?, ?, ?, ?, 'form', ?)",
    );
    for (const form of forms) {
      let extras: Record<string, string> = {};
      try {
        const parsed = JSON.parse(String(form.extras_json || "{}")) as unknown;
        if (parsed && typeof parsed === "object") extras = parsed as Record<string, string>;
      } catch {
        continue;
      }
      for (const kept of reusableAnswers(extras)) {
        if (kept.target.kind === "fact") fact.run(String(form.user_jid), kept.target.key, kept.target.label, kept.value, Number(form.at) || now);
        else {
          const spec = fieldSpec(kept.target.key);
          const changed = setIfEmpty(String(form.user_jid), spec.column, kept.value);
          if (Number(changed.changes) > 0) meta.run(String(form.user_jid), spec.key, "form", Number(form.at) || now);
        }
      }
    }
    db.prepare("INSERT INTO app_meta (key, value) VALUES (?, ?)").run(PROFILE_RECORD_MARK, String(now));
    db.exec("COMMIT");
  } catch {
    // Backfill is a nicety; never block boot on it. Nothing was half-written, and it retries next start.
    db.exec("ROLLBACK");
  }
}

function migrateProfiles(db: DatabaseSync): void {
  const columns: Array<[string, string]> = [
    ["education", "TEXT NOT NULL DEFAULT 'bsc'"],
    ["study_year", "INTEGER"],
    ["field", "TEXT NOT NULL DEFAULT ''"],
    ["based_country", "TEXT NOT NULL DEFAULT ''"],
    ["nationality", "TEXT NOT NULL DEFAULT ''"],
    ["work_auth", "TEXT NOT NULL DEFAULT 'unknown'"],
    ["wants_remote", "INTEGER"],
    ["experience", "TEXT NOT NULL DEFAULT ''"],
    ["cv_token", "TEXT NOT NULL DEFAULT ''"],
    ["cv_file_name", "TEXT NOT NULL DEFAULT ''"],
    ["cv_mime", "TEXT NOT NULL DEFAULT ''"],
    ["school", "TEXT NOT NULL DEFAULT ''"],
    ["graduation_year", "INTEGER"],
    ["city", "TEXT NOT NULL DEFAULT ''"],
    ["links", "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [name, definition] of columns) addColumn(db, "profiles", name, definition);
}

/** Adds a column when an older database file does not have it. A second run is a no-op. */
function addColumn(db: DatabaseSync, table: string, name: string, definition: string): void {
  if (!/^[a-z_]+$/.test(table) || !/^[a-z_]+$/.test(name)) {
    throw new Error(`Refusing to migrate ${table}.${name}`);
  }
  const present = columnNames(db, table);
  if (present.has(name)) return;
  if (present.size === 0 && !tableExists(db, table)) return;
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/duplicate column/i.test(message)) return;
    throw error;
  }
}

function tableExists(db: DatabaseSync, table: string): boolean {
  const row = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  return Boolean(row);
}

function asStage(value: string): ApplyStage {
  switch (value) {
    case "need_cv":
    case "cv_review":
    case "fields":
      return value;
    default:
      return "fields";
  }
}

function parseStringMap(value: string): Record<string, string> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const extras: Record<string, string> = {};
    for (const [key, item] of Object.entries(parsed)) {
      if (typeof item === "string" && item.trim()) extras[key] = item;
    }
    return extras;
  } catch {
    return {};
  }
}

function parseFields(value: string): NeededField[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    const fields: NeededField[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const label = typeof record.label === "string" ? record.label : "";
      if (record.key === "other") {
        const options = Array.isArray(record.options) ? record.options.filter((option): option is string => typeof option === "string" && option.trim().length > 0) : [];
        fields.push({ key: "other", label, ...(options.length > 0 ? { options } : {}), ...(options.length > 0 && record.multi === true ? { multi: true } : {}) });
        continue;
      }
      const key = asFieldKey(record.key);
      if (key) fields.push({ key, label: label || key });
    }
    return fields;
  } catch {
    return [];
  }
}

function asFieldKey(value: unknown): FormFieldKey | null {
  if (typeof value !== "string") return null;
  for (const key of FORM_FIELD_KEYS) {
    if (key === value) return key;
  }
  return null;
}

function parseExtras(value: string): Record<string, string> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const extras: Record<string, string> = {};
    for (const [key, item] of Object.entries(parsed)) {
      if (typeof item === "string") extras[key] = item;
    }
    return extras;
  } catch {
    return {};
  }
}

function asEducation(value: string): EducationLevel {
  return knownEducation(value) ?? "bsc";
}

function asEducationItem(value: string): EducationLevel[] {
  const level = knownEducation(value);
  return level ? [level] : [];
}

function asWorkAuth(value: string): WorkAuth {
  switch (value) {
    case "authorised":
    case "needs_sponsorship":
    case "unknown":
      return value;
    default:
      return "unknown";
  }
}

function asOpportunityType(value: string): OpportunityType {
  switch (value) {
    case "job":
    case "internship":
    case "opportunity":
      return value;
    default:
      return "job";
  }
}

function asRemote(value: string): RemoteMode {
  switch (value) {
    case "remote":
    case "hybrid":
    case "onsite":
    case "unknown":
      return value;
    default:
      return "unknown";
  }
}

function asAccess(value: string): AccessFlag {
  switch (value) {
    case "yes":
    case "no":
    case "unknown":
      return value;
    default:
      return "unknown";
  }
}

function stringList(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

export interface ReportRows {
  searches: Array<{ student: string; role: string; location: string; at: number; results: number; picked: boolean }>;
  applications: Array<{ student: string; status: string; error: string; at: number; updated: number; ats: string }>;
  events: Array<{ ts: number; student: string; type: string; source: string; outcome: string; error: string; ms: number | null; detail: string }>;
  trackingSince: number | null;
  historySince: number | null;
}
