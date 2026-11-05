import { describe, expect, it } from "vitest";
import { startCvHost } from "../cv/host.js";
import { ExaClient, EXA_ORIGIN } from "../exa/client.js";
import { Store } from "../store.js";
import { BOT, NOW, USER, message, setup } from "../testing/bot-harness.js";
import { CONTEXT_DEV_PEOPLE_URL } from "./context-dev.js";
import { diagnoseExaPeopleSearch, findPeople } from "./exa-people.js";
import { lookupPeople, peopleErrorText } from "./lookup.js";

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
});

describe("Context.dev first, Exa as fallback", () => {
  const target = { company: "Paystack", country: "NG", startup: false, engineering: false, listing: null };
  const cdPerson = { name: "Ngozi Eze", role: { title: "Recruiter", company: { name: "Paystack", domain: "paystack.com" } }, location: { country_code: "NG", city: "Lagos" }, profiles: [] };

  function contextDev(status: number, body: unknown) {
    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      calls.push(String(input));
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    return { fetchImpl, calls };
  }

  it("uses Context.dev when it answers and never calls Exa", async () => {
    const store = Store.open(":memory:");
    const cd = contextDev(200, { results: [cdPerson] });
    const exa = mockApi([OK]);
    const out = await lookupPeople({ store, apiKey: "ctx", exa: exa.exa, userJid: USER, target, now: NOW, fetchImpl: cd.fetchImpl });
    expect(out).toMatchObject({ kind: "ok", source: "context.dev", people: [expect.objectContaining({ name: "Ngozi Eze" })] });
    expect(cd.calls.every((url) => url === CONTEXT_DEV_PEOPLE_URL)).toBe(true);
    expect(exa.calls).toHaveLength(0);
  });

  it.each([
    [401, { message: "API key not found", error_code: "NOT_FOUND" }],
    [403, { error_code: "FORBIDDEN" }],
    [429, { error_code: "RATE_LIMITED" }],
    [503, { error_code: "INTERNAL_ERROR" }],
  ])("falls back to one Exa people search when Context.dev returns %s", async (status, body) => {
    const store = Store.open(":memory:");
    const cd = contextDev(status, body);
    const exa = mockApi([OK]);
    const out = await lookupPeople({ store, apiKey: "ctx", exa: exa.exa, userJid: USER, target, now: NOW, fetchImpl: cd.fetchImpl });
    expect(out).toMatchObject({ kind: "ok", source: "exa", people: [expect.objectContaining({ name: "Ada Obi" })] });
    expect(exa.calls).toHaveLength(1);
    expect(store.peopleLookupsSince(USER, 0)).toBe(1);
  });

  it("falls back when Context.dev times out or finds nobody at the company", async () => {
    const exa = mockApi([OK]);
    // An aborted Context.dev request is how its timeout surfaces.
    const timedOut = (async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    }) as unknown as typeof fetch;
    const out = await lookupPeople({ store: Store.open(":memory:"), apiKey: "ctx", exa: exa.exa, userJid: USER, target, now: NOW, fetchImpl: timedOut });
    expect(out).toMatchObject({ kind: "ok", source: "exa" });
    const empty = contextDev(200, { results: [{ ...cdPerson, role: { title: "Recruiter", company: { name: "Other Co" } } }] });
    const exa2 = mockApi([OK]);
    const none = await lookupPeople({ store: Store.open(":memory:"), apiKey: "ctx", exa: exa2.exa, userJid: USER, target, now: NOW, fetchImpl: empty.fetchImpl });
    expect(none).toMatchObject({ kind: "ok", source: "exa" });
    expect(empty.calls).toHaveLength(2);
    expect(exa2.calls).toHaveLength(1);
  });

  it("reports the Context.dev error when the Exa fallback fails too, and charges nothing", async () => {
    const store = Store.open(":memory:");
    const cd = contextDev(429, { error_code: "RATE_LIMITED" });
    const exa = mockApi([{ status: 500, body: { requestId: "r", error: "boom", tag: "INTERNAL_ERROR" } }]);
    const out = await lookupPeople({ store, apiKey: "ctx", exa: exa.exa, userJid: USER, target, now: NOW, fetchImpl: cd.fetchImpl });
    expect(out).toMatchObject({ kind: "error", code: "rate_limited" });
    if (out.kind === "error") expect(out.detail).toMatch(/status=429.*exa code=unavailable status=500/);
    expect(store.peopleLookupsSince(USER, 0)).toBe(0);
  });

  it("shows Exa's people on WhatsApp when Context.dev is down", async () => {
    const cd = contextDev(503, { error_code: "INTERNAL_ERROR" });
    const { exa } = mockApi([OK]);
    const { bot, store } = setup({ contextDevApiKey: "ctx" }, { fetchImpl: cd.fetchImpl, exa });
    seedSearch(store);
    const text = (await bot.handle(message({ id: "f1", text: "find the recruiter for #2" }), BOT)).map((r) => r.text).join("\n");
    expect(text).toMatch(/Ada Obi\* — Senior Talent Acquisition Partner, Paystack \(Lagos, NG\)/);
    expect(text).not.toMatch(/Tunde|@paystack/);
  });

  it("uses Exa alone when no Context.dev key is set", async () => {
    const { exa, calls } = mockApi([OK]);
    const out = await lookupPeople({ store: Store.open(":memory:"), apiKey: "", exa, userJid: USER, target, now: NOW });
    expect(out).toMatchObject({ kind: "ok", source: "exa" });
    expect(calls).toHaveLength(1);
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
      const outcome = await lookupPeople({ store, apiKey: "", exa, userJid: USER, target, now: NOW });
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
    const diag = () => diagnoseExaPeopleSearch({ exa });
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
