import { afterEach, describe, expect, it } from "vitest";
import { startCvHost } from "../cv/host.js";
import { Store } from "../store.js";
import { atsOf, recordEvent, scrub, setEventSink, tapLogger } from "./events.js";
import { renderReportHtml } from "./html.js";
import { buildReport } from "./report.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-10-25T12:00:00Z");
const STUDENT = "2348012345678@s.whatsapp.net";
const OTHER = "2348098765432@s.whatsapp.net";

afterEach(() => setEventSink(null));

function seeded(): Store {
  const store = Store.open(":memory:");
  const search = store.saveSearch({
    userJid: STUDENT,
    role: "frontend",
    location: "Lagos",
    query: "frontend Lagos",
    createdAt: NOW - 2 * DAY,
    listings: [
      { title: "FE", siteName: "acme", url: "https://boards.greenhouse.io/acme/jobs/1", snippet: "" },
      { title: "FE2", siteName: "beta", url: "https://jobs.lever.co/beta/2", snippet: "" },
    ],
  });
  store.saveSearch({ userJid: OTHER, role: "nurse", location: "Abuja", query: "nurse", createdAt: NOW - DAY, listings: [{ title: "N", siteName: "x", url: "https://x.example/1", snippet: "" }] });
  const one = store.createPendingApplication({ userJid: STUDENT, listingId: search.listings[0]!.id, now: NOW - 2 * DAY + 1000, expiresAt: NOW });
  store.markApplication(one.id, "failed", "Form needs a login. Email me at a.student@gmail.com or +234 801 234 5678", NOW - 2 * DAY + 5000);
  const two = store.createPendingApplication({ userJid: OTHER, listingId: search.listings[1]!.id, now: NOW - DAY, expiresAt: NOW + DAY });
  store.markApplication(two.id, "submitted", "ok", NOW - DAY + 5000);
  store.recordEvent({ type: "search", student: STUDENT, outcome: "zero", source: "no_match", ms: 4000, detail: { role: "ux", location: "Ibadan", results: 0 } }, NOW - 3 * 3_600_000);
  store.recordEvent({ type: "apply_screenshot", student: OTHER, source: "Lever" }, NOW - 5 * 3_600_000);
  store.recordEvent({ type: "turn", student: STUDENT, source: "jobs", outcome: "problem", error: "Recruiter search isn't working right now." }, NOW - 3_600_000);
  store.recordEvent({ type: "log", outcome: "warn", error: "Context.dev people search failed: code=invalid_key status=401" }, NOW - 3_600_000);
  return store;
}

describe("report events", () => {
  it("scrubs contacts, ids and key-shaped strings", () => {
    const text = scrub("mail a@b.com call +234 801 234 5678 jid 2348012345678@s.whatsapp.net key ctxt_secret_abcdefgh123 https://x.io/a?token=zz");
    expect(text).not.toMatch(/a@b\.com|801 234|2348012345678|ctxt_secret|token=zz/);
  });

  it("names the ATS", () => {
    expect(atsOf("https://boards.greenhouse.io/x/jobs/1")).toBe("Greenhouse");
    expect(atsOf("https://acme.wd3.myworkdayjobs.com/x")).toBe("Workday");
    expect(atsOf("https://careers.acme.co.uk/j")).toBe("co.uk");
    expect(atsOf("nope")).toBe("unknown");
  });

  it("stores hashed students and survives a missing sink", () => {
    recordEvent({ type: "turn" });
    const store = Store.open(":memory:");
    setEventSink((event) => store.recordEvent(event, NOW));
    const log = tapLogger({ info: () => {}, warn: () => {}, error: () => {} });
    log.warn("TinyFish run failed for 2348012345678@s.whatsapp.net");
    recordEvent({ type: "turn", student: STUDENT, outcome: "ok" });
    const rows = store.reportRows(0).events;
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain("2348012345678");
    expect(rows[1]!.student).toMatch(/^[a-f0-9]{16}$/);
  });

  it("records application steps from the store", () => {
    const store = seeded();
    const types = store.reportRows(0).events.map((row) => row.type);
    expect(types).toEqual(expect.arrayContaining(["apply_answered", "apply_failed", "apply_submitted"]));
  });

  it("forgets a deleted student's events", () => {
    const store = Store.open(":memory:");
    store.recordEvent({ type: "turn", student: STUDENT, outcome: "problem", error: "Recruiter search failed" }, NOW);
    store.recordEvent({ type: "turn", student: OTHER, outcome: "ok" }, NOW);
    store.deleteStudent(STUDENT);
    const rows = store.reportRows(0).events;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("Recruiter search");
  });
});

describe("buildReport", () => {
  it("computes searches, funnel, ATS failures and problems without PII", () => {
    const store = seeded();
    const report = buildReport(store.reportRows(NOW - 14 * DAY), NOW, 7);
    expect(report.searches.total).toBe(3);
    expect(report.searches.zeroResults).toBe(1);
    expect(report.searches.outcomes).toEqual({ picked: 1, ignored: 1, zero: 1 });
    expect(report.applications.submitted).toBe(1);
    expect(report.applications.failed).toBe(1);
    expect(report.kpis.successRatePct.value).toBe(50);
    expect(report.applications.funnel.map((step) => step.step)).toEqual(["Started", "Questions answered", "Screenshot sent", "Approved", "Submitted"]);
    expect(report.applications.funnel[1]!.count).toBe(2);
    expect(report.applications.byAts.find((row) => row.ats === "Greenhouse")?.failed).toBe(1);
    expect(report.applications.dropOff.screenshotNoReply).toBe(1);
    expect(report.errors.byCategory[0]?.category).toBe("Context.dev");
    expect(report.problems.length).toBeGreaterThan(0);
    expect(report.problems.length).toBeLessThanOrEqual(3);
    expect(report.daily).toHaveLength(7);
    const json = JSON.stringify(report);
    expect(json).not.toMatch(/2348012345678|2348098765432|gmail\.com|801 234/);
    const html = renderReportHtml(report, "tok");
    expect(html).toContain("Biggest problems right now");
    expect(html).toContain("<svg");
    expect(html).not.toMatch(/2348012345678|gmail\.com|<script/);
  });

  it("shows clear empty states", () => {
    const store = Store.open(":memory:");
    const report = buildReport(store.reportRows(0), NOW, 7);
    expect(report.kpis.searches.value).toBe(0);
    const html = renderReportHtml(report, "");
    expect(html).toContain("No data yet — tracking started 25 Oct 2026");
  });
});

describe("/admin/report", () => {
  it("is hidden without a token, 401 on a bad one, and serves HTML and JSON", async () => {
    const store = seeded();
    const report = (days: number) => buildReport(store.reportRows(NOW - 2 * days * DAY), NOW, days);
    const hosted = await startCvHost({ host: "127.0.0.1", port: 0, resolve: () => null, adminToken: "adm", report });
    try {
      const base = `http://127.0.0.1:${hosted.port}/admin/report`;
      expect((await fetch(base)).status).toBe(401);
      expect((await fetch(`${base}?token=bad`)).status).toBe(401);
      const html = await fetch(`${base}?token=adm&days=14`);
      expect(html.status).toBe(200);
      expect(html.headers.get("content-type")).toContain("text/html");
      expect(await html.text()).toContain("days=30");
      const json = await fetch(`${base}.json`, { headers: { authorization: "Bearer adm" } });
      expect(json.status).toBe(200);
      expect(((await json.json()) as { days: number }).days).toBe(7);
    } finally {
      await new Promise<void>((resolve) => hosted.server.close(() => resolve()));
    }
    const hidden = await startCvHost({ host: "127.0.0.1", port: 0, resolve: () => null, adminToken: "", report });
    try {
      expect((await fetch(`http://127.0.0.1:${hidden.port}/admin/report?token=x`)).status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => hidden.server.close(() => resolve()));
    }
  });
});
