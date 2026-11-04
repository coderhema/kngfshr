import { describe, expect, it } from "vitest";

import type { ExaResult, ExaSearchInput } from "../exa/client.js";
import { startCvHost } from "../cv/host.js";
import { parseCommand } from "../commands/parse.js";
import { PROFILE_FIELDS } from "../profile/fields.js";
import { Store } from "../store.js";
import { setup } from "../testing/bot-harness.js";
import { silentLogger, type Profile, type Reply } from "../types.js";
import {
  choosePicks,
  groupFor,
  groupQueries,
  ineligible,
  morningDue,
  MorningPicks,
  payLine,
  picksMessage,
  previewBody,
} from "./morning.js";

// 08:45 in Lagos on 5 Nov 2026.
const NOW = Date.UTC(2026, 10, 5, 7, 45);
const ADA = "2348011111111@s.whatsapp.net";
const BAYO = "2348022222222@s.whatsapp.net";
const CHI = "2348033333333@s.whatsapp.net";

function profile(userJid: string, extra: Partial<Profile> = {}): Profile {
  return {
    userJid,
    name: "Ada Obi",
    email: "",
    phone: "",
    cvUrl: "",
    skills: "Python, SQL",
    education: "bachelor",
    studyYear: null,
    field: "computer science",
    basedCountry: "NG",
    nationality: "",
    workAuth: "unknown",
    wantsRemote: true,
    experience: "",
    cvToken: "",
    cvFileName: "",
    cvMime: "",
    targetRoles: "data analyst",
    careerLevel: "intern",
    updatedAt: NOW,
    ...extra,
  } as Profile;
}

function result(url: string, title: string, text: string, daysAgo = 1): ExaResult {
  return {
    id: url,
    url,
    title,
    publishedDate: new Date(NOW - daysAgo * 86_400_000).toISOString(),
    author: "",
    text: "",
    highlights: [text],
    summary: "",
    links: [],
  };
}

class FakeExa {
  calls: ExaSearchInput[] = [];
  async search(input: ExaSearchInput): Promise<ExaResult[]> {
    this.calls.push(input);
    if (input.category === "news") {
      return [result("https://techcabal.com/2026/11/04/paystack-alum-raises", "Lagos fintech Kora raises $5M seed, hiring analysts", "Kora is hiring a data team in Lagos.")];
    }
    return [
      result("https://jobs.lever.co/moniepoint/123", "Data Analyst Intern", "Data analyst internship, Python and SQL, remote. ₦250,000 per month. Deadline: 20 November"),
      result("https://boards.greenhouse.io/flutterwave/jobs/9", "Junior Data Analyst", "Entry level analyst using SQL in Lagos."),
    ];
  }
}

function save(store: Store, p: Profile): void {
  store.saveProfile(p);
  const spec = (key: string) => PROFILE_FIELDS.find((f) => f.key === key)!;
  if (p.targetRoles) store.setProfileField(p.userJid, spec("roles"), p.targetRoles, "chat", NOW);
  if (p.careerLevel) store.setProfileField(p.userJid, spec("level"), p.careerLevel, "chat", NOW);
}

function seeded(store: Store): void {
  save(store, profile(ADA));
  save(store, profile(BAYO, { name: "Bayo" }));
  save(store, profile(CHI, { name: "Chi", targetRoles: "" }));
  store.touchChat(ADA, "dm", NOW - 60_000);
  store.touchChat(BAYO, "dm", NOW - 2 * 86_400_000);
  store.touchChat(CHI, "dm", NOW - 60_000);
}

function service(store: Store, exa: FakeExa | null, maxQueriesPerDay = 10): MorningPicks {
  return new MorningPicks({ store, exa, enabled: true, maxQueriesPerDay, zoneFor: () => "Africa/Lagos", log: silentLogger });
}

describe("Morning picks", () => {
  it("only picks students who messaged, were active this week, and saved roles", () => {
    const p = profile(ADA);
    expect(ineligible(p, undefined, null, NOW)).toBe("never messaged");
    expect(ineligible(p, { lastSeen: NOW - 8 * 86_400_000, updatesOff: false }, null, NOW)).toBe("inactive over 7 days");
    expect(ineligible(p, { lastSeen: NOW, updatesOff: false }, false, NOW)).toBe("turned off");
    expect(ineligible({ ...p, targetRoles: "" }, { lastSeen: NOW, updatesOff: false }, null, NOW)).toBe("no saved roles");
    expect(ineligible({ ...p, targetRoles: "" }, { lastSeen: NOW, updatesOff: false }, true, NOW)).toBe("");
    expect(ineligible(p, { lastSeen: NOW, updatesOff: false }, null, NOW)).toBe("");
  });

  it("is due from 8:30 to noon in the student's zone, Lagos by default", () => {
    expect(morningDue(Date.UTC(2026, 10, 5, 7, 29), "Africa/Lagos")).toBe(false);
    expect(morningDue(Date.UTC(2026, 10, 5, 7, 30), "Africa/Lagos")).toBe(true);
    expect(morningDue(Date.UTC(2026, 10, 5, 11, 0), "Africa/Lagos")).toBe(false);
    expect(morningDue(Date.UTC(2026, 10, 5, 8, 30), "Europe/London")).toBe(true);
  });

  it("builds Exa queries from the docs: news category, a 3-day publish window, careers hosts", () => {
    const queries = groupQueries(groupFor(profile(ADA)), NOW);
    expect(queries.news.category).toBe("news");
    expect(queries.news.startPublishedDate).toBe(new Date(NOW - 3 * 86_400_000).toISOString());
    expect(queries.roles.includeDomains).toContain("jobs.lever.co");
    expect(queries.roles.userLocation).toBe("NG");
    expect(queries.roles.query).toContain("internship data analyst");
  });

  it("shares one cached query group across similar students and respects the daily cap", async () => {
    const store = Store.open(":memory:");
    seeded(store);
    const exa = new FakeExa();
    const plan = await service(store, exa).plan(NOW, { dueOnly: true });
    expect(plan.planned.map((p) => p.userJid).sort()).toEqual([ADA, BAYO].sort());
    expect(exa.calls).toHaveLength(2);
    expect(plan.skipped).toEqual(expect.arrayContaining([{ userJid: CHI, reason: "no saved roles" }]));
    // A second run the same day reuses the cache.
    await service(store, exa).plan(NOW + 60_000, { dueOnly: false });
    expect(exa.calls).toHaveLength(2);

    const capped = Store.open(":memory:");
    seeded(capped);
    const none = new FakeExa();
    const blocked = await service(capped, none, 1).plan(NOW, { dueOnly: true });
    expect(none.calls).toHaveLength(0);
    expect(blocked.planned).toHaveLength(0);
    expect(blocked.skipped.filter((s) => s.reason === "query cap reached")).toHaveLength(2);
  });

  it("writes timing first, pay when listed, a why-you-fit line, and offers off on the first message", async () => {
    const store = Store.open(":memory:");
    seeded(store);
    const plan = await service(store, new FakeExa()).plan(NOW, { dueOnly: true });
    const ada = plan.planned.find((p) => p.userJid === ADA)!;
    expect(ada.first).toBe(true);
    expect(ada.picks.length).toBeLessThanOrEqual(5);
    const top = ada.picks[0]!;
    expect(top.title).toBe("Data Analyst Intern");
    expect(top.timing).toMatch(/^Posted yesterday, closes 20 November/);
    expect(top.pay).toBe("₦250,000 per month");
    expect(top.why).toMatch(/data analyst goal/);
    expect(top.why).toMatch(/Python and SQL/);
    expect(ada.text).toContain("Good morning Ada!");
    expect(ada.text).toContain("https://jobs.lever.co/moniepoint/123");
    expect(ada.text).toContain("Reply *morning picks off* to stop them.");
    const startup = ada.picks.find((p) => p.kind === "startup")!;
    expect(startup.pay).toBe("");
    expect(startup.timing).toBe("News yesterday");
    expect(picksMessage("", ada.picks, false)).toContain("Reply *morning picks off* to stop these.");
  });

  it("skips picks the student has already seen", () => {
    const p = profile(ADA);
    const candidates = [
      { kind: "role" as const, title: "A", url: "https://jobs.lever.co/a/1", publishedDate: "", text: "" },
      { kind: "role" as const, title: "B", url: "https://jobs.lever.co/b/2/", publishedDate: "", text: "" },
    ];
    const picks = choosePicks(candidates, p, new Set(["jobs.lever.co/a/1"]), NOW);
    expect(picks.map((x) => x.title)).toEqual(["B"]);
    expect(payLine("Salary $40k - $50k a year")).toBe("$40k - $50k a year");
  });

  it("parses morning picks on and off", () => {
    expect(parseCommand("morning picks off")).toEqual({ type: "morning_picks", enabled: false });
    expect(parseCommand("Morning picks on!")).toEqual({ type: "morning_picks", enabled: true });
    expect(parseCommand("!picks off")).toEqual({ type: "morning_picks", enabled: false });
    expect(parseCommand("morning")).toEqual(expect.objectContaining({ type: "unknown" }));
  });

  it("sends once per morning through a stubbed delivery, staggered, and remembers what was sent", async () => {
    const sent: Reply[] = [];
    const pauses: number[] = [];
    const { bot, store } = setup({}, {
      deliverNow: (replies) => {
        sent.push(...replies);
      },
      sleep: async (ms) => {
        pauses.push(ms);
      },
      now: () => NOW,
      random: () => 0,
    });
    seeded(store);
    const morning = service(store, new FakeExa());
    expect(await bot.sendMorningPicks(morning, NOW)).toBe(2);
    expect(sent).toHaveLength(2);
    expect(pauses).toEqual([3_000]);
    expect(await bot.sendMorningPicks(morning, NOW + 60_000)).toBe(0);
    expect(store.morningState(ADA).lastSentDay).toBe("2026-11-05");
    expect(store.morningSeenKeys(ADA, 0).has("jobs.lever.co/moniepoint/123")).toBe(true);
  });

  it("turns off by chat and stays off", async () => {
    const { bot, store } = setup({}, { now: () => NOW });
    const replies = await bot.handle(
      { id: "mp-off", chatJid: ADA, senderJid: ADA, text: "morning picks off", isGroup: false, fromMe: false, timestamp: NOW, mentionedJids: [] } as never,
      ["15550001111:1@s.whatsapp.net"],
    );
    expect(replies[0]?.text).toMatch(/Morning picks are off/);
    expect(store.morningState(ADA).enabled).toBe(false);
  });

  it("serves a dry-run admin preview behind the admin token and never sends", async () => {
    const store = Store.open(":memory:");
    seeded(store);
    const morning = service(store, new FakeExa());
    const hosted = await startCvHost({
      host: "127.0.0.1",
      port: 0,
      resolve: () => null,
      adminToken: "secret-admin",
      morningPreview: async () => previewBody(await morning.plan(NOW, { dueOnly: false }), NOW, (jid) => jid.slice(0, 4), { enabled: true, hasExa: true }),
    });
    try {
      const base = `http://127.0.0.1:${hosted.port}/admin/morning-picks`;
      expect((await fetch(`${base}?dry=1`)).status).toBe(401);
      const auth = { headers: { Authorization: "Bearer secret-admin" } };
      expect((await fetch(base, auth)).status).toBe(400);
      const ok = await fetch(`${base}?dry=1`, auth);
      expect(ok.status).toBe(200);
      const body = (await ok.json()) as { dryRun: boolean; sent: number; wouldSend: number; messages: Array<{ text: string }> };
      expect(body.dryRun).toBe(true);
      expect(body.sent).toBe(0);
      expect(body.wouldSend).toBe(2);
      expect(body.messages[0]?.text).toContain("morning picks");
      expect(store.morningState(ADA).lastSentDay).toBe("");
    } finally {
      await new Promise<void>((resolve) => hosted.server.close(() => resolve()));
    }
  });
});
