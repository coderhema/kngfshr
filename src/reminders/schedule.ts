import { assertNever } from "../assert-never.js";
import type { StudentLanguage } from "../chat/language.js";
import { jidUser } from "../jid.js";

/** A missed reminder still sends if the process was down for less than this. */
export const REMINDER_GRACE_MS = 36 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const FOLLOW_UP_MS = 7 * DAY_MS;
const MORNING_HOUR = 9;
const SNOOZE_MIN_MS = 20 * 60 * 60 * 1000;

export type ReminderKind = "deadline" | "followup";

export interface ReminderDraft {
  dedupeKey: string;
  userJid: string;
  userKey: string;
  kind: ReminderKind;
  title: string;
  company: string;
  url: string;
  place: string;
  fireAt: number;
  timeZone: string;
  language: StudentLanguage;
}

export interface ReminderView {
  id: string;
  userJid: string;
  kind: ReminderKind;
  title: string;
  company: string;
  url: string;
  place: string;
  fireAt: number;
  timeZone: string;
  language: StudentLanguage;
}

export interface CalendarCard {
  name: string;
  description: string;
  startMs: number;
  endMs: number;
}

export function planReminders(input: {
  userJid: string;
  title: string;
  company: string;
  url: string;
  place: string;
  deadlineText: string;
  /** Set when the application was actually submitted. Absent for a saved job. */
  appliedAt: number | null;
  now: number;
  timeZone: string;
  language: StudentLanguage;
}): ReminderDraft[] {
  const title = input.title.trim() || "this role";
  const company = input.company.trim();
  const url = input.url.trim();
  const place = input.place.trim();
  const zone = input.timeZone.trim() || "UTC";
  const jobKey = reminderJobKey(url, title, company);
  const userKey = jidUser(input.userJid) || input.userJid;
  const shared = {
    userJid: input.userJid,
    userKey,
    title,
    company,
    url,
    place,
    timeZone: zone,
    language: input.language,
  };
  const drafts: ReminderDraft[] = [];
  const deadline = parseDeadlineDay(input.deadlineText);
  if (deadline) {
    const fireAt = morningBefore(deadline, zone);
    if (keepFire(fireAt, input.now)) {
      drafts.push({ ...shared, kind: "deadline", fireAt, dedupeKey: `${userKey}|deadline|${jobKey}` });
    }
  }
  if (input.appliedAt !== null) {
    const fireAt = followUpAt(input.appliedAt, zone);
    if (keepFire(fireAt, input.now)) {
      drafts.push({ ...shared, kind: "followup", fireAt, dedupeKey: `${userKey}|followup|${jobKey}` });
    }
  }
  return drafts;
}

export function classifyFire(fireAt: number, now: number, graceMs = REMINDER_GRACE_MS): "wait" | "send" | "miss" {
  if (fireAt > now) return "wait";
  if (now - fireAt <= graceMs) return "send";
  return "miss";
}

/** Next 09:00 in the student's zone, at least 20 hours from now. */
export function snoozeFireAt(now: number, timeZone: string): number {
  const earliest = now + SNOOZE_MIN_MS;
  const day = zonedYmd(earliest, timeZone);
  let fire = zonedEpoch(day.year, day.month, day.day, MORNING_HOUR, timeZone);
  if (fire < earliest) {
    const next = addDays(day, 1);
    fire = zonedEpoch(next.year, next.month, next.day, MORNING_HOUR, timeZone);
  }
  return fire;
}

export function calendarCard(reminder: Pick<ReminderView, "kind" | "title" | "company" | "url" | "place" | "fireAt">): CalendarCard {
  const company = reminder.company ? ` at ${reminder.company}` : "";
  const name = reminder.kind === "deadline" ? `Deadline: ${reminder.title}${company}` : `Follow up: ${reminder.title}${company}`;
  const description = [reminder.place, reminder.url].filter(Boolean).join("\n").slice(0, 500);
  return {
    name: name.slice(0, 120),
    description,
    startMs: reminder.fireAt,
    endMs: reminder.fireAt + 60 * 60 * 1000,
  };
}

export function eventIntro(reminder: ReminderView): string {
  const when = formatReminderWhen(reminder.fireAt, reminder.timeZone);
  switch (reminder.language) {
    case "en":
    case "other":
      return reminder.kind === "deadline"
        ? `Calendar card for ${reminder.title}: the day before the deadline, ${when}.`
        : `Calendar card to follow up on ${reminder.title}, ${when}.`;
    case "pcm":
      return reminder.kind === "deadline"
        ? `I don put calendar card for ${reminder.title}. E go remind you the day before e close, ${when}.`
        : `I don put calendar card to follow up on ${reminder.title}, ${when}.`;
    case "fr":
      return reminder.kind === "deadline"
        ? `Carte d'agenda pour ${reminder.title} : la veille de la date limite, ${when}.`
        : `Carte d'agenda pour relancer ${reminder.title}, ${when}.`;
    default:
      return assertNever(reminder.language);
  }
}

export function fireText(reminder: ReminderView): string {
  const company = reminder.company ? ` at ${reminder.company}` : "";
  switch (reminder.language) {
    case "en":
    case "other":
      return reminder.kind === "deadline"
        ? `Reminder: ${reminder.title}${company} closes tomorrow. Nothing is submitted unless you confirm.`
        : `Reminder: it's been a week since you applied to ${reminder.title}${company}. A short follow-up helps if you haven't heard back.`;
    case "pcm":
      return reminder.kind === "deadline"
        ? `Reminder: ${reminder.title}${company} go close tomorrow. Nothing go submit until you confirm.`
        : `Reminder: e don reach one week since you apply for ${reminder.title}${company}. Follow up small if dem never reply.`;
    case "fr":
      return reminder.kind === "deadline"
        ? `Rappel : ${reminder.title}${company} se termine demain. Rien n'est envoyé tant que vous ne confirmez pas.`
        : `Rappel : cela fait une semaine que vous avez postulé à ${reminder.title}${company}. Une courte relance aide si vous n'avez pas de nouvelles.`;
    default:
      return assertNever(reminder.language);
  }
}

export function reminderList(reminders: readonly ReminderView[], prefix: string): string {
  if (reminders.length === 0) return `No reminders set. ${prefix}reminders off cancels them later.`;
  const lines = reminders.map((reminder) => {
    const label = reminder.kind === "deadline" ? "Deadline" : "Follow-up";
    const company = reminder.company ? ` at ${reminder.company}` : "";
    return `- ${label}: ${reminder.title}${company}, ${formatReminderWhen(reminder.fireAt, reminder.timeZone)}`;
  });
  return [`Reminders`, ...lines, "", `${prefix}reminders off cancels these.`].join("\n");
}

export function parseDeadlineDay(text: string): { year: number; month: number; day: number } | null {
  const trimmed = text.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (iso?.[1] && iso[2] && iso[3]) return validDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const long = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(trimmed);
  if (long?.[1] && long[2] && long[3]) {
    const month = MONTHS[long[2].toLowerCase().slice(0, 3)];
    if (!month) return null;
    return validDay(Number(long[3]), month, Number(long[1]));
  }
  return null;
}

function keepFire(fireAt: number, now: number): boolean {
  return classifyFire(fireAt, now) !== "miss";
}

export function reminderJobKey(url: string, title: string, company: string): string {
  const link = url.trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "");
  if (link) return link.slice(0, 180);
  return `${title.trim().toLowerCase()}|${company.trim().toLowerCase()}`.slice(0, 180);
}

function morningBefore(day: { year: number; month: number; day: number }, timeZone: string): number {
  const previous = addDays(day, -1);
  return zonedEpoch(previous.year, previous.month, previous.day, MORNING_HOUR, timeZone);
}

function followUpAt(appliedAt: number, timeZone: string): number {
  const earliest = appliedAt + FOLLOW_UP_MS;
  const day = zonedYmd(earliest, timeZone);
  let fire = zonedEpoch(day.year, day.month, day.day, MORNING_HOUR, timeZone);
  if (fire < earliest) {
    const next = addDays(day, 1);
    fire = zonedEpoch(next.year, next.month, next.day, MORNING_HOUR, timeZone);
  }
  return fire;
}

export function formatReminderWhen(ms: number, timeZone: string): string {
  const zone = safeZone(timeZone);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).format(new Date(ms));
}

interface Ymd {
  year: number;
  month: number;
  day: number;
}

function zonedYmd(ms: number, timeZone: string): Ymd {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return { year: pick("year"), month: pick("month"), day: pick("day") };
}

function zonedEpoch(year: number, month: number, day: number, hour: number, timeZone: string): number {
  const zone = safeZone(timeZone);
  const utc = Date.UTC(year, month - 1, day, hour, 0, 0);
  const first = utc - zoneOffset(utc, zone);
  return utc - zoneOffset(first, zone);
}

function zoneOffset(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const hour = pick("hour") === 24 ? 0 : pick("hour");
  const asUtc = Date.UTC(pick("year"), pick("month") - 1, pick("day"), hour, pick("minute"), pick("second"));
  return asUtc - ms;
}

function addDays(day: Ymd, days: number): Ymd {
  const date = new Date(Date.UTC(day.year, day.month - 1, day.day));
  date.setUTCDate(date.getUTCDate() + days);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function validDay(year: number, month: number, day: number): Ymd | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2100) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { year, month, day };
}

function safeZone(timeZone: string): string {
  const zone = timeZone.trim() || "UTC";
  try {
    Intl.DateTimeFormat("en-GB", { timeZone: zone }).format(0);
    return zone;
  } catch {
    return "UTC";
  }
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
