/**
 * Admin diagnostics report: where students fail to find jobs or apply.
 * Built from anonymized store rows; the HTML is a self-contained dashboard (inline SVG, no external calls).
 */
import type { ReportRows } from "../store.js";
import { errorCategory, messageShape } from "./events.js";

const DAY = 86_400_000;
/** Africa/Lagos is UTC+1 all year. */
const LAGOS = 3_600_000;
const STALE = 3_600_000;

export interface Kpi {
  value: number;
  previous: number;
  /** Percentage-point or relative change label, e.g. "+12%". */
  change: string;
}

export interface Report {
  /** Founder/recruiter emails, attached by the server. Counts only. */
  outreach?: { drafted: number; sent: number; replied: number; followup: number; connected: number };
  generatedAt: string;
  days: number;
  from: string;
  to: string;
  trackingSince: string;
  historySince: string | null;
  kpis: {
    searches: Kpi;
    students: Kpi;
    zeroResultPct: Kpi;
    applicationsStarted: Kpi;
    submitted: Kpi;
    successRatePct: Kpi;
  };
  searches: {
    total: number;
    uniqueStudents: number;
    zeroResults: number;
    zeroResultPct: number;
    noPickPct: number;
    outcomes: { picked: number; ignored: number; zero: number };
    zeroReasons: Array<{ reason: string; count: number }>;
    topQueries: Array<{ text: string; count: number }>;
    sources: Array<{ source: string; hits: number; ok: number; empty: number; errors: number; timeouts: number; blocked: number }>;
    avgLatencyMs: number | null;
  };
  applications: {
    started: number;
    questionsAsked: number;
    answered: number;
    screenshotSent: number;
    approved: number;
    submitted: number;
    failed: number;
    funnel: Array<{ step: string; count: number; dropPct: number | null }>;
    byAts: Array<{ ats: string; total: number; submitted: number; failed: number }>;
    failureReasons: Array<{ reason: string; count: number }>;
    dropOff: { abandonedAfterQuestions: number; screenshotNoReply: number; submitFailed: number; previewNotConfirmed: number };
  };
  errors: {
    top: Array<{ message: string; category: string; count: number }>;
    byCategory: Array<{ category: string; count: number }>;
    peopleSearch: Array<{ code: string; count: number }>;
    turnProblems: number;
    turnCrashes: number;
  };
  daily: Array<{ day: string; searches: number; applications: number; submitted: number }>;
  outcomes: Array<{ at: string; student: string; intent: string; outcome: string; error: string }>;
  problems: Array<{ title: string; students: number; detail: string }>;
  availability: { historical: string[]; fromTrackingOnly: string[] };
}

type Row = ReportRows["events"][number];

function lagosDay(ms: number): string {
  return new Date(ms + LAGOS).toISOString().slice(0, 10);
}

function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;
}

function change(value: number, previous: number, points = false): string {
  if (points) {
    const diff = Math.round((value - previous) * 10) / 10;
    return `${diff >= 0 ? "+" : ""}${diff} pts`;
  }
  if (previous === 0) return value === 0 ? "0%" : "new";
  const diff = Math.round(((value - previous) / previous) * 100);
  return `${diff >= 0 ? "+" : ""}${diff}%`;
}

function counted<T extends string>(values: T[], limit: number): Array<{ key: T; count: number }> {
  const map = new Map<T, number>();
  for (const value of values) map.set(value, (map.get(value) ?? 0) + 1);
  return [...map.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || String(a.key).localeCompare(String(b.key)))
    .slice(0, limit);
}

function parseDetail(row: Row): Record<string, unknown> {
  if (!row.detail) return {};
  try {
    const value = JSON.parse(row.detail) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface Window {
  searches: ReportRows["searches"];
  applications: ReportRows["applications"];
  events: Row[];
}

function slice(rows: ReportRows, from: number, to: number): Window {
  return {
    searches: rows.searches.filter((row) => row.at >= from && row.at < to),
    applications: rows.applications.filter((row) => row.at >= from && row.at < to),
    events: rows.events.filter((row) => row.ts >= from && row.ts < to),
  };
}

function of(events: Row[], type: string): Row[] {
  return events.filter((row) => row.type === type);
}

function headline(window: Window, finishedFrom: number, finishedTo: number, all: ReportRows) {
  const zero = of(window.events, "search").filter((row) => row.outcome === "zero");
  const searches = window.searches.length + zero.length;
  const students = new Set<string>();
  for (const row of window.searches) students.add(row.student);
  for (const row of window.applications) students.add(row.student);
  for (const row of window.events) if (row.student) students.add(row.student);
  const started = Math.max(of(window.events, "apply_started").length, window.applications.length);
  const finished = all.applications.filter((row) => row.updated >= finishedFrom && row.updated < finishedTo);
  const submitted = finished.filter((row) => row.status === "submitted").length;
  const failed = finished.filter((row) => row.status === "failed").length;
  return {
    searches,
    zero: zero.length,
    students: students.size,
    zeroPct: pct(zero.length, searches),
    started,
    submitted,
    failed,
    successPct: pct(submitted, submitted + failed),
  };
}

export function buildReport(rows: ReportRows, now: number, days: number): Report {
  const from = now - days * DAY;
  const previousFrom = from - days * DAY;
  const current = slice(rows, from, now + 1);
  const previous = slice(rows, previousFrom, from);
  const head = headline(current, from, now + 1, rows);
  const before = headline(previous, previousFrom, from, rows);
  const events = current.events;

  // Searches
  const zeroEvents = of(events, "search").filter((row) => row.outcome === "zero");
  const picked = current.searches.filter((row) => row.picked).length;
  const ignored = current.searches.length - picked;
  const queryText = (role: string, location: string) => [role.trim() || "(any role)", location.trim()].filter(Boolean).join(" · ").toLowerCase();
  const queries = [
    ...current.searches.map((row) => queryText(row.role, row.location)),
    ...zeroEvents.map((row) => {
      const detail = parseDetail(row);
      return queryText(String(detail.role ?? ""), String(detail.location ?? ""));
    }),
  ];
  const sources = new Map<string, { hits: number; ok: number; empty: number; errors: number; timeouts: number; blocked: number }>();
  for (const row of of(events, "search_run")) {
    const detail = parseDetail(row).sources;
    if (!detail || typeof detail !== "object") continue;
    for (const [source, raw] of Object.entries(detail as Record<string, Record<string, number>>)) {
      const total = sources.get(source) ?? { hits: 0, ok: 0, empty: 0, errors: 0, timeouts: 0, blocked: 0 };
      for (const key of ["hits", "ok", "empty", "errors", "timeouts", "blocked"] as const) total[key] += Number(raw?.[key] ?? 0) || 0;
      sources.set(source, total);
    }
  }
  const timed = of(events, "search").filter((row) => typeof row.ms === "number");
  const searchStudents = new Set([...current.searches.map((row) => row.student), ...of(events, "search").map((row) => row.student)]);

  // Applications
  const questionEvents = of(events, "apply_question");
  const screenshots = of(events, "apply_screenshot");
  const approvals = of(events, "apply_approved");
  const answered = current.applications.length;
  const funnelCounts: Array<[string, number]> = [
    ["Started", head.started],
    ["Questions answered", answered],
    ["Screenshot sent", screenshots.length],
    ["Approved", approvals.length],
    ["Submitted", head.submitted],
  ];
  const funnel = funnelCounts.map(([step, count], index) => {
    const prior = index === 0 ? null : funnelCounts[index - 1]![1];
    const dropPct = prior && prior > 0 && count <= prior ? Math.round((1 - count / prior) * 1000) / 10 : null;
    return { step, count, dropPct };
  });
  const finished = rows.applications.filter((row) => row.updated >= from);
  const ats = new Map<string, { total: number; submitted: number; failed: number }>();
  for (const row of [...current.applications, ...finished.filter((row) => row.at < from)]) {
    const entry = ats.get(row.ats) ?? { total: 0, submitted: 0, failed: 0 };
    entry.total += 1;
    if (row.status === "submitted") entry.submitted += 1;
    if (row.status === "failed") entry.failed += 1;
    ats.set(row.ats, entry);
  }
  const failedRows = finished.filter((row) => row.status === "failed");
  const reasons = counted(failedRows.map((row) => messageShape(row.error || "(no reason saved)")), 8);
  const progressAfter = (student: string, ts: number, types: string[]) =>
    events.some((row) => row.student === student && row.ts > ts && types.includes(row.type));
  const lastPer = (list: Row[]) => {
    const map = new Map<string, Row>();
    for (const row of list) map.set(row.student, row);
    return [...map.values()];
  };
  const abandoned = lastPer(questionEvents).filter(
    (row) => now - row.ts > STALE && !progressAfter(row.student, row.ts, ["apply_answered", "apply_approved", "apply_submitted", "apply_failed", "apply_screenshot"]),
  );
  const noReply = lastPer(screenshots).filter(
    (row) => now - row.ts > STALE && !progressAfter(row.student, row.ts, ["apply_approved", "apply_submitted", "apply_failed"]),
  );
  const previewStuck = current.applications.filter((row) => (row.status === "awaiting_confirm" || row.status === "cancelled") && now - row.at > STALE);

  // Errors
  const logs = of(events, "log");
  const shaped = counted(logs.map((row) => messageShape(row.error)), 25).map(({ key, count }) => ({ message: key, category: errorCategory(key), count }));
  const categories = counted(logs.map((row) => errorCategory(row.error)), 10).map(({ key, count }) => ({ category: key, count }));
  const people = of(events, "people").filter((row) => !["found", "none", "limit", "ok"].includes(row.outcome));
  const turns = of(events, "turn");
  const problemTurns = turns.filter((row) => row.outcome === "problem" || row.outcome === "crash");

  // Daily
  const daily: Report["daily"] = [];
  for (let day = 0; day < days; day += 1) daily.push({ day: lagosDay(from + (day + 1) * DAY), searches: 0, applications: 0, submitted: 0 });
  const index = new Map(daily.map((row, at) => [row.day, at]));
  const bump = (ms: number, key: "searches" | "applications" | "submitted") => {
    const at = index.get(lagosDay(ms));
    if (at !== undefined) daily[at]![key] += 1;
  };
  for (const row of current.searches) bump(row.at, "searches");
  for (const row of zeroEvents) bump(row.ts, "searches");
  for (const row of current.applications) bump(row.at, "applications");
  for (const row of finished) if (row.status === "submitted") bump(row.updated, "submitted");

  // Problems, ranked by students affected
  const problems: Report["problems"] = [];
  const studentsOf = (list: Array<{ student: string }>) => new Set(list.map((row) => row.student).filter(Boolean)).size;
  if (zeroEvents.length > 0) {
    const top = counted(zeroEvents.map((row) => row.source || "no_match"), 1)[0];
    problems.push({
      title: "Searches return nothing",
      students: studentsOf(zeroEvents),
      detail: `${zeroEvents.length} of ${head.searches} searches found no jobs (${head.zeroPct}%). Most common: ${zeroReasonLabel(top?.key ?? "no_match")}.`,
    });
  }
  const worstAts = [...ats.entries()].filter(([, entry]) => entry.failed > 0).sort((a, b) => b[1].failed - a[1].failed)[0];
  if (worstAts) {
    const list = failedRows.filter((row) => row.ats === worstAts[0]);
    problems.push({
      title: `Applications failing on ${worstAts[0]}`,
      students: studentsOf(list),
      detail: `${worstAts[1].failed} of ${worstAts[1].total} failed. Top reason: ${messageShape(list[0]?.error || "(none saved)").slice(0, 90)}`,
    });
  }
  if (failedRows.length > 0 && reasons[0]) {
    const list = failedRows.filter((row) => messageShape(row.error || "(no reason saved)") === reasons[0]!.key);
    problems.push({ title: "Most common apply failure", students: studentsOf(list), detail: `${reasons[0].count}× “${reasons[0].key.slice(0, 90)}”` });
  }
  if (noReply.length > 0) problems.push({ title: "Students go quiet after the screenshot", students: noReply.length, detail: `${noReply.length} filled forms were never approved or cancelled.` });
  if (abandoned.length > 0) problems.push({ title: "Students quit during questions", students: abandoned.length, detail: `${abandoned.length} stopped answering application questions.` });
  if (previewStuck.length > 0) problems.push({ title: "Previews never confirmed", students: studentsOf(previewStuck), detail: `${previewStuck.length} application previews were left or cancelled.` });
  if (people.length > 0) {
    const top = counted(people.map((row) => row.outcome), 1)[0];
    problems.push({ title: "Recruiter search failing", students: studentsOf(people), detail: `${people.length} failed lookups, mostly “${top?.key}”.` });
  }
  if (problemTurns.length > 0) {
    const top = counted(problemTurns.map((row) => row.error || row.outcome), 1)[0];
    problems.push({
      title: "Bot replies with an error",
      students: studentsOf(problemTurns),
      detail: `${problemTurns.length} turns ended badly. Most common: “${(top?.key ?? "").slice(0, 80)}”`,
    });
  }
  const unhealthy = [...sources.entries()].filter(([, entry]) => entry.errors + entry.timeouts + entry.blocked > entry.ok).sort((a, b) => b[1].errors + b[1].timeouts - (a[1].errors + a[1].timeouts));
  if (unhealthy[0]) {
    const [name, entry] = unhealthy[0];
    problems.push({ title: `Job source down: ${name}`, students: 0, detail: `${entry.errors} errors, ${entry.timeouts} timeouts, ${entry.blocked} blocked vs ${entry.ok} OK.` });
  }
  problems.sort((a, b) => b.students - a.students);

  const tracking = rows.trackingSince ?? now;
  return {
    generatedAt: new Date(now).toISOString(),
    days,
    from: new Date(from).toISOString(),
    to: new Date(now).toISOString(),
    trackingSince: new Date(tracking).toISOString(),
    historySince: rows.historySince ? new Date(rows.historySince).toISOString() : null,
    kpis: {
      searches: { value: head.searches, previous: before.searches, change: change(head.searches, before.searches) },
      students: { value: head.students, previous: before.students, change: change(head.students, before.students) },
      zeroResultPct: { value: head.zeroPct, previous: before.zeroPct, change: change(head.zeroPct, before.zeroPct, true) },
      applicationsStarted: { value: head.started, previous: before.started, change: change(head.started, before.started) },
      submitted: { value: head.submitted, previous: before.submitted, change: change(head.submitted, before.submitted) },
      successRatePct: { value: head.successPct, previous: before.successPct, change: change(head.successPct, before.successPct, true) },
    },
    searches: {
      total: head.searches,
      uniqueStudents: searchStudents.size,
      zeroResults: zeroEvents.length,
      zeroResultPct: head.zeroPct,
      noPickPct: pct(ignored, current.searches.length),
      outcomes: { picked, ignored, zero: zeroEvents.length },
      zeroReasons: counted(zeroEvents.map((row) => row.source || "no_match"), 6).map(({ key, count }) => ({ reason: zeroReasonLabel(key), count })),
      topQueries: counted(queries, 10).map(({ key, count }) => ({ text: key, count })),
      sources: [...sources.entries()]
        .map(([source, entry]) => ({ source, ...entry }))
        .sort((a, b) => b.ok + b.errors + b.timeouts + b.empty + b.blocked - (a.ok + a.errors + a.timeouts + a.empty + a.blocked))
        .slice(0, 12),
      avgLatencyMs: timed.length > 0 ? Math.round(timed.reduce((sum, row) => sum + (row.ms ?? 0), 0) / timed.length) : null,
    },
    applications: {
      started: head.started,
      questionsAsked: questionEvents.length,
      answered,
      screenshotSent: screenshots.length,
      approved: approvals.length,
      submitted: head.submitted,
      failed: head.failed,
      funnel,
      byAts: [...ats.entries()].map(([name, entry]) => ({ ats: name, ...entry })).sort((a, b) => b.failed - a.failed || b.total - a.total).slice(0, 10),
      failureReasons: reasons.map(({ key, count }) => ({ reason: key, count })),
      dropOff: { abandonedAfterQuestions: abandoned.length, screenshotNoReply: noReply.length, submitFailed: head.failed, previewNotConfirmed: previewStuck.length },
    },
    errors: {
      top: shaped,
      byCategory: categories,
      peopleSearch: counted(people.map((row) => row.outcome), 8).map(({ key, count }) => ({ code: key, count })),
      turnProblems: turns.filter((row) => row.outcome === "problem").length,
      turnCrashes: turns.filter((row) => row.outcome === "crash").length,
    },
    daily,
    outcomes: turns
      .slice(-30)
      .reverse()
      .map((row) => ({ at: new Date(row.ts).toISOString(), student: row.student.slice(0, 8), intent: row.source, outcome: row.outcome, error: row.error.slice(0, 80) })),
    problems: problems.filter((problem) => problem.students > 0 || problem.title.startsWith("Job source")).slice(0, 3),
    availability: {
      historical: ["Successful searches and their results", "Which searches led to an application", "Applications (previewed, submitted, failed) by ATS", "Failure reasons saved on failed applications"],
      fromTrackingOnly: [
        "Zero-result searches and why",
        "Search latency and job-source health",
        "Applications started, questions asked, screenshots sent, approvals",
        "Drop-off after questions or screenshots",
        "Warnings and errors (people search, TinyFish, Exa, LLM)",
        "Per-turn conversation outcomes",
      ],
    },
  };
}

function zeroReasonLabel(key: string): string {
  return (
    {
      no_match: "no listing matched",
      catalog_empty: "job catalog was empty",
      no_apply_link: "matches had no apply link",
      too_old: "matches were too old",
    } as Record<string, string>
  )[key] ?? key;
}
