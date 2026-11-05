import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parseCommand } from "../commands/parse.js";
import { startCvHost } from "../cv/host.js";
import { NOW, USER } from "../testing/bot-harness.js";
import { openToken, parseEncKey, sealToken } from "./crypto.js";
import { draftFounderEmail, MAX_DRAFT_WORDS } from "./draft.js";
import { actOnOutreach, prepareFounderDraft, type OutreachMailer } from "./flow.js";
import { outreachLookups } from "./lookups.js";
import { gmailMailer } from "./mailer.js";
import { OutreachKeyMissingError, OutreachRepo } from "./repo.js";
import { tickOutreach } from "./tick.js";
import { configForTests } from "../config.js";

const KEY = Buffer.alloc(32, 9);
const DAY = Date.parse("2026-11-04T12:00:00Z");

function thread(repo: OutreachRepo, sentAt: number, id = "t1"): void {
  repo.insertThread({
    userJid: USER, company: "Acme", role: "Intern", email: "f@acme.example", subject: "Hi", body: "Hi",
    gmailThreadId: id, gmailMessageId: `m-${id}`, sentAt, followupsSent: 0, status: "open", updatedAt: sentAt,
  });
}

function quietMailer(over: Partial<OutreachMailer> = {}): OutreachMailer {
  return {
    connected: () => true,
    connectUrl: () => "",
    ownEmail: () => "ada@uni.example",
    send: () => Promise.resolve({ threadId: "t-new", messageId: "m-new" }),
    threadMessages: () => Promise.resolve([]),
    ...over,
  };
}

describe("token encryption", () => {
  it("accepts 32-byte base64 or hex keys and round-trips", () => {
    expect(parseEncKey("")).toBeNull();
    expect(parseEncKey("short")).toBeNull();
    expect(parseEncKey(KEY.toString("base64"))?.length).toBe(32);
    expect(parseEncKey(KEY.toString("hex"))?.length).toBe(32);
    const sealed = sealToken(KEY, "refresh-secret");
    expect(sealed).not.toContain("refresh-secret");
    expect(openToken(KEY, sealed)).toBe("refresh-secret");
    expect(openToken(Buffer.alloc(32, 1), sealed)).toBeNull();
  });

  it("stores Gmail tokens encrypted on disk and refuses without a key", () => {
    const path = join(mkdtempSync(join(tmpdir(), "outreach-")), "o.sqlite");
    const repo = OutreachRepo.open(path, KEY);
    repo.saveAccount({ userJid: USER, email: "ada@uni.example", refreshToken: "refresh-secret", accessToken: "access-secret", accessExpiresAt: 1 });
    const raw = new DatabaseSync(path).prepare("SELECT refresh_token, access_token FROM gmail_accounts").get() as Record<string, string>;
    expect(raw.refresh_token).not.toContain("refresh-secret");
    expect(raw.access_token).not.toContain("access-secret");
    expect(repo.getAccount(USER)?.refreshToken).toBe("refresh-secret");
    const bare = OutreachRepo.open(":memory:");
    expect(() => bare.saveAccount({ userJid: USER, email: "a@b.c", refreshToken: "r", accessToken: "", accessExpiresAt: 0 })).toThrow(OutreachKeyMissingError);
    expect(bare.canStoreTokens()).toBe(false);
  });
});

describe("outreach asks", () => {
  it("parses plain-language asks", () => {
    expect(parseCommand("reach out to 2")).toEqual({ type: "founder", rank: 2 });
    expect(parseCommand("email the founder of Paystack")).toEqual({ type: "founder", rank: 0, company: "Paystack" });
    expect(parseCommand("How's it going?")).toEqual({ type: "outreach", action: "summary" });
    expect(parseCommand("disconnect gmail")).toEqual({ type: "outreach", action: "disconnect" });
    expect(parseCommand("follow up yes")).toEqual({ type: "outreach", action: "followup_yes" });
    expect(parseCommand("outreach followup no")).toEqual({ type: "outreach", action: "followup_no" });
  });
});

describe("drafting", () => {
  it("uses Context.dev for the name, Exa for real news, never guesses an email, and stays under 120 words", async () => {
    const repo = OutreachRepo.open(":memory:", KEY);
    const shown = await prepareFounderDraft({
      repo, contactsPath: "/nonexistent.json", userJid: USER, now: DAY,
      profile: null,
      listing: { title: "Frontend Intern", siteName: "Acme", url: "https://acme.example/jobs/1", snippet: "" },
      lookups: { person: async () => ({ name: "Tola Ade", title: "Co-founder" }), news: async () => "Acme raises $5M seed to expand in Lagos" },
    });
    expect(shown.text).toMatch(/Tola Ade, Co-founder/);
    expect(shown.text).toMatch(/won't guess/);
    const draft = repo.getDraft(USER)!;
    expect(draft.email).toBe("");
    expect(draft.body).toContain("Hi Tola");
    expect(draft.body).toContain("Acme raises $5M seed");
    expect(draft.body).not.toMatch(/hope this (?:email )?finds you well/i);
    expect(repo.dailyCounts(0)[0]?.drafted).toBe(1);
    const long = draftFounderEmail({
      studentName: "Ada", school: "Yabatech", field: "Computer Science", skills: "x ".repeat(200), graduationYear: 2027,
      company: "Acme", role: "Intern", founder: "Tola", news: "y ".repeat(200), companyNews: "z ".repeat(200),
    });
    expect(long.body.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(MAX_DRAFT_WORDS);
  });

  it("lookups call Context.dev and Exa with mocked responses", async () => {
    const lookups = outreachLookups({
      contextDevApiKey: "ctxt_test",
      now: () => DAY,
      fetchImpl: async () =>
        Response.json({
          results: [
            { name: "Sam Recruiter", profiles: [], location: { country_code: "NG", region: null, city: "Lagos" }, role: { title: "Talent Partner", company: { name: "Acme", domain: "acme.example" } }, is_founder: false },
            { name: "Tola Ade", profiles: [], location: { country_code: "NG", region: null, city: "Lagos" }, role: { title: "CEO", company: { name: "Acme", domain: "acme.example" } }, is_founder: true },
          ],
          key_metadata: { credits_consumed: 10, credits_remaining: 990 },
        }),
      exa: { search: async () => [{ id: "1", url: "u", title: "Acme raises $5M seed | TechCabal", publishedDate: "", author: "", text: "", highlights: [], summary: "", links: [] }] },
    });
    expect(await lookups.person!("Acme", "Intern")).toEqual({ name: "Tola Ade", title: "CEO" });
    expect(await lookups.news!("Acme")).toBe("Acme raises $5M seed");
  });

  it("falls back to Exa people search when Context.dev fails, preferring founders at the company", async () => {
    const queries: Array<Record<string, unknown>> = [];
    const person = (name: string, title: string, company: string) => ({
      id: name, url: `https://linkedin.com/in/${name.split(" ")[0]?.toLowerCase()}`, title: `${name} - ${title} - ${company} | LinkedIn`, publishedDate: "", author: "", text: "", highlights: [], summary: "", links: [],
      entities: [{ type: "person", properties: { name, location: "Lagos, Nigeria", workHistory: [{ title, dates: { from: "2023", to: null }, company: { name: company } }] } }],
    });
    const lookups = outreachLookups({
      contextDevApiKey: "ctxt_test",
      fetchImpl: async () => Response.json({ error_code: "RATE_LIMITED" }, { status: 429 }),
      now: () => DAY,
      exa: {
        search: async (input) => {
          queries.push(input as unknown as Record<string, unknown>);
          if (input.category === "people") return [person("Sam Recruiter", "Talent Partner", "Acme"), person("Other Founder", "Founder", "Elsewhere Ltd"), person("Tola Ade", "CEO", "Acme")];
          return [{ id: "1", url: "u", title: "Acme raises $5M seed | TechCabal", publishedDate: "", author: "", text: "", highlights: [], summary: "", links: [] }];
        },
      },
    });
    expect(await lookups.person!("Acme", "Intern")).toEqual({ name: "Tola Ade", title: "CEO" });
    expect(queries[0]).toMatchObject({ category: "people", query: expect.stringMatching(/founders.*at Acme$/) });
    expect(queries[0]).not.toHaveProperty("startPublishedDate");
    expect(await lookups.news!("Acme")).toBe("Acme raises $5M seed");
  });
});

describe("sending rules", () => {
  it("never sends without send, refuses stale drafts, and asks about a follow-up after sending", async () => {
    const repo = OutreachRepo.open(":memory:", KEY);
    const sent: string[] = [];
    const mailer = quietMailer({ send: (m) => { sent.push(m.to); return Promise.resolve({ threadId: "t9", messageId: "m9" }); } });
    repo.saveDraft({ userJid: USER, company: "Acme", role: "Intern", url: "", email: "f@acme.example", confidence: "published", provenance: "site", subject: "S", body: "B", stage: "draft", updatedAt: DAY - 2 * 86_400_000 });
    const stale = await actOnOutreach({ repo, mailer, userJid: USER, now: DAY, action: "send" });
    expect(stale.sent).toBe(false);
    expect(sent).toEqual([]);
    const shorter = await actOnOutreach({ repo, mailer, userJid: USER, now: DAY, action: "shorter" });
    expect(shorter.sent).toBe(false);
    expect(sent).toEqual([]);
    const ok = await actOnOutreach({ repo, mailer, userJid: USER, now: DAY, action: "send" });
    expect(ok.sent).toBe(true);
    expect(ok.text).toMatch(/follow up yes/);
    expect(sent).toEqual(["f@acme.example"]);
    const again = await actOnOutreach({ repo, mailer, userJid: USER, now: DAY, action: "send" });
    expect(again.sent).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("caps new emails at twenty a week", async () => {
    const repo = OutreachRepo.open(":memory:", KEY);
    for (let day = 1; day <= 5; day += 1) for (let i = 0; i < 4; i += 1) thread(repo, DAY - day * 86_400_000, `w${day}-${i}`);
    repo.saveDraft({ userJid: USER, company: "Acme", role: "Intern", url: "", email: "f@acme.example", confidence: "published", provenance: "site", subject: "S", body: "B", stage: "draft", updatedAt: DAY });
    const blocked = await actOnOutreach({ repo, mailer: quietMailer(), userJid: USER, now: DAY, action: "send" });
    expect(blocked.sent).toBe(false);
    expect(blocked.text).toMatch(/20 new emails this week/);
  });

  it("follows up once only after a yes, checks replies at most every 30 minutes", async () => {
    const repo = OutreachRepo.open(":memory:", KEY);
    thread(repo, DAY - 5 * 86_400_000);
    const sends: string[] = [];
    const checks: string[] = [];
    const mailer = quietMailer({
      send: (m) => { sends.push(m.threadId ?? ""); return Promise.resolve({ threadId: "t1", messageId: "m2" }); },
      threadMessages: (_u, id) => { checks.push(id); return Promise.resolve([]); },
    });
    await tickOutreach({ repo, mailer, now: DAY });
    expect(sends).toEqual([]); // no yes yet
    await tickOutreach({ repo, mailer, now: DAY + 60_000 });
    expect(checks).toHaveLength(1); // throttled
    await actOnOutreach({ repo, mailer, userJid: USER, now: DAY, action: "followup_yes" });
    await tickOutreach({ repo, mailer, now: DAY + 31 * 60_000 });
    expect(sends).toEqual(["t1"]);
    await tickOutreach({ repo, mailer, now: DAY + 10 * 86_400_000 });
    expect(sends).toEqual(["t1"]); // max one
    const notes = await tickOutreach({ repo, mailer: quietMailer({ threadMessages: () => Promise.resolve([{ from: "Tola <f@acme.example>", snippet: "Let's talk" }]) }), now: DAY + 11 * 86_400_000 });
    expect(notes[0]?.text).toMatch(/Acme replied/);
    expect(repo.totals(0)).toMatchObject({ replied: 1, followup: 1 });
  });

  it("disconnect revokes at Google and deletes the tokens", async () => {
    const repo = OutreachRepo.open(":memory:", KEY);
    repo.saveAccount({ userJid: USER, email: "ada@uni.example", refreshToken: "refresh-secret", accessToken: "", accessExpiresAt: 0 });
    const calls: string[] = [];
    const mailer = gmailMailer({
      config: configForTests({ googleOauthClientId: "id", googleOauthClientSecret: "secret" }),
      repo,
      fetchImpl: async (url) => { calls.push(String(url)); return new Response("", { status: 200 }); },
      now: () => NOW,
    });
    const result = await actOnOutreach({ repo, mailer, userJid: USER, now: NOW, action: "disconnect" });
    expect(result.text).toMatch(/revoked/);
    expect(calls).toEqual(["https://oauth2.googleapis.com/revoke"]);
    expect(repo.getAccount(USER)).toBeNull();
  });
});

describe("admin outreach page", () => {
  it("needs the admin token and shows counts only", async () => {
    const repo = OutreachRepo.open(":memory:", KEY);
    repo.logEvent("sent", USER, DAY);
    const hosted = await startCvHost({
      host: "127.0.0.1", port: 0, resolve: () => null, adminToken: "admintok",
      outreach: (days) => ({ days, enabled: true, totals: repo.totals(0), daily: repo.dailyCounts(0) }),
    });
    const base = `http://127.0.0.1:${hosted.port}`;
    expect((await fetch(`${base}/admin/outreach`)).status).toBe(401);
    const page = await fetch(`${base}/admin/outreach.json`, { headers: { Authorization: "Bearer admintok" } });
    expect(page.status).toBe(200);
    const body = (await page.json()) as { totals: { sent: number } };
    expect(body.totals.sent).toBe(1);
    hosted.server.close();
  });
});
