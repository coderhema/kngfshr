import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import type {
  AccessFlag,
  CatalogListing,
  EducationLevel,
  OpportunityType,
  RemoteMode,
  WorkAuth,
} from "./opportunities/types.js";
import { FORM_FIELD_KEYS, type FormFieldKey, type NeededField } from "./jobs/form.js";
import { addBucket, emptyCounts, hashUser, recentDays, utcDay, type TrafficHit, type TrafficSnapshot } from "./stats/traffic.js";
import type {
  ApplicationRecord,
  ApplicationStatus,
  Listing,
  ListingDraft,
  Profile,
  SavedSearch,
} from "./types.js";

/** Saved searches and chat filters belong to one JID and are ignored after this. */
const SAVED_STATE_TTL_MS = 6 * 60 * 60 * 1000;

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
  based_country TEXT NOT NULL DEFAULT 'NG',
  nationality TEXT NOT NULL DEFAULT 'NG',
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
  tinyfish_run_id TEXT,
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
`;

const APPLICATION_SELECT = `
SELECT
  a.id, a.user_jid, a.listing_id, a.status, a.tinyfish_run_id, a.summary,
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
    return new Store(db);
  }

  close(): void {
    this.db.close();
  }

  getProfile(userJid: string): Profile | null {
    const row = this.db.prepare("SELECT * FROM profiles WHERE user_jid = ?").get(userJid);
    if (!row) return null;
    return profileFrom(row);
  }

  saveProfile(profile: Profile): void {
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
  }

  upsertCatalog(listings: readonly CatalogListing[]): void {
    if (listings.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO catalog (
         id, source_id, external_id, title, organisation, url, type, field, skills_json,
         country, city, remote, visa, international, education_json, final_year_only,
         student_eligible, deadline_at, posted_at, commitment, summary, snippet, active, fetched_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
         fetched_at = excluded.fetched_at`,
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
      this.db.prepare("DELETE FROM traffic_users WHERE user_hash = ?").run(hash);
      this.db.prepare("DELETE FROM pending_actions WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM applications WHERE user_jid = ?").run(userJid);
      this.db
        .prepare("DELETE FROM listings WHERE search_id IN (SELECT id FROM searches WHERE user_jid = ?)")
        .run(userJid);
      this.db.prepare("DELETE FROM searches WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM profiles WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM chat_memory WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM chat_filters WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM apply_intake WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM cv_prompt WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM apply_queue WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM apply_usage WHERE user_jid = ?").run(userJid);
      this.db.prepare("DELETE FROM chat_seen WHERE jid = ?").run(userJid);
    });
  }

  enqueueApply(
    applicationId: string,
    userJid: string,
    now: number,
    extras: Readonly<Record<string, string>> = {},
    uploadField = false,
  ): void {
    this.db
      .prepare(
        `INSERT INTO apply_queue (application_id, user_jid, enqueued_at, started_at, provider, fallback_used, extras_json, upload_cv)
         VALUES (?, ?, ?, NULL, '', 0, ?, ?)
         ON CONFLICT(application_id) DO NOTHING`,
      )
      .run(applicationId, userJid, now, JSON.stringify(extras), uploadField ? 1 : 0);
  }

  noteApplyUse(userJid: string, applicationId: string, now: number): void {
    this.db
      .prepare("INSERT OR IGNORE INTO apply_usage (application_id, user_jid, created_at) VALUES (?, ?, ?)")
      .run(applicationId, userJid, now);
  }

  forgetApplyUse(applicationId: string): void {
    this.db.prepare("DELETE FROM apply_usage WHERE application_id = ?").run(applicationId);
  }

  applyUsesSince(userJid: string, since: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS total FROM apply_usage WHERE user_jid = ? AND created_at >= ?")
      .get(userJid, since);
    return row ? integer(row, "total") : 0;
  }

  activeApply(userJid: string): { applicationId: string } | null {
    const row = this.db.prepare("SELECT application_id FROM apply_queue WHERE user_jid = ? LIMIT 1").get(userJid);
    if (!row) return null;
    return { applicationId: text(row, "application_id") };
  }

  applyTicket(applicationId: string): {
    applicationId: string;
    userJid: string;
    startedAt: number | null;
    provider: string;
    fallbackUsed: boolean;
    extras: Record<string, string>;
    uploadField: boolean;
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

  finishApply(applicationId: string): void {
    this.db.prepare("DELETE FROM apply_queue WHERE application_id = ?").run(applicationId);
  }

  recordApplyOutcome(provider: string, success: boolean, now: number): void {
    this.db.prepare("INSERT INTO apply_outcomes (provider, success, created_at) VALUES (?, ?, ?)").run(provider, success ? 1 : 0, now);
  }

  applyScores(since: number): { tinyfish: { success: number; failure: number }; browser: { success: number; failure: number } } {
    const scores = {
      tinyfish: { success: 0, failure: 0 },
      browser: { success: 0, failure: 0 },
    };
    const rows = this.db.prepare("SELECT provider, success, COUNT(*) AS total FROM apply_outcomes WHERE created_at >= ? GROUP BY provider, success").all(since);
    for (const row of rows) {
      const provider = text(row, "provider");
      if (provider !== "tinyfish" && provider !== "browser") continue;
      const bucket = integer(row, "success") === 1 ? "success" : "failure";
      scores[provider][bucket] = integer(row, "total");
    }
    return scores;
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

  getChatFilters(userJid: string, now?: number): ChatFilters | null {
    const row = this.db.prepare("SELECT * FROM chat_filters WHERE user_jid = ?").get(userJid) as
      | Record<string, SQLOutputValue>
      | undefined;
    if (!row) return null;
    if (now !== undefined && now - integer(row, "updated_at") > SAVED_STATE_TTL_MS) return null;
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
           posted_at, commitment, workplace, summary
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          `INSERT INTO applications (id, user_jid, listing_id, status, tinyfish_run_id, summary, created_at, updated_at, attempts)
           VALUES (?, ?, ?, 'awaiting_confirm', NULL, NULL, ?, ?, 0)`,
        )
        .run(id, input.userJid, input.listingId, input.now, input.now);
      this.db
        .prepare("INSERT INTO pending_actions (user_jid, application_id, expires_at) VALUES (?, ?, ?)")
        .run(input.userJid, id, input.expiresAt);
    });
    const application = this.getApplication(id);
    if (!application) throw new Error("Failed to store the application preview");
    return application;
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
    this.db
      .prepare(
        `UPDATE applications
         SET status = ?, summary = ?, updated_at = ?, tinyfish_run_id = COALESCE(?, tinyfish_run_id)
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
    runId: text(row, "tinyfish_run_id") || null,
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

function text(row: Record<string, SQLOutputValue>, key: string): string {
  const value = row[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return "";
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
    basedCountry: text(row, "based_country") || "NG",
    nationality: text(row, "nationality") || "NG",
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
    updatedAt: integer(row, "updated_at"),
  };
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
}

function migrateCatalog(db: DatabaseSync): void {
  addColumn(db, "catalog", "posted_at", "INTEGER");
  addColumn(db, "catalog", "commitment", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "catalog", "summary", "TEXT NOT NULL DEFAULT ''");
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
}

function migrateProfiles(db: DatabaseSync): void {
  const columns: Array<[string, string]> = [
    ["education", "TEXT NOT NULL DEFAULT 'bsc'"],
    ["study_year", "INTEGER"],
    ["field", "TEXT NOT NULL DEFAULT ''"],
    ["based_country", "TEXT NOT NULL DEFAULT 'NG'"],
    ["nationality", "TEXT NOT NULL DEFAULT 'NG'"],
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
        fields.push({ key: "other", label });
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
  switch (value) {
    case "ond":
    case "hnd":
    case "bsc":
    case "fresh_grad":
      return value;
    default:
      return "bsc";
  }
}

function asEducationItem(value: string): EducationLevel[] {
  switch (value) {
    case "ond":
    case "hnd":
    case "bsc":
    case "fresh_grad":
      return [value];
    default:
      return [];
  }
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
