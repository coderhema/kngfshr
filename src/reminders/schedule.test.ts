import { describe, expect, it } from "vitest";

import {
  REMINDER_GRACE_MS,
  calendarCard,
  classifyFire,
  eventIntro,
  fireText,
  parseDeadlineDay,
  planReminders,
  snoozeFireAt,
} from "./schedule.js";

const ZONE = "Africa/Lagos";
const USER = "15550002222@s.whatsapp.net";

describe("planReminders", () => {
  it("sets the deadline to 09:00 the day before close, in the student's zone", () => {
    const drafts = planReminders({
      userJid: USER,
      title: "Ward nurse",
      company: "Kuda",
      url: "https://jobs.example/ward/",
      place: "Lagos, Nigeria",
      deadlineText: "20 November 2026",
      appliedAt: null,
      now: Date.UTC(2026, 10, 1, 12, 0, 0),
      timeZone: ZONE,
      language: "en",
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      kind: "deadline",
      fireAt: Date.UTC(2026, 10, 19, 8, 0, 0),
      dedupeKey: "15550002222|deadline|https://jobs.example/ward",
    });
    expect(parseDeadlineDay("2026-11-20")).toEqual({ year: 2026, month: 11, day: 20 });
    expect(parseDeadlineDay("June")).toBeNull();
  });

  it("follows up at the first 09:00 that is at least seven days later", () => {
    const appliedAt = Date.UTC(2026, 10, 1, 15, 0, 0);
    const drafts = planReminders({
      userJid: "15550002222:2@s.whatsapp.net",
      title: "Ward nurse",
      company: "Kuda",
      url: "https://jobs.example/ward",
      place: "",
      deadlineText: "not a date",
      appliedAt,
      now: appliedAt,
      timeZone: ZONE,
      language: "pcm",
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.fireAt).toBe(Date.UTC(2026, 10, 9, 8, 0, 0));
    expect(drafts[0]?.dedupeKey.startsWith("15550002222|followup|")).toBe(true);
    expect(eventIntro(view(drafts[0]!))).toContain("follow up");
    expect(fireText(view(drafts[0]!))).toContain("one week");
  });

  it("keeps a fire inside the grace window and drops one that was missed", () => {
    const fireAt = Date.UTC(2026, 10, 19, 8, 0, 0);
    expect(classifyFire(fireAt, fireAt - 1)).toBe("wait");
    expect(classifyFire(fireAt, fireAt + 60 * 60 * 1000)).toBe("send");
    expect(classifyFire(fireAt, fireAt + REMINDER_GRACE_MS + 1)).toBe("miss");
    const missed = planReminders({
      userJid: USER,
      title: "Old",
      company: "Kuda",
      url: "https://jobs.example/old",
      place: "",
      deadlineText: "2020-01-02",
      appliedAt: null,
      now: Date.UTC(2026, 10, 1),
      timeZone: ZONE,
      language: "fr",
    });
    expect(missed).toEqual([]);
    expect(snoozeFireAt(Date.UTC(2026, 10, 1, 15, 0, 0), ZONE)).toBe(Date.UTC(2026, 10, 3, 8, 0, 0));
  });

  it("names the calendar card without a map pin", () => {
    const card = calendarCard({
      kind: "deadline",
      title: "Ward nurse",
      company: "Kuda",
      url: "https://jobs.example/ward",
      place: "Lagos",
      fireAt: Date.UTC(2026, 10, 19, 8, 0, 0),
    });
    expect(card.name).toBe("Deadline: Ward nurse at Kuda");
    expect(card.description).toContain("https://jobs.example/ward");
    expect(card.endMs - card.startMs).toBe(60 * 60 * 1000);
    expect(fireText({ ...view({ language: "fr", kind: "deadline" }) })).toContain("demain");
  });
});

function view(extra: Partial<Parameters<typeof eventIntro>[0]> & { kind?: "deadline" | "followup"; language?: "en" | "pcm" | "fr" | "other" }) {
  return {
    id: "1",
    userJid: USER,
    kind: extra.kind ?? "followup",
    title: "Ward nurse",
    company: "Kuda",
    url: "https://jobs.example/ward",
    place: "Lagos",
    fireAt: Date.UTC(2026, 10, 9, 8, 0, 0),
    timeZone: ZONE,
    language: extra.language ?? "en",
  };
}
