import { describe, expect, it } from "vitest";

import { toCatalogListing } from "../opportunities/normalize.js";
import { deadlineFromText, parseDeadlineDate } from "../sources/deadline.js";
import { posting } from "../sources/posting.js";
import { Store } from "../store.js";
import { extractSlots } from "./slots.js";
import { advanceSearch, emptyDraft, fillFromSaved, type SavedPreferences } from "./search-draft.js";
import { linkedInSearchUrl, parseLinkedInGuestHtml } from "./linkedin.js";
import { ashbyPay, formatPayRange, greenhousePay, leverPay, payFromText, remoteOkPay, schemaPay, sourcePayText } from "./listed-pay.js";
import { nearFirst, placeTier } from "./near.js";
import { newestFirst, parsePostedWindow, splitByPosted } from "./posted-window.js";
import { postedAgo, timeInfo } from "./time-info.js";
import { postedWindowPick } from "./student-search.js";

const NOW = Date.parse("2026-10-23T14:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("posted window", () => {
  it("reads today, latest, last 24 hours, this week, and since yesterday", () => {
    expect(parsePostedWindow("today's jobs")?.window).toEqual({ hours: 24, label: "in the last 24 hours" });
    expect(parsePostedWindow("latest internships")?.window.hours).toBe(24);
    expect(parsePostedWindow("roles from the last 24 hours")?.window.hours).toBe(24);
    expect(parsePostedWindow("jobs posted this week")?.window.hours).toBe(7 * 24);
    expect(parsePostedWindow("anything since yesterday")?.window.hours).toBe(48);
    expect(parsePostedWindow("past three days")?.window.hours).toBe(72);
    expect(parsePostedWindow("software engineering internships in Lagos")).toBeNull();
  });

  it("takes the date phrase out of the role and keeps the place", () => {
    const slots = extractSlots("today's software engineering internships in Lagos");
    expect(slots.posted?.hours).toBe(24);
    expect(slots.role?.toLowerCase()).toContain("software engineer");
    expect(slots.role ?? "").not.toMatch(/today/i);
    expect(slots.location ?? "").toMatch(/lagos/i);
  });

  it("splits into in-window, older, and undated, newest first", () => {
    const items = [
      { id: "old", at: NOW - 5 * DAY },
      { id: "none", at: null },
      { id: "fresh", at: NOW - 2 * HOUR },
      { id: "fresher", at: NOW - 5 * MIN },
    ];
    const split = splitByPosted(items, { hours: 24, label: "today" }, NOW, (item) => item.at);
    expect(split.inWindow.map((item) => item.id)).toEqual(["fresher", "fresh"]);
    expect(split.older.map((item) => item.id)).toEqual(["old"]);
    expect(split.undated.map((item) => item.id)).toEqual(["none"]);
    expect(newestFirst(items, (item) => item.at).map((item) => item.id)).toEqual(["fresher", "fresh", "old", "none"]);
  });
});

describe("listed pay", () => {
  it("formats ranges, single amounts, and periods", () => {
    expect(formatPayRange({ min: 300_000, max: 450_000, currency: "NGN", period: "month" })).toBe("₦300k–₦450k/month");
    expect(formatPayRange({ min: 25, max: 25, currency: "USD", period: "hour" })).toBe("$25/hr");
  });

  it("reads each ATS field and never invents one", () => {
    expect(greenhousePay([{ min_cents: 12_000_000, max_cents: 15_000_000, currency_type: "USD", title: "Annual salary" }])).toMatch(/\$120k–\$150k/);
    expect(greenhousePay([])).toBe("");
    expect(ashbyPay({ summaryComponents: [{ compensationType: "Salary", interval: "1 YEAR", currencyCode: "GBP", minValue: 40000, maxValue: 50000 }] })).toBe("£40k–£50k/year");
    expect(ashbyPay({ summaryComponents: [{ compensationType: "EquityPercentage", minValue: 0.1, maxValue: 0.2 }] })).toBe("");
    expect(leverPay({ min: 6000, max: 8000, currency: "USD", interval: "per-month-salary" })).toMatch(/\$6,?000|\$6k/);
    expect(leverPay(undefined)).toBe("");
    expect(schemaPay({ "@type": "MonetaryAmount", currency: "NGN", value: { minValue: 300000, maxValue: 450000, unitText: "MONTH" } })).toBe("₦300k–₦450k/month");
    expect(remoteOkPay(0, 0)).toBe("");
    expect(remoteOkPay(80000, 100000)).toBe("$80k–$100k/year");
    expect(sourcePayText("Competitive")).toBe("");
  });

  it("reads pay from posting text only with a pay word or a period", () => {
    expect(payFromText("Monthly stipend: ₦150,000")).toMatch(/₦150k/);
    expect(payFromText("We pay $25/hour for this internship")).toBe("$25/hr");
    expect(payFromText("We raised $5M in funding last year")).toBe("");
    expect(payFromText("Serving 2,000,000 users across Africa")).toBe("");
  });
});

describe("deadlines", () => {
  it("parses dates and the cue words, and leaves a yearless date alone", () => {
    expect(parseDeadlineDate("2026-10-31")).toBe(Date.UTC(2026, 9, 31));
    expect(parseDeadlineDate("31st of October, 2026")).toBe(Date.UTC(2026, 9, 31));
    expect(parseDeadlineDate("October 31, 2026")).toBe(Date.UTC(2026, 9, 31));
    expect(parseDeadlineDate("October 31")).toBeNull();
    expect(deadlineFromText("Applications close on Friday, 31 October 2026.")).toBe("2026-10-31");
    expect(deadlineFromText("Apply by November 5, 2026 to be considered")).toBe("2026-11-05");
    expect(deadlineFromText("We were founded on 31 October 2016")).toBe("");
  });

  it("carries text deadlines and pay through normalisation", () => {
    const listing = toCatalogListing(
      posting({
        sourceId: "test",
        externalId: "1",
        title: "Data Intern",
        url: "https://jobs.example/1",
        organisation: "Kuda",
        locationText: "Lagos, Nigeria",
        description: "Paid internship. Monthly stipend of ₦200,000. Closing date: 15 November 2026.",
      }),
      NOW,
    );
    expect(listing?.deadlineAt).toBe(Date.UTC(2026, 10, 15));
    expect(listing?.pay).toMatch(/₦200k/);
  });
});

describe("time info", () => {
  it("leads with how long ago it was posted, then the deadline", () => {
    expect(postedAgo(NOW - 2 * MIN, NOW)).toBe("Posted 2 min ago");
    expect(postedAgo(NOW - 3 * HOUR, NOW)).toBe("Posted 3 hours ago");
    expect(postedAgo(NOW - 3 * DAY, NOW)).toBe("Posted 3 days ago");
    expect(postedAgo(null, NOW)).toBe("Posted date unknown");
    expect(timeInfo({ postedAt: NOW - 3 * DAY, deadline: "2026-10-31" }, NOW)).toBe("Posted 3 days ago · Deadline Oct 31 (8 days left)");
  });
});

describe("place preference", () => {
  it("puts their city, then remote or their country, then the rest, without dropping any", () => {
    const prefer = { city: "Lagos", country: "NG", wantsRemote: null };
    expect(placeTier({ city: "Lagos", country: "NG", remote: "onsite" }, prefer)).toBe(0);
    expect(placeTier({ city: "Abuja", country: "NG", remote: "onsite" }, prefer)).toBe(1);
    expect(placeTier({ city: "Berlin", country: "DE", remote: "onsite" }, prefer)).toBe(2);
    const rows = [
      { id: "berlin", city: "Berlin", country: "DE", remote: "onsite" as const },
      { id: "remote", city: "", country: "", remote: "remote" as const },
      { id: "lagos", city: "Lagos", country: "NG", remote: "onsite" as const },
    ];
    expect(nearFirst(rows, prefer, (row) => row).map((row) => row.id)).toEqual(["lagos", "remote", "berlin"]);
    expect(nearFirst(rows, { city: "", country: "", wantsRemote: true }, (row) => row).map((row) => row.id)).toEqual(["remote", "berlin", "lagos"]);
  });
});

describe("saved preferences", () => {
  const saved: SavedPreferences = { role: "software engineer", location: "Lagos", country: "NG", remote: false, type: null, level: null };

  it("searches with what they told us before instead of asking again", () => {
    const vague = advanceSearch("send me jobs", null, NOW, "en", null, saved);
    expect(vague.action).toBe("search");
    if (vague.action === "search") expect(vague.draft.role).toBe("software engineer");
    const today = advanceSearch("today's jobs", null, NOW, "en", null, saved);
    expect(today.action).toBe("search");
    if (today.action === "search") expect(today.draft.posted?.hours).toBe(24);
    expect(advanceSearch("send me jobs", null, NOW, "en", null, null).action).toBe("ask");
  });

  it("lets what they say now win", () => {
    const turn = advanceSearch("data analyst internships in Abuja", null, NOW, "en", null, saved);
    expect(turn.action).toBe("search");
    if (turn.action === "search") {
      expect(turn.draft.role.toLowerCase()).toContain("data analyst");
      expect(turn.draft.location).toMatch(/abuja/i);
    }
    const draft = { ...emptyDraft(NOW), company: "Paystack" };
    fillFromSaved(draft, saved);
    expect(draft.role).toBe("");
  });
});

describe("LinkedIn guest search", () => {
  it("asks LinkedIn for the window the student named", () => {
    expect(linkedInSearchUrl({ keywords: "intern", location: "Lagos", now: NOW, pastSeconds: 86_400 })).toContain("f_TPR=r86400");
    expect(linkedInSearchUrl({ keywords: "intern", location: "", now: NOW })).toContain("f_TPR=r2592000");
  });

  it("reads hours ago over the date-only stamp, and the salary line when shown", () => {
    const html =
      '<ul><li><a href="https://www.linkedin.com/jobs/view/intern-at-acme-123?position=1">x</a>' +
      '<h3 class="base-search-card__title">Software Intern</h3><h4>Acme</h4>' +
      '<span class="job-search-card__location">San Francisco, CA</span>' +
      '<span class="job-search-card__salary-info">$40.00 - $50.00/hr</span>' +
      '<time class="job-search-card__listdate--new" datetime="2026-10-23">10 hours ago</time></li></ul>';
    const [card] = parseLinkedInGuestHtml(html, NOW);
    expect(card?.url).toBe("https://www.linkedin.com/jobs/view/intern-at-acme-123");
    expect(card?.postedAt).toBe(NOW - 10 * HOUR);
    expect(card?.pay).toBe("$40–$50/hr");
  });
});

describe("store", () => {
  it("keeps pay through the catalog and a saved search", () => {
    const store = Store.open(":memory:");
    const listing = toCatalogListing(
      posting({ sourceId: "t", externalId: "9", title: "Ops Intern", url: "https://jobs.example/9", organisation: "Kuda", pay: "₦300k–₦450k/month", postedAt: NOW - HOUR }),
      NOW,
    );
    if (!listing) throw new Error("no listing");
    store.upsertCatalog([listing]);
    expect(store.listRankableCatalog(NOW).find((row) => row.url === listing.url)?.pay).toBe("₦300k–₦450k/month");
  });
});

describe("posted window pick", () => {
  const hit = (id: string, postedAt: number | null) =>
    ({ listing: { id, postedAt }, score: 1, reasons: [] }) as unknown as import("../opportunities/types.js").RankedHit;
  const query = (hours: number | null) =>
    ({ posted: hours ? { hours, label: "in the last 24 hours" } : null }) as unknown as import("../opportunities/types.js").OpportunityQuery;

  it("keeps only roles inside the window and says what it left out", () => {
    const picked = postedWindowPick([hit("old", NOW - 4 * DAY), hit("new", NOW - HOUR), hit("none", null)], query(24), NOW);
    expect(picked?.hits.map((item) => item.listing.id)).toEqual(["new"]);
    expect(picked?.note).toContain("Posted in the last 24 hours, newest first.");
    expect(picked?.note).toContain("1 more match has no posted date");
  });

  it("says plainly when nothing is that new and shows the most recent with dates", () => {
    const picked = postedWindowPick([hit("a", NOW - 9 * DAY), hit("b", NOW - 4 * DAY)], query(24), NOW);
    expect(picked?.hits.map((item) => item.listing.id)).toEqual(["b", "a"]);
    expect(picked?.note).toMatch(/^Nothing matching was posted in the last 24 hours\./);
    expect(postedWindowPick([hit("none", null)], query(24), NOW)).toBeNull();
  });
});
