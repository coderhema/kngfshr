import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { emptyDraft } from "./jobs/search-draft.js";
import { planReminders, REMINDER_GRACE_MS } from "./reminders/schedule.js";
import { toCatalogListing } from "./opportunities/normalize.js";
import { posting } from "./sources/posting.js";
import { Store } from "./store.js";
import type { Profile } from "./types.js";

function open(): Store {
  return Store.open(":memory:");
}

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    userJid: "15550002222@s.whatsapp.net",
    name: "Ada Lovelace",
    email: "ada@university.edu",
    phone: "+2348012345678",
    cvUrl: "https://example.com/ada.pdf",
    skills: "python",
    education: "hnd",
    studyYear: 2,
    field: "nursing",
    basedCountry: "NG",
    nationality: "NG",
    workAuth: "needs_sponsorship",
    wantsRemote: false,
    experience: "Ward support",
    cvToken: "",
    cvFileName: "",
    cvMime: "",
    updatedAt: 10,
    ...overrides,
  };
}

describe("Store", () => {
  it("splits a stored name that still contains an email label", () => {
    const store = open();
    store.saveProfile(
      profile({
        name: "Tolulope Olugbemi email: olugbemiopedepo@gmail.com",
        email: "",
        phone: "",
      }),
    );
    expect(store.getProfile("15550002222@s.whatsapp.net")).toMatchObject({
      name: "Tolulope Olugbemi",
      email: "olugbemiopedepo@gmail.com",
      phone: "",
    });
    expect(store.getProfile("15550002222@s.whatsapp.net")?.name).toBe("Tolulope Olugbemi");
    store.close();
  });

  it("saves a profile, the latest search, and application status", () => {
    const store = open();
    store.saveProfile(profile());
    store.saveProfile(profile({ skills: "python, sql", updatedAt: 20 }));
    const saved = store.getProfile("15550002222@s.whatsapp.net");
    expect(saved?.skills).toBe("python, sql");
    expect(saved?.education).toBe("hnd");
    expect(saved?.studyYear).toBe(2);
    expect(saved?.wantsRemote).toBe(false);
    expect(store.getProfile("15550002222@s.whatsapp.net")?.skills).toBe("python, sql");

    store.saveSearch({
      userJid: "15550002222@s.whatsapp.net",
      role: "old",
      location: "Lagos",
      query: "old",
      createdAt: 1,
      listings: [{ title: "Old", siteName: "example", url: "https://example.com/old", snippet: "" }],
    });
    const latest = store.saveSearch({
      userJid: "15550002222@s.whatsapp.net",
      role: "nurse",
      location: "Lagos",
      query: "nurse job openings hiring Lagos",
      createdAt: 2,
      listings: [{ title: "Ward nurse", siteName: "greenhouse", url: "https://boards.greenhouse.io/acme/jobs/9", snippet: "Apply" }],
    });
    expect(store.latestSearch("15550002222@s.whatsapp.net")?.id).toBe(latest.id);
    expect(latest.listings[0]?.rank).toBe(1);

    const first = store.createPendingApplication({
      userJid: "15550002222@s.whatsapp.net",
      listingId: latest.listings[0]!.id,
      now: 30,
      expiresAt: 100,
    });
    const second = store.createPendingApplication({
      userJid: "15550002222@s.whatsapp.net",
      listingId: latest.listings[0]!.id,
      now: 40,
      expiresAt: 50,
    });
    expect(store.getApplication(first.id)?.status).toBe("cancelled");
    expect(store.expirePending(50).map((item) => item.applicationId)).toEqual([second.id]);
    expect(store.getApplication(second.id)?.status).toBe("cancelled");
    expect(store.takePending("15550002222@s.whatsapp.net", 60).kind).toBe("none");

    const active = store.createPendingApplication({
      userJid: "15550002222@s.whatsapp.net",
      listingId: latest.listings[0]!.id,
      now: 70,
      expiresAt: 200,
    });
    store.markApplication(active.id, "running", "Submitting.", 80, "run-1");
    store.markApplication(active.id, "submitted", "Application received", 90);
    const found = store.findByPrefix("15550002222@s.whatsapp.net", active.id.slice(0, 8));
    expect(found).toHaveLength(1);
    expect(found[0]?.status).toBe("submitted");
    expect(found[0]?.runId).toBe("run-1");
    expect(found[0]?.summary).toBe("Application received");
    store.close();
  });

  it("keeps rankable catalog rows and drops listings a complete refresh no longer returns", () => {
    const store = open();
    const now = Date.UTC(2026, 9, 13);
    const nurse = toCatalogListing(
      posting({
        sourceId: "workable:kuda",
        externalId: "nurse",
        title: "Ward nurse",
        organisation: "Kuda",
        url: "https://apply.workable.com/j/nurse",
        locationText: "Lagos, Nigeria",
        educationText: "BSc",
      }),
      now,
    );
    const senior = toCatalogListing(
      posting({
        sourceId: "workable:kuda",
        externalId: "director",
        title: "Senior director",
        organisation: "Kuda",
        url: "https://apply.workable.com/j/director",
        locationText: "Lagos, Nigeria",
      }),
      now,
    );
    store.upsertCatalog([nurse, senior]);
    expect(store.listRankableCatalog(now).map((item) => item.externalId)).toEqual(["nurse"]);
    store.deactivateMissing("workable:kuda", ["director"], now + 1);
    expect(store.listRankableCatalog(now).map((item) => item.title)).toEqual([]);
    store.close();
  });

  it("round-trips a posted date and keeps a missing one null", () => {
    const store = open();
    const now = Date.UTC(2026, 9, 14);
    const posted = Date.UTC(2026, 9, 11);
    const listing = toCatalogListing(
      posting({
        sourceId: "ashby:paystack",
        externalId: "fe",
        title: "Frontend Intern",
        organisation: "Paystack",
        url: "https://jobs.ashbyhq.com/paystack/frontend-intern",
        locationText: "Lagos, Nigeria",
        description: "Build React features for the checkout team. Bachelor degree.",
        employmentType: "Internship",
        postedAt: posted,
      }),
      now,
    );
    expect(listing.postedAt).toBe(posted);
    expect(listing.fetchedAt).toBe(now);
    expect(listing.commitment).toBe("internship");
    expect(listing.summary).toBe("Build React features for the checkout team");
    const undated = toCatalogListing(
      posting({
        sourceId: "ashby:paystack",
        externalId: "blank",
        title: "Backend Intern",
        organisation: "Paystack",
        url: "https://jobs.ashbyhq.com/paystack/backend-intern",
        locationText: "Lagos, Nigeria",
        description: "Bachelor degree.",
      }),
      now,
    );
    expect(undated.postedAt).toBeNull();
    store.upsertCatalog([listing, undated]);
    expect(store.listRankableCatalog(now).find((item) => item.externalId === "fe")).toMatchObject({
      postedAt: posted,
      commitment: "internship",
    });
    expect(store.listRankableCatalog(now).find((item) => item.externalId === "blank")?.postedAt).toBeNull();
    store.saveSearch({
      userJid: "15550002222@s.whatsapp.net",
      role: "frontend",
      location: "Lagos",
      query: "frontend",
      createdAt: now,
      listings: [{
        title: listing.title,
        siteName: listing.organisation,
        url: listing.url,
        snippet: listing.snippet,
        postedAt: listing.postedAt,
        commitment: listing.commitment,
        workplace: "on-site",
        summary: listing.summary,
      }],
    });
    expect(store.latestSearch("15550002222@s.whatsapp.net")?.listings[0]).toMatchObject({
      postedAt: posted,
      commitment: "internship",
      workplace: "on-site",
      summary: "Build React features for the checkout team",
    });
    store.close();
  });

  it("finds a profile by CV token and deletes only that student's rows", () => {
    const store = open();
    const token = "ab".repeat(16);
    store.saveProfile(profile({ cvToken: token, cvFileName: "ada.pdf", cvUrl: "" }));
    store.saveProfile(profile({ cvToken: token, cvFileName: "ada.pdf", cvUrl: "", links: "https://linkedin.com/in/ada\nhttps://github.com/ada" }));
    expect(store.getProfile("15550002222@s.whatsapp.net")?.links).toContain("https://github.com/ada");
    store.saveIntake({
      userJid: "15550002222@s.whatsapp.net",
      url: "https://jobs.example/nurse",
      title: "Ward nurse",
      company: "Kuda",
      location: "Lagos",
      fields: [{ key: "email", label: "email" }],
      extras: {},
      eligibilityNote: "",
      createdAt: 5,
      stage: "need_cv",
      cvDeclined: false,
      listingId: "listing-1",
    });
    expect(store.getIntake("15550002222@s.whatsapp.net")).toMatchObject({
      stage: "need_cv",
      listingId: "listing-1",
      cvDeclined: false,
    });
    expect(store.getIntake("15550003333@s.whatsapp.net")).toBeNull();
    expect(store.profileByCvToken(token)).toEqual({ fileName: "ada.pdf" });
    expect(store.profileByCvToken("not-a-token")).toBeNull();
    store.saveSearch({
      userJid: "15550002222@s.whatsapp.net",
      role: "nurse",
      location: "Lagos",
      query: "nurse",
      createdAt: 2,
      listings: [{ title: "Ward nurse", siteName: "example", url: "https://example.com/nurse", snippet: "" }],
    });
    const now = Date.UTC(2026, 9, 13);
    store.upsertCatalog([
      toCatalogListing(
        posting({
          sourceId: "workable:kuda",
          externalId: "nurse",
          title: "Ward nurse",
          organisation: "Kuda",
          url: "https://apply.workable.com/j/nurse",
          locationText: "Lagos, Nigeria",
          educationText: "BSc",
        }),
        now,
      ),
    ]);
    store.appendChat("15550002222@s.whatsapp.net", "nurse jobs", "Ward nurse", 3);
    const draft = emptyDraft(3);
    draft.company = "Goldman Sachs";
    draft.role = "data analytics";
    store.saveSearchDraft("15550002222@s.whatsapp.net", draft, 3);
    expect(store.getSearchDraft("15550002222@s.whatsapp.net", 3)?.company).toBe("Goldman Sachs");
    expect(store.recentChat("15550002222@s.whatsapp.net").map((turn) => turn.role)).toEqual(["user", "assistant"]);
    store.deleteStudent("15550002222@s.whatsapp.net");
    expect(store.getProfile("15550002222@s.whatsapp.net")).toBeNull();
    expect(store.latestSearch("15550002222@s.whatsapp.net")).toBeNull();
    expect(store.recentChat("15550002222@s.whatsapp.net")).toEqual([]);
    expect(store.profileByCvToken(token)).toBeNull();
    expect(store.listRankableCatalog(now).map((item) => item.externalId)).toEqual(["nurse"]);
    expect(store.outboundRef("list-1")).toBeNull();
    expect(store.getSearchDraft("15550002222@s.whatsapp.net", 3)).toBeNull();
    store.close();
  });

  it("looks up a sent list by message id and drops it with the student", () => {
    const store = Store.open(":memory:");
    const user = "15550002222@s.whatsapp.net";
    const saved = store.saveSearch({
      userJid: user,
      role: "nurse",
      location: "Lagos",
      query: "nurse",
      createdAt: 1_000,
      listings: [
        { title: "Older two", siteName: "A", url: "https://jobs.example/older-2", snippet: "two" },
      ],
    });
    store.rememberOutbound({
      messageId: "list-1",
      chatJid: user,
      kind: "results",
      searchId: saved.id,
      applicationId: "",
      now: 1_000,
    });
    expect(store.outboundRef("list-1")?.searchId).toBe(saved.id);
    expect(store.searchById(saved.id)?.listings[0]?.url).toBe("https://jobs.example/older-2");
    const week = 7 * 24 * 60 * 60 * 1000;
    store.rememberOutbound({
      messageId: "list-2",
      chatJid: user,
      kind: "summary",
      searchId: "",
      applicationId: "app-1",
      now: 1_000 + week + 1,
    });
    expect(store.outboundRef("list-1", 1_000 + week + 1)).toBeNull();
    expect(store.outboundRef("list-2")?.kind).toBe("summary");
    store.deleteStudent(user);
    expect(store.outboundRef("list-2")).toBeNull();
    expect(store.searchById(saved.id)).toBeNull();
    store.close();
  });

  it("hides a search and saved filters once they are older than six hours", () => {
    const store = Store.open(":memory:");
    const user = "15550002222@s.whatsapp.net";
    const createdAt = 1_000;
    const ttl = 6 * 60 * 60 * 1000;
    store.saveSearch({
      userJid: user,
      role: "auditor",
      location: "Nairobi",
      query: "secret auditor",
      createdAt,
      listings: [{ title: "Secret auditor", siteName: "Other", url: "https://jobs.example/secret", snippet: "" }],
    });
    store.saveChatFilters(
      user,
      { type: "job", country: "KE", level: null, location: "Nairobi", remote: false },
      createdAt,
    );
    expect(store.latestSearch(user)?.listings[0]?.title).toBe("Secret auditor");
    expect(store.latestSearch(user, createdAt + ttl)?.listings[0]?.title).toBe("Secret auditor");
    expect(store.latestSearch(user, createdAt + ttl + 1)).toBeNull();
    expect(store.getChatFilters(user)?.location).toBe("Nairobi");
    expect(store.getChatFilters(user, createdAt + ttl + 1)).toBeNull();
    store.close();
  });

  it("keeps the last eight spoken turns for one chat", () => {
    const store = Store.open(":memory:");
    const user = "15550002222@s.whatsapp.net";
    for (let index = 0; index < 5; index += 1) {
      store.appendChat(user, `user ${index}`, `assistant ${index}`, index);
    }
    const turns = store.recentChat(user);
    expect(turns).toHaveLength(8);
    expect(turns[0]?.content).toBe("user 1");
    expect(turns[7]?.content).toBe("assistant 4");
    expect(turns.map((turn) => turn.content).join(" ")).not.toContain("user 0");
    store.close();
  });

  it("counts senders as salted hashes and keeps message text out of the database", () => {
    const path = join(tmpdir(), `kngfshr-traffic-${Date.now()}.sqlite`);
    const store = Store.open(path);
    const at = Date.UTC(2026, 9, 14, 12);
    const phone = "2348023008587@s.whatsapp.net";
    store.recordTraffic({ senderJid: phone, isGroup: false, community: false, at });
    store.recordTraffic({ senderJid: phone, isGroup: true, community: true, at });
    store.recordTraffic({
      senderJid: "15550003333@s.whatsapp.net",
      isGroup: true,
      community: false,
      at: at - 8 * 86_400_000,
    });
    const stats = store.trafficSnapshot(at);
    expect(stats.users).toBe(2);
    expect(stats).toMatchObject({ messages: 3, dms: 1, groups: 2, community: 1 });
    expect(stats.today).toEqual({ messages: 2, dms: 1, groups: 1, community: 1 });
    expect(stats.week).toEqual({ messages: 2, dms: 1, groups: 1, community: 1 });
    store.deleteStudent(phone);
    expect(store.trafficSnapshot(at).users).toBe(1);
    expect(store.trafficSnapshot(at).messages).toBe(3);
    store.close();
    const raw = readFileSync(path);
    expect(raw.includes(Buffer.from("2348023008587"))).toBe(false);
    expect(raw.includes(Buffer.from("@s.whatsapp.net"))).toBe(false);
    expect(raw.includes(Buffer.from("@g.us"))).toBe(false);
    expect(raw.includes(Buffer.from("just chatting"))).toBe(false);
  });

  it("opens a database from before the profile, intake, and traffic columns", () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-old-"));
    const path = join(dir, "kngfshr.sqlite");
    const db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE profiles (
        user_jid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT NOT NULL,
        cv_url TEXT NOT NULL,
        skills TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO profiles (user_jid, name, email, phone, cv_url, skills, updated_at)
      VALUES ('15550002222@s.whatsapp.net', 'Ada', 'ada@university.edu', '2348012345678', '', 'python', 10);
      CREATE TABLE searches (
        id TEXT PRIMARY KEY, user_jid TEXT NOT NULL, role TEXT NOT NULL,
        location TEXT NOT NULL, query TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE listings (
        id TEXT PRIMARY KEY, search_id TEXT NOT NULL, rank INTEGER NOT NULL,
        title TEXT NOT NULL, site_name TEXT NOT NULL, url TEXT NOT NULL, snippet TEXT NOT NULL
      );
      CREATE TABLE applications (
        id TEXT PRIMARY KEY, user_jid TEXT NOT NULL, listing_id TEXT NOT NULL, status TEXT NOT NULL,
        tinyfish_run_id TEXT, summary TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE apply_intake (
        user_jid TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL, company TEXT NOT NULL,
        location TEXT NOT NULL, fields_json TEXT NOT NULL, extras_json TEXT NOT NULL,
        eligibility_note TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      INSERT INTO apply_intake VALUES (
        '15550002222@s.whatsapp.net', 'https://jobs.example/nurse', 'Nurse', 'Kuda', 'Lagos', '[]', '{}', '', 5
      );
      CREATE TABLE catalog (
        id TEXT PRIMARY KEY, source_id TEXT NOT NULL, external_id TEXT NOT NULL, title TEXT NOT NULL,
        organisation TEXT NOT NULL, url TEXT NOT NULL, type TEXT NOT NULL, field TEXT NOT NULL,
        skills_json TEXT NOT NULL, country TEXT NOT NULL, city TEXT NOT NULL, remote TEXT NOT NULL,
        visa TEXT NOT NULL, international TEXT NOT NULL, education_json TEXT NOT NULL,
        final_year_only INTEGER NOT NULL, student_eligible INTEGER NOT NULL, deadline_at INTEGER,
        snippet TEXT NOT NULL, active INTEGER NOT NULL, fetched_at INTEGER NOT NULL
      );
    `);
    db.close();

    const store = Store.open(path);
    expect(store.getProfile("15550002222@s.whatsapp.net")).toMatchObject({
      name: "Ada",
      links: "",
      school: "",
      city: "",
    });
    expect(store.getIntake("15550002222@s.whatsapp.net")).toMatchObject({
      stage: "fields",
      cvDeclined: false,
      listingId: "",
    });
    const at = Date.UTC(2026, 9, 14, 12);
    store.recordTraffic({ senderJid: "15550002222@s.whatsapp.net", isGroup: false, community: false, at });
    expect(store.trafficSnapshot(at).messages).toBe(1);
    store.close();

    const again = Store.open(path);
    expect(again.getProfile("15550002222@s.whatsapp.net")?.links).toBe("");
    expect(again.trafficSnapshot(at).users).toBe(1);
    again.close();
  });

  it("reopens a poll secret, the last vote, and the chat switch", () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-poll-store-"));
    const path = join(dir, "polls.sqlite");
    const secret = new Uint8Array(32);
    secret[0] = 7;
    secret[31] = 9;
    const first = Store.open(path);
    first.savePoll({
      id: "poll1",
      chatJid: "120363999@g.us",
      creatorJid: "15550001111:1@s.whatsapp.net",
      creatorJids: ["15550001111:1@s.whatsapp.net", "15550001111@s.whatsapp.net", "999@lid"],
      secret,
      options: [
        { name: "Apply 2", id: "apply 2" },
        { name: "Confirm", id: "confirm" },
      ],
      createdAt: 1_000,
    });
    first.rememberPollSelection("poll1", "15550002222", "apply 2", 1_000);
    first.setChatPolls("120363999@g.us", false, 1_000);
    first.close();

    const second = Store.open(path);
    const poll = second.getPoll("poll1");
    expect(poll?.secret).toEqual(secret);
    expect(poll?.creatorJids).toContain("999@lid");
    expect(poll?.options.map((option) => option.id)).toEqual(["apply 2", "confirm"]);
    expect(second.lastPollSelection("poll1", "15550002222")).toBe("apply 2");
    expect(second.chatPollsEnabled("120363999@g.us")).toBe(false);
    expect(second.chatPollsEnabled("15550002222@s.whatsapp.net")).toBeNull();
    second.close();
  });

  it("reopens a reminder, a geocode, and a pin, and drops them when the student is deleted", () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-remind-"));
    const path = join(dir, "reminders.sqlite");
    const user = "15550002222@s.whatsapp.net";
    const device = "15550002222:1@s.whatsapp.net";
    const now = Date.UTC(2026, 10, 1, 12, 0, 0);
    const first = Store.open(path);
    const drafts = planReminders({
      userJid: user,
      title: "Ward nurse",
      company: "Kuda",
      url: "https://jobs.example/ward",
      place: "Lagos, Nigeria",
      deadlineText: "2026-11-20",
      appliedAt: now,
      now,
      timeZone: "Africa/Lagos",
      language: "en",
    });
    expect(first.insertReminders(drafts, now)).toHaveLength(2);
    expect(first.insertReminders(drafts, now)).toHaveLength(0);
    first.writeGeocode("lagos, nigeria", { latitude: 6.45, longitude: 3.4, name: "Lagos", address: "Lagos, Nigeria", confidence: 0.6 }, now);
    first.writeGeocode("nowhere", null, now);
    first.rememberPin(device, "https://jobs.example/ward", now);
    first.close();

    const second = Store.open(path);
    expect(second.listReminders(device).map((reminder) => reminder.kind)).toEqual(["followup", "deadline"]);
    expect(second.readGeocode("lagos, nigeria")?.hit).toMatchObject({ latitude: 6.45, longitude: 3.4 });
    expect(second.readGeocode("nowhere")).toEqual({ hit: null });
    expect(second.pinSent(user, "https://jobs.example/ward")).toBe(true);
    expect(second.takeUnsentReminderCards(device)).toHaveLength(2);
    const fireAt = second.listReminders(user)[0]?.fireAt ?? 0;
    expect(second.claimDueReminders(fireAt - 1, REMINDER_GRACE_MS)).toEqual([]);
    const due = second.claimDueReminders(fireAt + 60_000, REMINDER_GRACE_MS);
    expect(due.map((reminder) => reminder.kind)).toEqual(["followup"]);
    expect(second.claimDueReminders(fireAt + 40 * 60 * 60 * 1000, REMINDER_GRACE_MS)).toEqual([]);
    expect(second.listReminders(user).map((reminder) => reminder.kind)).toEqual(["deadline"]);
    const snoozed = second.snoozeLatest(user, fireAt + 60_000, "Africa/Lagos");
    expect(snoozed?.kind).toBe("followup");
    expect(second.takeUnsentReminderCards(user).map((reminder) => reminder.kind)).toEqual(["followup"]);
    second.deleteStudent(user);
    expect(second.listReminders(user)).toEqual([]);
    expect(second.pinSent(user, "https://jobs.example/ward")).toBe(false);
    expect(second.readGeocode("lagos, nigeria")?.hit?.latitude).toBe(6.45);
    second.close();
  });
});
