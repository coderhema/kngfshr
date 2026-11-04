import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parseCommand } from "../commands/parse.js";
import { startCvHost } from "../cv/host.js";
import { BOT, GROUP, NOW, USER, message, setup } from "../testing/bot-harness.js";
import { confidenceLine, contactForCompany } from "./contacts.js";
import { draftFounderEmail, shortenEmail } from "./draft.js";
import { GMAIL_SCOPES, encodeRaw, googleAuthUrl, rfc822, threadHasReply } from "./gmail.js";
import { canSendNew, lagosDayStart, nextFollowUpAt, NEW_EMAILS_PER_DAY } from "./policy.js";
import { OutreachRepo } from "./repo.js";
import { actOnOutreach, type OutreachMailer } from "./flow.js";
import { tickOutreach } from "./tick.js";

const DAY = Date.parse("2026-10-15T12:00:00Z");
const OAUTH_ON = { googleOauthClientId: "client-id", googleOauthClientSecret: "client-secret" };
const KEY = Buffer.alloc(32, 7);

describe("founder email policy", () => {
  it("schedules one follow-up and caps new emails at five a day and twenty a week", () => {
    expect(nextFollowUpAt(DAY, 0)).toBe(DAY + 4 * 86_400_000);
    expect(nextFollowUpAt(DAY, 1)).toBeNull();
    expect(canSendNew(4)).toBe(true);
    expect(canSendNew(NEW_EMAILS_PER_DAY)).toBe(false);
    expect(canSendNew(0, 19)).toBe(true);
    expect(canSendNew(0, 20)).toBe(false);
    expect(lagosDayStart(DAY)).toBe(Date.parse("2026-10-15T00:00:00+01:00"));
  });

  it("drafts from the CV fields and does not invent an email", () => {
    const drafted = draftFounderEmail({
      studentName: "Ada Lovelace",
      school: "Test University",
      field: "Computer Science",
      skills: "TypeScript",
      graduationYear: 2027,
      company: "Clinikally",
      role: "Software Engineer",
      founder: "Arjun Soin · Founder",
      news: "Open on the YC jobs page. Gurugram",
    });
    expect(drafted.body).toContain("Ada Lovelace");
    expect(drafted.body).toContain("Clinikally");
    expect(drafted.body).toContain("Software Engineer");
    expect(drafted.body).not.toContain("@");
    expect(shortenEmail(drafted.body).split(/(?<=[.?!])\s+/).length).toBeLessThanOrEqual(2);
  });

  it("labels an unconfirmed address and refuses to guess when there is none", () => {
    const contacts = [
      {
        slug: "clinikally",
        name: "Clinikally",
        email: "person@clinikally.example",
        provenance: "hiring ownership unconfirmed",
        confidence: "unconfirmed" as const,
      },
    ];
    const found = contactForCompany("Clinikally", contacts);
    expect(found?.confidence).toBe("unconfirmed");
    expect(confidenceLine("Clinikally", found)).toMatch(/Unconfirmed contact/);
    expect(confidenceLine("Clinikally", found)).toMatch(/not confirmed/);
    expect(confidenceLine("Missing", null)).toMatch(/won't guess/);
  });

  it("builds a Gmail message and only treats someone else's From as a reply", () => {
    expect(GMAIL_SCOPES).toEqual([
      "https://www.googleapis.com/auth/gmail.send",
      "https://www.googleapis.com/auth/gmail.metadata",
    ]);
    const raw = rfc822({ from: "ada@university.edu", to: "person@clinikally.example", subject: "Hello", body: "Hi" });
    expect(raw).toContain("To: person@clinikally.example");
    expect(encodeRaw(raw).length).toBeGreaterThan(10);
    const url = googleAuthUrl({ clientId: "client", redirectUri: "https://example.com/cb", state: "abc" });
    expect(url).toContain("gmail.send");
    expect(url).toContain("gmail.metadata");
    expect(url).not.toContain("gmail.readonly");
    expect(url).not.toContain("client_secret");
    expect(threadHasReply([{ from: "Ada <ada@university.edu>", snippet: "Hi" }], "ada@university.edu")).toBe(false);
    expect(threadHasReply([{ from: "Founder <person@clinikally.example>", snippet: "Can you interview?" }], "ada@university.edu")).toBe(true);
  });
});

describe("founder email on WhatsApp", () => {
  it("does not send until the student taps Send, and uses mailto when Gmail is not connected", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yc-contacts-"));
    const contactsPath = join(dir, "contacts.json");
    writeFileSync(
      contactsPath,
      JSON.stringify([
        {
          slug: "clinikally",
          name: "Clinikally",
          email: "person@clinikally.example",
          provenance: "hiring ownership unconfirmed",
          confidence: "unconfirmed",
        },
      ]),
    );
    const repo = OutreachRepo.open(":memory:");
    const sent: string[] = [];
    const mailer: OutreachMailer = {
      connected: () => false,
      connectUrl: () => "https://example.com/oauth/google/start?state=test",
      ownEmail: () => "",
      send: (input) => {
        sent.push(input.to);
        return Promise.resolve({ threadId: "t1", messageId: "m1" });
      },
      threadMessages: () => Promise.resolve([]),
    };
    const { bot, store } = setup(OAUTH_ON, { outreach: { repo, contactsPath, mailer }, now: () => NOW });
    store.saveSearch({
      userJid: USER,
      role: "Software Engineer",
      location: "",
      query: "Clinikally",
      createdAt: NOW,
      listings: [
        {
          title: "Software Engineer",
          siteName: "Clinikally",
          url: "https://www.ycombinator.com/companies/clinikally/jobs/AbC123-software-engineer",
          snippet: "Open on the YC jobs page. Gurugram",
        },
      ],
    });
    const draft = await bot.handle(message({ id: "f1", text: "founder 1" }), BOT);
    expect(draft[0]?.text).toMatch(/Unconfirmed contact/);
    expect(draft[0]?.text).toMatch(/not confirmed/);
    expect(draft[0]?.text).toMatch(/Nothing is sent until you tap Send/);
    expect(draft[0]?.prompt?.sections[0]?.choices.map((choice) => choice.id)).toContain("outreach send");
    expect(sent).toEqual([]);

    const held = await bot.handle(message({ id: "f2", text: "outreach send" }), BOT);
    expect(held[0]?.text).toMatch(/Nothing was sent/);
    expect(held[0]?.text).toMatch(/mailto:person@clinikally\.example/);
    expect(sent).toEqual([]);

    mailer.connected = () => true;
    mailer.ownEmail = () => "ada@university.edu";
    const gone = await bot.handle(message({ id: "f3", text: "outreach send" }), BOT);
    expect(gone[0]?.text).toMatch(/Sent from your Gmail/);
    expect(sent).toEqual(["person@clinikally.example"]);
    expect(repo.summary(USER, NOW)).toMatchObject({ sent: 1, replies: 0, interviews: 0 });

    const summary = await bot.handle(message({ id: "f4", text: "!outreach" }), BOT);
    expect(summary[0]?.text).toMatch(/emails out: 1/);
    repo.close();
  });

  it("keeps the address out of the group chat", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yc-group-"));
    const contactsPath = join(dir, "contacts.json");
    writeFileSync(
      contactsPath,
      JSON.stringify([
        {
          slug: "clinikally",
          name: "Clinikally",
          email: "person@clinikally.example",
          provenance: "Published company hiring mailbox",
          confidence: "published",
        },
      ]),
    );
    const repo = OutreachRepo.open(":memory:");
    const { bot, store } = setup(OAUTH_ON, { outreach: { repo, contactsPath }, now: () => NOW });
    store.saveSearch({
      userJid: USER,
      role: "",
      location: "",
      query: "Clinikally",
      createdAt: NOW,
      listings: [
        {
          title: "Software Engineer",
          siteName: "Clinikally",
          url: "https://www.ycombinator.com/companies/clinikally/jobs/role",
          snippet: "Open on the YC jobs page",
        },
      ],
    });
    const replies = await bot.handle(
      message({ id: "g1", text: "founder 1", chatJid: GROUP, isGroup: true, mentionedJids: BOT }),
      BOT,
    );
    const group = replies.find((reply) => reply.jid === GROUP)?.text ?? "";
    const direct = replies.find((reply) => reply.jid === USER)?.text ?? "";
    expect(group).not.toContain("person@clinikally.example");
    expect(direct).toContain("person@clinikally.example");
    expect(direct).toMatch(/Published contact/);
    repo.close();
  });

  it("stops a follow-up when the founder replies and does not count it as a new email", async () => {
    const repo = OutreachRepo.open(":memory:");
    repo.insertThread({
      userJid: USER,
      company: "Clinikally",
      role: "Software Engineer",
      email: "person@clinikally.example",
      subject: "Hello",
      body: "Hi",
      gmailThreadId: "thread-1",
      gmailMessageId: "m1",
      sentAt: DAY - 5 * 86_400_000,
      followupsSent: 0,
      status: "open",
      updatedAt: DAY - 5 * 86_400_000,
    });
    const sends: string[] = [];
    const notes = await tickOutreach({
      repo,
      now: DAY,
      mailer: {
        connected: () => true,
        connectUrl: () => "",
        ownEmail: () => "ada@university.edu",
        send: () => {
          sends.push("follow");
          return Promise.resolve(null);
        },
        threadMessages: () => Promise.resolve([{ from: "Founder <person@clinikally.example>", snippet: "Let's interview Thursday" }]),
      },
    });
    expect(sends).toEqual([]);
    expect(notes[0]?.text).toMatch(/interview/);
    expect(repo.summary(USER, DAY).interviews).toBe(1);
    expect(parseCommand("outreach cancel").type).toBe("outreach");
    repo.close();
  });

  it("sends one follow-up in the same thread and refuses a sixth new email the same day", async () => {
    const repo = OutreachRepo.open(":memory:");
    repo.insertThread({
      userJid: USER,
      company: "Clinikally",
      role: "Software Engineer",
      email: "person@clinikally.example",
      subject: "Hello",
      body: "Hi",
      gmailThreadId: "thread-1",
      gmailMessageId: "m1",
      sentAt: DAY - 5 * 86_400_000,
      followupsSent: 0,
      status: "open",
      updatedAt: DAY - 5 * 86_400_000,
    });
    repo.setFollowup(1, true, DAY - 5 * 86_400_000);
    const sends: string[] = [];
    await tickOutreach({
      repo,
      now: DAY,
      mailer: {
        connected: () => true,
        connectUrl: () => "",
        ownEmail: () => "ada@university.edu",
        send: (input) => {
          sends.push(input.threadId ?? "");
          return Promise.resolve({ threadId: "thread-1", messageId: "m2" });
        },
        threadMessages: () => Promise.resolve([{ from: "Ada <ada@university.edu>", snippet: "Hi" }]),
      },
    });
    expect(sends).toEqual(["thread-1"]);
    expect(repo.summary(USER, DAY).sent).toBe(1);
    repo.saveDraft({
      userJid: USER,
      company: "Clinikally",
      role: "Software Engineer",
      url: "https://www.ycombinator.com/companies/clinikally/jobs/role",
      email: "person@clinikally.example",
      confidence: "published",
      provenance: "Published company hiring mailbox",
      subject: "Hello",
      body: "Hi",
      stage: "draft",
      updatedAt: DAY,
    });
    for (let index = 0; index < 5; index += 1) {
      repo.insertThread({
        userJid: USER,
        company: "Clinikally",
        role: "Software Engineer",
        email: "person@clinikally.example",
        subject: "Hello",
        body: "Hi",
        gmailThreadId: `extra-${index}`,
        gmailMessageId: `e-${index}`,
        sentAt: DAY,
        followupsSent: 0,
        status: "open",
        updatedAt: DAY,
      });
    }
    const blocked = await actOnOutreach({
      repo,
      userJid: USER,
      now: DAY,
      action: "send",
      mailer: {
        connected: () => true,
        connectUrl: () => "",
        ownEmail: () => "ada@university.edu",
        send: () => Promise.resolve({ threadId: "nope", messageId: "nope" }),
        threadMessages: () => Promise.resolve([]),
      },
    });
    expect(blocked.sent).toBe(false);
    expect(blocked.text).toMatch(/5 new emails today/);
    expect(blocked.text).toMatch(/Nothing was sent/);
    repo.close();
  });
});

describe("Google connect", () => {
  it("redirects a fresh state to Google and stores the mailbox after the callback", async () => {
    const repo = OutreachRepo.open(":memory:", KEY);
    const state = repo.saveState(USER, DAY);
    const hosted = await startCvHost({
      host: "127.0.0.1",
      port: 0,
      resolve: () => null,
      google: {
        clientId: "client",
        clientSecret: "secret",
        redirectUri: "https://example.com/oauth/google/callback",
        repo: () => repo,
        now: () => DAY,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes("oauth2.googleapis.com")) {
            return Response.json({ access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600 });
          }
          return Response.json({ emailAddress: "ada@university.edu" });
        },
      },
    });
    const start = await fetch(`http://127.0.0.1:${hosted.port}/oauth/google/start?state=${state}`, { redirect: "manual" });
    expect(start.status).toBe(302);
    const location = start.headers.get("location") ?? "";
    expect(location).toContain("https://accounts.google.com");
    expect(location).toContain("gmail.send");
    expect(location).not.toContain("secret");
    const next = new URL(location).searchParams.get("state") ?? "";
    const callback = await fetch(
      `http://127.0.0.1:${hosted.port}/oauth/google/callback?state=${next}&code=abc`,
      { redirect: "manual" },
    );
    const body = await callback.text();
    expect(callback.status).toBe(200);
    expect(body).toMatch(/Gmail is connected/);
    expect(body).not.toContain("refresh-token");
    expect(repo.getAccount(USER)?.email).toBe("ada@university.edu");
    hosted.server.close();
    repo.close();
  });
});
