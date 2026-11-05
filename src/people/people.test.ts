import { describe, expect, it } from "vitest";
import { parseCommand } from "../commands/parse.js";
import { Store } from "../store.js";
import { BOT, NOW, USER, message, saveRichProfile, setup } from "../testing/bot-harness.js";
import { ExaClient, EXA_ORIGIN } from "../exa/client.js";
import { diagnosePeopleSearch, findPeople, publicProfiles } from "./exa-people.js";
import { peopleErrorText } from "./lookup.js";
import { startCvHost } from "../cv/host.js";
import { PEOPLE_DAILY_LIMIT, PEOPLE_UNAVAILABLE, draftLinkedInNote, lookupPeople, peopleQuery } from "./lookup.js";
import { parsePeopleAsk } from "./intent.js";
import type { Logger } from "../types.js";

const DAY = 24 * 60 * 60 * 1000;

function exaPerson(overrides: { name?: string; title?: string; company?: string; to?: string | null; url?: string; location?: string } = {}) {
  const name = overrides.name ?? "Ada Obi";
  const title = overrides.title ?? "Senior Talent Acquisition Partner";
  const company = overrides.company ?? "Paystack";
  return {
    id: overrides.url ?? `https://www.linkedin.com/in/${name.toLowerCase().replace(/\s+/g, "-")}`,
    url: overrides.url ?? `https://www.linkedin.com/in/${name.toLowerCase().replace(/\s+/g, "-")}`,
    title: `${name} - ${title} - ${company} | LinkedIn`,
    highlights: ["Talent partner hiring engineers. Email ada@paystack.com or call +234 801 234 5678"],
    entities: [
      {
        id: "p1",
        type: "person",
        version: 1,
        properties: {
          name,
          firstName: name.split(" ")[0],
          lastName: name.split(" ")[1] ?? null,
          location: overrides.location ?? "Lagos, Lagos State, Nigeria",
          workHistory: [
            { title, location: null, dates: { from: "2022-01", to: overrides.to ?? null }, company: { id: "c1", name: company } },
            { title: "Recruiter", location: null, dates: { from: "2019-01", to: "2021-12" }, company: { id: "c2", name: "Old Co" } },
          ],
          educationHistory: [],
          research: null,
        },
      },
    ],
  };
}

function mockApi(pages: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url !== EXA_SEARCH_URL) return new Response("", { status: 200, headers: { "content-type": "text/html" } });
    calls.push({ url, init: init ?? {} });
    const page = pages[Math.min(calls.length - 1, pages.length - 1)] ?? { body: { results: [] } };
    return new Response(JSON.stringify(page.body), { status: page.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const exa = new ExaClient({ apiKey: "exa-test", fetchImpl, sleep: async () => {} });
  return { fetchImpl, calls, exa };
}

const EXA_SEARCH_URL = `${EXA_ORIGIN}/search`;
const OK = { body: { requestId: "r", results: [exaPerson(), exaPerson({ name: "Tunde Bello", title: "Recruiter", company: "Acme Corp" })] } };

function seedSearch(store: Store): void {
  store.saveSearch({
    userJid: USER,
    role: "Software Engineer",
    location: "Lagos",
    query: "software engineer lagos",
    createdAt: NOW,
    listings: [
      { title: "Product Designer", siteName: "Flutterwave", url: "https://jobs.example/fw", snippet: "Lagos" },
      { title: "Backend Engineer Intern", siteName: "Paystack", url: "https://jobs.example/ps", snippet: "Lagos, Nigeria" },
    ],
  });
}

describe("people intent", () => {
  it("reads the asks students use and leaves job searches alone", () => {
    expect(parsePeopleAsk("who's hiring at Paystack?")).toEqual({ rank: null, company: "Paystack", place: "" });
    expect(parsePeopleAsk("Who’s hiring 2")).toEqual({ rank: 2, company: "", place: "" });
    expect(parsePeopleAsk("find the recruiter for #2")).toEqual({ rank: 2, company: "", place: "" });
    expect(parsePeopleAsk("who can I reach out to at Flutterwave")).toEqual({ rank: null, company: "Flutterwave", place: "" });
    expect(parsePeopleAsk("who's hiring at Paystack in Lagos")).toEqual({ rank: null, company: "Paystack", place: "Lagos" });
    expect(parsePeopleAsk("who's hiring in Lagos")).toBeNull();
    expect(parsePeopleAsk("who's hiring for designers")).toBeNull();
    expect(parsePeopleAsk("jobs in Lagos")).toBeNull();
    expect(parseCommand("who's hiring 2")).toEqual({ type: "people", rank: 2, company: "", place: "" });
    expect(parseCommand("note 1")).toEqual({ type: "people_note", index: 1 });
  });

  it("asks for recruiters, adding engineering managers and founders only when they fit", () => {
    const base = { company: "Paystack", country: "NG", listing: null };
    expect(peopleQuery({ ...base, startup: false, engineering: false })).toBe("recruiters, talent acquisition or hiring managers at Paystack");
    expect(peopleQuery({ ...base, startup: true, engineering: true })).toMatch(/engineering managers or founders at Paystack$/);
  });
});

describe("Exa people client", () => {
  it("sends one people-category search without date or exclude filters, and keeps only work info and profile links", async () => {
    const { calls, exa } = mockApi([OK]);
    const people = await findPeople({ exa, company: "Paystack", roles: ["recruiters", "founders"], country: "ng" });
    const init = calls[0]?.init;
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("exa-test");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ query: "recruiters or founders at Paystack", type: "auto", category: "people", numResults: 10, userLocation: "NG" });
    expect(body).not.toHaveProperty("startPublishedDate");
    expect(body).not.toHaveProperty("excludeDomains");
    expect(people[0]).toEqual({
      name: "Ada Obi",
      title: "Senior Talent Acquisition Partner",
      company: "Paystack",
      companyDomain: "",
      city: "Lagos",
      countryCode: "NG",
      profiles: ["https://www.linkedin.com/in/ada-obi"],
      isFounder: false,
      summary: "Talent partner hiring engineers. Email or call",
    });
    expect(JSON.stringify(people)).not.toMatch(/ada@paystack|801|2348012345678/);
  });

  it("falls back to the page title when there is no entity, and flags founders", async () => {
    const { exa } = mockApi([{ body: { results: [{ url: "https://linkedin.com/in/tola", title: "Tola Ade - Co-founder & CEO at Acme | LinkedIn" }] } }]);
    expect(await findPeople({ exa, company: "Acme" })).toEqual([
      expect.objectContaining({ name: "Tola Ade", title: "Co-founder & CEO", company: "Acme", isFounder: true, profiles: ["https://linkedin.com/in/tola"] }),
    ]);
  });

  it("uses the current role, not a past one", async () => {
    const { exa } = mockApi([{ body: { results: [exaPerson({ name: "Old Hand", company: "Paystack", to: "2020-01" })] } }]);
    const [person] = await findPeople({ exa, company: "Paystack" });
    expect(person?.company).toBe("");
  });

  it("drops mailto, tel, and non-profile links", () => {
    expect(publicProfiles(["tel:+2348012345678", "mailto:a@b.co", "https://x.com/adaobi", "https://evil.example/in/x", "https://linkedin.com/in/a"])).toEqual([
      "https://linkedin.com/in/a",
      "https://x.com/adaobi",
    ]);
  });
});

describe("lookupPeople", () => {
  const target = { company: "Paystack", country: "NG", startup: false, engineering: true, listing: null };

  it("caches per company for a day and never shows people from other companies", async () => {
    const store = Store.open(":memory:");
    const { calls, exa } = mockApi([OK]);
    const first = await lookupPeople({ store, exa, userJid: USER, target, now: NOW });
    expect(first.kind === "ok" && first.people.map((p) => p.name)).toEqual(["Ada Obi"]);
    const again = await lookupPeople({ store, exa, userJid: "other@s.whatsapp.net", target, now: NOW + DAY / 2 });
    expect(again).toMatchObject({ kind: "ok", cached: true });
    expect(calls).toHaveLength(1);
    await lookupPeople({ store, exa, userJid: USER, target, now: NOW + 2 * DAY });
    expect(calls).toHaveLength(2);
  });

  it("caps each student at the daily limit of paid lookups", async () => {
    const store = Store.open(":memory:");
    const { calls, exa } = mockApi([OK]);
    for (let i = 0; i < PEOPLE_DAILY_LIMIT; i += 1) {
      const out = await lookupPeople({ store, exa, userJid: USER, target: { ...target, company: `Paystack ${i}` }, now: NOW + i });
      expect(out.kind).not.toBe("limit");
    }
    const blocked = await lookupPeople({ store, exa, userJid: USER, target: { ...target, company: "Kuda" }, now: NOW + 10 });
    expect(blocked).toEqual({ kind: "limit" });
    expect(calls.length).toBeLessThanOrEqual(PEOPLE_DAILY_LIMIT * 2);
    const tomorrow = await lookupPeople({ store, exa, userJid: USER, target: { ...target, company: "Kuda" }, now: NOW + 2 * DAY });
    expect(tomorrow.kind).not.toBe("limit");
  });

  it("returns none instead of inventing people, retrying worldwide once when the country filter is empty", async () => {
    const store = Store.open(":memory:");
    const { calls, exa } = mockApi([{ body: { results: [] } }]);
    const out = await lookupPeople({ store, exa, userJid: USER, target, now: NOW });
    expect(out).toEqual({ kind: "none", cached: false });
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[0]?.init.body)).userLocation).toBe("NG");
    expect(JSON.parse(String(calls[1]?.init.body))).not.toHaveProperty("userLocation");
  });

  it("maps out-of-credits and rate limits to errors", async () => {
    const store = Store.open(":memory:");
    const { exa } = mockApi([{ status: 402, body: { requestId: "r", error: "Out of credits", tag: "NO_MORE_CREDITS" } }]);
    expect(await lookupPeople({ store, exa, userJid: USER, target, now: NOW })).toMatchObject({ kind: "error", code: "out_of_credits" });
    const limited = mockApi([{ status: 429, body: { requestId: "r", error: "Slow down", tag: "RATE_LIMIT_EXCEEDED" } }]);
    expect(await lookupPeople({ store, exa: limited.exa, userJid: "b@s.whatsapp.net", target, now: NOW })).toMatchObject({
      kind: "error",
      code: "rate_limited",
    });
  });
});

describe("people lookups on WhatsApp", () => {
  it("says it isn't available and warns once when Exa is missing, without calling any API", async () => {
    const warnings: string[] = [];
    const log: Logger = { info: () => {}, warn: (m) => warnings.push(m), error: () => {} };
    const { fetchImpl, calls } = mockApi([OK]);
    const { bot } = setup({}, { fetchImpl, log, exa: null });
    const first = await bot.handle(message({ id: "p1", text: "who's hiring at Paystack?" }), BOT);
    await bot.handle(message({ id: "p2", text: "who's hiring at Kuda?" }), BOT);
    expect(first[0]?.text).toBe(PEOPLE_UNAVAILABLE);
    expect(warnings.filter((w) => /EXA_API_KEY/.test(w))).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });

  it("resolves #2 from the latest results and shows names, titles, and profile links only", async () => {
    const { calls, exa } = mockApi([OK]);
    const { bot, store } = setup({}, { exa });
    seedSearch(store);
    const replies = await bot.handle(message({ id: "p3", text: "find the recruiter for #2" }), BOT);
    const text = replies.map((r) => r.text).join("\n");
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ category: "people", query: expect.stringMatching(/at Paystack$/) });
    expect(text).toMatch(/People at \*Paystack\*/);
    expect(text).toMatch(/Ada Obi\* — Senior Talent Acquisition Partner, Paystack \(Lagos, NG\)/);
    expect(text).toMatch(/https:\/\/www\.linkedin\.com\/in\/ada-obi/);
    expect(text).not.toMatch(/Tunde/);
    expect(text).not.toMatch(/@paystack|801 234|mailto/);
    expect(text).toMatch(/Tip: keep it short and polite/);
    expect(text).toMatch(/note 1/);
  });

  it("drafts a LinkedIn note from the student's profile and sends nothing", async () => {
    const { exa } = mockApi([OK]);
    const { bot, store } = setup({}, { exa });
    await saveRichProfile(bot);
    seedSearch(store);
    await bot.handle(message({ id: "p4", text: "who's hiring 2" }), BOT);
    const replies = await bot.handle(message({ id: "p5", text: "note 1" }), BOT);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.jid).toBe(USER);
    expect(replies[0]?.text).toMatch(/Hi Ada,/);
    expect(replies[0]?.text).toMatch(/Backend Engineer Intern role at Paystack/);
    expect(replies[0]?.text).toMatch(/won't send it/);
  });

  it("keeps the note within LinkedIn's 300 characters", () => {
    const note = draftLinkedInNote({
      person: { name: "Ada Obi", title: "", company: "Paystack", companyDomain: "", city: "", countryCode: "", profiles: [], isFounder: false },
      company: "Paystack",
      jobTitle: "Backend Engineer Intern ".repeat(10),
      profile: null,
    });
    expect(note.length).toBeLessThanOrEqual(300);
  });

  it("hints at the lookup in results only when Exa is set up", async () => {
    const withKey = setup({}, { exa: mockApi([OK]).exa });
    seedSearch(withKey.store);
    const shown = await withKey.bot.handle(message({ id: "r1", text: "results" }), BOT);
    expect(shown.map((r) => r.text).join("\n")).toMatch(/Reply "who's hiring 1" to find the recruiter\.\n\nReply with a number to apply/);
    const without = setup({}, { exa: null });
    seedSearch(without.store);
    const plain = await without.bot.handle(message({ id: "r2", text: "results" }), BOT);
    expect(plain.map((r) => r.text).join("\n")).not.toMatch(/who's hiring/);
  });
});

describe("Exa people failures", () => {
  const target = { company: "Paystack", country: "NG", startup: false, engineering: false, listing: null };

  it("maps Exa's error shapes to specific codes without leaking the key or using up a lookup", async () => {
    const cases: Array<[number, Record<string, unknown>, string]> = [
      [401, { requestId: "r", error: "Invalid API key exa_secret_abc", tag: "INVALID_API_KEY" }, "invalid_key"],
      [402, { requestId: "r", error: "Out of credits", tag: "NO_MORE_CREDITS" }, "out_of_credits"],
      [429, { requestId: "r", error: "Too many requests", tag: "RATE_LIMIT_EXCEEDED" }, "rate_limited"],
      [400, { requestId: "r", error: "excludeDomains is not supported", tag: "INVALID_REQUEST_BODY" }, "bad_request"],
      [500, { requestId: "r", error: "boom", tag: "INTERNAL_ERROR" }, "unavailable"],
    ];
    for (const [status, body, code] of cases) {
      const store = Store.open(":memory:");
      const fetchImpl = (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
      const exa = new ExaClient({ apiKey: "exa_secret_abc", fetchImpl, sleep: async () => {} });
      const outcome = await lookupPeople({ store, exa, userJid: USER, target, now: NOW });
      expect(outcome).toMatchObject({ kind: "error", code });
      if (outcome.kind === "error") {
        expect(outcome.detail).toContain(`status=${status}`);
        expect(outcome.detail).not.toContain("exa_secret_abc");
      }
      expect(store.peopleLookupsSince(USER, 0)).toBe(0);
    }
    expect(peopleErrorText("invalid_key")).toMatch(/isn't set up correctly/);
    expect(peopleErrorText("out_of_credits")).toMatch(/out of lookups for now/);
    expect(peopleErrorText("timeout")).toMatch(/took too long/);
  });

  it("treats a network error as unavailable and a missing client as a setup error", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const exa = new ExaClient({ apiKey: "k", fetchImpl: down, sleep: async () => {} });
    await expect(findPeople({ exa, company: "Paystack" })).rejects.toMatchObject({ code: "unavailable" });
    await expect(findPeople({ exa: null, company: "Paystack" })).rejects.toMatchObject({ code: "invalid_key" });
  });

  it("serves the diagnostic only with the admin token, with names and titles only", async () => {
    const { exa } = mockApi([OK]);
    const diag = () => diagnosePeopleSearch({ exa });
    const hosted = await startCvHost({ host: "127.0.0.1", port: 0, resolve: () => null, adminToken: "adm", peopleDiag: diag });
    try {
      const base = `http://127.0.0.1:${hosted.port}/admin/diag/people`;
      expect((await fetch(base)).status).toBe(401);
      const ok = await fetch(base, { headers: { authorization: "Bearer adm" } });
      expect(ok.status).toBe(200);
      const body = await ok.text();
      expect(body).not.toContain("exa-test");
      expect(body).not.toMatch(/linkedin|@/);
      expect(JSON.parse(body)).toMatchObject({ ok: true, category: "people", people: [{ name: "Ada Obi", title: "Senior Talent Acquisition Partner", company: "Paystack" }, expect.anything()] });
    } finally {
      await new Promise<void>((resolve) => hosted.server.close(() => resolve()));
    }
    const hidden = await startCvHost({ host: "127.0.0.1", port: 0, resolve: () => null, adminToken: "", peopleDiag: diag });
    try {
      expect((await fetch(`http://127.0.0.1:${hidden.port}/admin/diag/people?token=x`)).status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => hidden.server.close(() => resolve()));
    }
  });
});
