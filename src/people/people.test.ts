import { describe, expect, it } from "vitest";
import { parseCommand } from "../commands/parse.js";
import { Store } from "../store.js";
import { BOT, NOW, USER, message, saveRichProfile, setup } from "../testing/bot-harness.js";
import { CONTEXT_DEV_PEOPLE_URL, cleanApiKey, diagnosePeopleSearch, keyHint, publicProfiles, searchPeople } from "./context-dev.js";
import { peopleErrorText } from "./lookup.js";
import { startCvHost } from "../cv/host.js";
import { PEOPLE_DAILY_LIMIT, PEOPLE_UNAVAILABLE, draftLinkedInNote, lookupPeople, peopleQuery } from "./lookup.js";
import { parsePeopleAsk } from "./intent.js";
import type { Logger } from "../types.js";

const DAY = 24 * 60 * 60 * 1000;

function apiPerson(overrides: Record<string, unknown> = {}) {
  return {
    name: "Ada Obi",
    description: "Talent partner. Email ada@paystack.com or call +234 801 234 5678",
    profiles: ["https://www.linkedin.com/in/ada-obi", "mailto:ada@paystack.com", "https://ada.example/me"],
    location: { country_code: "NG", region: "Lagos", city: "Lagos" },
    role: { title: "Senior Talent Acquisition Partner", seniority: "senior", functions: ["hr"], company: { name: "Paystack", domain: "paystack.com" } },
    years_of_experience: 6,
    is_founder: false,
    email: "ada@paystack.com",
    phone: "+2348012345678",
    ...overrides,
  };
}

function mockApi(pages: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url !== CONTEXT_DEV_PEOPLE_URL) return new Response("", { status: 200, headers: { "content-type": "text/html" } });
    calls.push({ url, init: init ?? {} });
    const page = pages[Math.min(calls.length - 1, pages.length - 1)] ?? { body: { results: [] } };
    return new Response(JSON.stringify(page.body), { status: page.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const OK = { body: { results: [apiPerson(), apiPerson({ name: "Tunde Bello", role: { title: "Recruiter", company: { name: "Acme Corp", domain: "acme.com" } } })], key_metadata: { credits_consumed: 10, credits_remaining: 990 } } };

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

describe("Context.dev client", () => {
  it("sends a Bearer key and country filter, and keeps only work info and public profile links", async () => {
    const { fetchImpl, calls } = mockApi([OK]);
    const result = await searchPeople({ apiKey: "ctx-test", query: "recruiters at Paystack", countries: ["ng"], fetchImpl });
    const init = calls[0]?.init;
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer ctx-test");
    expect(JSON.parse(String(init?.body))).toEqual({ query: "recruiters at Paystack", filters: { countries: ["NG"] } });
    const ada = result.people[0];
    expect(ada).toEqual({
      name: "Ada Obi",
      title: "Senior Talent Acquisition Partner",
      company: "Paystack",
      companyDomain: "paystack.com",
      city: "Lagos",
      countryCode: "NG",
      profiles: ["https://www.linkedin.com/in/ada-obi"],
      isFounder: false,
    });
    expect(JSON.stringify(result)).not.toMatch(/ada@paystack|801|2348012345678/);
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

  it("caches per company for 7 days and never shows people from other companies", async () => {
    const store = Store.open(":memory:");
    const { fetchImpl, calls } = mockApi([OK]);
    const first = await lookupPeople({ store, apiKey: "k", userJid: USER, target, now: NOW, fetchImpl });
    expect(first.kind === "ok" && first.people.map((p) => p.name)).toEqual(["Ada Obi"]);
    const again = await lookupPeople({ store, apiKey: "k", userJid: "other@s.whatsapp.net", target, now: NOW + 6 * DAY, fetchImpl });
    expect(again).toMatchObject({ kind: "ok", cached: true });
    expect(calls).toHaveLength(1);
    await lookupPeople({ store, apiKey: "k", userJid: USER, target, now: NOW + 8 * DAY, fetchImpl });
    expect(calls).toHaveLength(2);
  });

  it("caps each student at the daily limit of paid lookups", async () => {
    const store = Store.open(":memory:");
    const { fetchImpl, calls } = mockApi([OK]);
    for (let i = 0; i < PEOPLE_DAILY_LIMIT; i += 1) {
      const out = await lookupPeople({ store, apiKey: "k", userJid: USER, target: { ...target, company: `Paystack ${i}` }, now: NOW + i, fetchImpl });
      expect(out.kind).not.toBe("limit");
    }
    const blocked = await lookupPeople({ store, apiKey: "k", userJid: USER, target: { ...target, company: "Kuda" }, now: NOW + 10, fetchImpl });
    expect(blocked).toEqual({ kind: "limit" });
    expect(calls.length).toBeLessThanOrEqual(PEOPLE_DAILY_LIMIT * 2);
    const tomorrow = await lookupPeople({ store, apiKey: "k", userJid: USER, target: { ...target, company: "Kuda" }, now: NOW + 2 * DAY, fetchImpl });
    expect(tomorrow.kind).not.toBe("limit");
  });

  it("returns none instead of inventing people, retrying worldwide once when the country filter is empty", async () => {
    const store = Store.open(":memory:");
    const { fetchImpl, calls } = mockApi([{ body: { results: [] } }]);
    const out = await lookupPeople({ store, apiKey: "k", userJid: USER, target, now: NOW, fetchImpl });
    expect(out).toEqual({ kind: "none", cached: false, source: "context.dev" });
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ query: expect.any(String) });
  });

  it("maps out-of-credits and rate limits to errors", async () => {
    const store = Store.open(":memory:");
    const { fetchImpl } = mockApi([{ status: 401, body: { error_code: "USAGE_EXCEEDED", request_id: "r" } }]);
    expect(await lookupPeople({ store, apiKey: "k", userJid: USER, target, now: NOW, fetchImpl })).toMatchObject({ kind: "error", code: "out_of_credits" });
    const limited = mockApi([{ status: 429, body: { error_code: "RATE_LIMITED", request_id: "r" } }]);
    expect(await lookupPeople({ store, apiKey: "k", userJid: "b@s.whatsapp.net", target, now: NOW, fetchImpl: limited.fetchImpl })).toMatchObject({
      kind: "error",
      code: "rate_limited",
    });
  });
});

describe("people lookups on WhatsApp", () => {
  it("says it isn't available and warns once when the key is missing, without calling the API", async () => {
    const warnings: string[] = [];
    const log: Logger = { info: () => {}, warn: (m) => warnings.push(m), error: () => {} };
    const { fetchImpl, calls } = mockApi([OK]);
    const { bot } = setup({ contextDevApiKey: "" }, { fetchImpl, log });
    const first = await bot.handle(message({ id: "p1", text: "who's hiring at Paystack?" }), BOT);
    await bot.handle(message({ id: "p2", text: "who's hiring at Kuda?" }), BOT);
    expect(first[0]?.text).toBe(PEOPLE_UNAVAILABLE);
    expect(warnings.filter((w) => /CONTEXT_DEV_API_KEY/.test(w))).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });

  it("resolves #2 from the latest results and shows names, titles, and profile links only", async () => {
    const { fetchImpl, calls } = mockApi([OK]);
    const { bot, store } = setup({ contextDevApiKey: "ctx-test" }, { fetchImpl });
    seedSearch(store);
    const replies = await bot.handle(message({ id: "p3", text: "find the recruiter for #2" }), BOT);
    const text = replies.map((r) => r.text).join("\n");
    expect(JSON.parse(String(calls[0]?.init.body)).query).toMatch(/at Paystack$/);
    expect(text).toMatch(/People at \*Paystack\*/);
    expect(text).toMatch(/Ada Obi\* — Senior Talent Acquisition Partner, Paystack \(Lagos, NG\)/);
    expect(text).toMatch(/https:\/\/www\.linkedin\.com\/in\/ada-obi/);
    expect(text).not.toMatch(/Tunde/);
    expect(text).not.toMatch(/@paystack|801 234|mailto/);
    expect(text).toMatch(/Tip: keep it short and polite/);
    expect(text).toMatch(/note 1/);
  });

  it("drafts a LinkedIn note from the student's profile and sends nothing", async () => {
    const { fetchImpl } = mockApi([OK]);
    const { bot, store } = setup({ contextDevApiKey: "ctx-test" }, { fetchImpl });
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

  it("hints at the lookup in results only when the key is set", async () => {
    const withKey = setup({ contextDevApiKey: "ctx-test" });
    seedSearch(withKey.store);
    const shown = await withKey.bot.handle(message({ id: "r1", text: "results" }), BOT);
    expect(shown.map((r) => r.text).join("\n")).toMatch(/Reply "who's hiring 1" to find the recruiter\.\n\nReply with a number to apply/);
    const without = setup({ contextDevApiKey: "" });
    seedSearch(without.store);
    const plain = await without.bot.handle(message({ id: "r2", text: "results" }), BOT);
    expect(plain.map((r) => r.text).join("\n")).not.toMatch(/who's hiring/);
  });
});

describe("Context.dev failures", () => {
  const target = { company: "Paystack", country: "NG", startup: false, engineering: false, listing: null };

  it("maps the real error shapes to specific codes and keeps the API message", async () => {
    const cases: Array<[number, Record<string, unknown>, string]> = [
      [401, { message: "API key not found, are you sure you have the correct API key?", error_code: "NOT_FOUND", request_id: "r" }, "invalid_key"],
      [402, { message: "Insufficient credits", error_code: "USAGE_EXCEEDED", request_id: "r" }, "out_of_credits"],
      [403, { message: "Paid plan required", error_code: "PAID_PLAN_REQUIRED", request_id: "r" }, "plan_required"],
      [403, { error_code: "INSUFFICIENT_PERMISSIONS", request_id: "r" }, "key_permissions"],
      [404, { message: "The API endpoint you have tried to access does not exist.", error_code: "ENDPOINT_NOT_FOUND" }, "endpoint_not_found"],
      [400, { message: "query: Required", error_code: "INPUT_VALIDATION_ERROR", request_id: "r" }, "bad_request"],
      [408, { error_code: "REQUEST_TIMEOUT", request_id: "r" }, "timeout"],
      [500, { error_code: "INTERNAL_ERROR", request_id: "r" }, "unavailable"],
    ];
    for (const [status, body, code] of cases) {
      const store = Store.open(":memory:");
      const { fetchImpl } = mockApi([{ status, body }]);
      const outcome = await lookupPeople({ store, apiKey: "ctxt_secret_abc", userJid: USER, target, now: NOW, fetchImpl });
      expect(outcome).toMatchObject({ kind: "error", code });
      if (outcome.kind === "error") {
        expect(outcome.detail).toContain(`status=${status}`);
        expect(outcome.detail).not.toContain("ctxt_secret_abc");
      }
      // A failed lookup doesn't use up the student's daily lookups.
      expect(store.peopleLookupsSince(USER, 0)).toBe(0);
    }
    expect(peopleErrorText("invalid_key")).toMatch(/isn't set up correctly/);
    expect(peopleErrorText("out_of_credits")).toMatch(/out of lookups for now/);
    expect(peopleErrorText("timeout")).toMatch(/took too long/);
  });

  it("treats a non-JSON 200 or a missing list as a bad response, and a network error as unavailable", async () => {
    const html = (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    await expect(searchPeople({ apiKey: "k", query: "x", fetchImpl: html })).rejects.toMatchObject({ code: "bad_response" });
    const empty = (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch;
    await expect(searchPeople({ apiKey: "k", query: "x", fetchImpl: empty })).rejects.toMatchObject({ code: "bad_response" });
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(searchPeople({ apiKey: "k", query: "x", fetchImpl: down })).rejects.toMatchObject({ code: "unavailable" });
    const slow = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as unknown as typeof fetch;
    await expect(searchPeople({ apiKey: "k", query: "x", fetchImpl: slow, timeoutMs: 20 })).rejects.toMatchObject({ code: "timeout" });
  });

  it("reads nested or renamed result lists and person fields", async () => {
    const body = {
      data: {
        people: [
          { full_name: "Ngozi Eze", title: "Recruiter", company: "Paystack", city: "Lagos", country_code: "ng", linkedin_url: "https://linkedin.com/in/ngozi" },
        ],
      },
    };
    const fetchImpl = (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    const result = await searchPeople({ apiKey: "k", query: "x", fetchImpl });
    expect(result.people).toEqual([
      expect.objectContaining({ name: "Ngozi Eze", title: "Recruiter", company: "Paystack", city: "Lagos", countryCode: "NG", profiles: ["https://linkedin.com/in/ngozi"] }),
    ]);
  });

  it("cleans pasted keys and reports only shape checks", async () => {
    expect(cleanApiKey(' "Bearer ctxt_secret_abc" ')).toBe("ctxt_secret_abc");
    const hint = keyHint('"ctxt_secret_abc"');
    expect(hint).toEqual({ keyPresent: true, hasDocumentedPrefix: true, hadQuotes: true, hadBearerPrefix: false, hadInnerWhitespace: false });
    let sent = "";
    const fetchImpl = (async (_: unknown, init?: RequestInit) => {
      sent = String((init?.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    await searchPeople({ apiKey: "Bearer ctxt_secret_abc\n", query: "x", fetchImpl });
    expect(sent).toBe("Bearer ctxt_secret_abc");
  });

  it("serves the diagnostic only with the admin token and never echoes the key", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ message: "API key not found", error_code: "NOT_FOUND", request_id: "r" }), { status: 401 })) as unknown as typeof fetch;
    const diag = () => diagnosePeopleSearch({ apiKey: "ctxt_secret_zzz", fetchImpl });
    const hosted = await startCvHost({ host: "127.0.0.1", port: 0, resolve: () => null, adminToken: "adm", contextDevDiag: diag });
    try {
      const base = `http://127.0.0.1:${hosted.port}/admin/diag/context-dev`;
      expect((await fetch(base)).status).toBe(401);
      const ok = await fetch(`${base}?token=adm`);
      expect(ok.status).toBe(200);
      const body = await ok.text();
      expect(body).not.toContain("zzz");
      expect(JSON.parse(body)).toMatchObject({ keyPresent: true, ok: false, httpStatus: 401, errorCode: "invalid_key", apiMessage: "API key not found", people: 0 });
    } finally {
      await new Promise<void>((resolve) => hosted.server.close(() => resolve()));
    }
    const hidden = await startCvHost({ host: "127.0.0.1", port: 0, resolve: () => null, adminToken: "", contextDevDiag: diag });
    try {
      expect((await fetch(`http://127.0.0.1:${hidden.port}/admin/diag/context-dev?token=x`)).status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => hidden.server.close(() => resolve()));
    }
  });
});
