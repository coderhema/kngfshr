import type { JevLog, SearchReport } from "../jobs/diagnostics.js";
import type { TrafficCounts, TrafficSnapshot } from "./traffic.js";

export function dashboardHtml(stats: TrafficSnapshot): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="refresh" content="30">
  <title>kngfshr</title>
  <style>
    :root { color-scheme: light; }
    body { margin: 0; background: #f3efe6; color: #1d1a16; font-family: "Segoe UI", sans-serif; }
    main { max-width: 920px; margin: 0 auto; padding: 2rem 1.25rem 3rem; }
    h1 { font-size: 1.35rem; font-weight: 650; margin: 0; }
    .note { color: #5e584f; margin: 0.4rem 0 1.5rem; line-height: 1.4; }
    h2 { font-size: 0.95rem; font-weight: 650; margin: 1.6rem 0 0.7rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.75rem; }
    .card { background: #fffdf8; border-radius: 18px; padding: 1rem 1.1rem 0.9rem; box-shadow: 0 1px 0 rgba(29, 26, 22, 0.06); }
    .card span { display: block; font-size: 0.75rem; letter-spacing: 0.04em; text-transform: uppercase; color: #6d665c; }
    .card strong { display: block; margin-top: 0.35rem; font-size: 2.7rem; line-height: 1; font-variant-numeric: tabular-nums; font-weight: 650; }
  </style>
</head>
<body>
  <main>
    <h1>kngfshr</h1>
    <p class="note">Counts only. This page refreshes every 30 seconds. Community messages are included in group chats.</p>
    <div class="grid">
      ${card("People", stats.users, "users")}
      ${card("Messages", stats.messages, "messages")}
      ${card("Private chats", stats.dms, "dms")}
      ${card("Group chats", stats.groups, "groups")}
      ${card("Community groups", stats.community, "community")}
    </div>
    <h2>Today</h2>
    <div class="grid">${countCards(stats.today, "today")}</div>
    <h2>Last 7 days</h2>
    <div class="grid">${countCards(stats.week, "week")}</div>
    <h2>Recent searches</h2>
    ${searchTable(stats.searches ?? [])}
    <h2>Routing</h2>
    ${decisionTable(stats.decisions ?? [])}
  </main>
</body>
</html>
`;
}

export function dashboardJson(stats: TrafficSnapshot): string {
  return JSON.stringify({
    users: stats.users,
    messages: stats.messages,
    dms: stats.dms,
    groups: stats.groups,
    community: stats.community,
    today: stats.today,
    week: stats.week,
    searches: stats.searches ?? [],
    decisions: stats.decisions ?? [],
  });
}

/** Totals for the public page. No day buckets, hashes, or identities. */
export function publicStatsJson(stats: TrafficSnapshot): string {
  return JSON.stringify({
    users: whole(stats.users),
    messages: whole(stats.messages),
    dms: whole(stats.dms),
    groups: whole(stats.groups),
    community: whole(stats.community),
  });
}

function whole(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function countCards(counts: TrafficCounts, prefix: string): string {
  return [
    card("Messages", counts.messages, `${prefix}-messages`),
    card("Private chats", counts.dms, `${prefix}-dms`),
    card("Group chats", counts.groups, `${prefix}-groups`),
    card("Community groups", counts.community, `${prefix}-community`),
  ].join("\n");
}

function searchTable(searches: readonly SearchReport[]): string {
  if (searches.length === 0) return `<p class="note">No searches yet.</p>`;
  const rows = searches.slice(0, 20).map((search) => {
    const where = [search.company, search.industry, search.location, search.type].filter(Boolean).join(" · ") || "open";
    const visits = search.visits
      .map((visit) => {
        const status = visit.status === null ? visit.outcome : `${visit.status} ${visit.outcome}`;
        const url = visit.url ? escapeHtml(visit.url) : "no url";
        return `<li>${escapeHtml(visit.source)} · ${status} · hits ${visit.hits} · ${url}</li>`;
      })
      .join("");
    const drops = `company ${search.drops.company}, location ${search.drops.location}, stage ${search.drops.stage}, relevance ${search.drops.relevance}, recency ${search.drops.recency}, link ${search.drops.link}`;
    const stages = (search.stages ?? [])
      .map((stage) => `${escapeHtml(stage.stage)} ${stage.in}→${stage.out}${stage.note ? ` ${escapeHtml(stage.note)}` : ""}`)
      .join("; ");
    const loosened = search.loosened ? `<p>${escapeHtml(search.loosened)}</p>` : "";
    const stageLine = stages ? `<p>${stages}</p>` : "";
    return `<article class="card"><span>${escapeHtml(where)}</span><p>kept ${search.kept}. Dropped ${escapeHtml(drops)}.</p>${loosened}${stageLine}<ul>${visits}</ul></article>`;
  });
  return rows.join("\n");
}

function decisionTable(decisions: readonly JevLog[]): string {
  if (decisions.length === 0) return `<p class="note">No routed messages yet.</p>`;
  return decisions
    .slice(0, 20)
    .map(
      (decision) =>
        `<article class="card"><span>${escapeHtml(decision.action)} · ${decision.confidence}</span><p>${escapeHtml(decision.missing || "none")} · ${escapeHtml(decision.text)}</p></article>`,
    )
    .join("\n");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function card(label: string, value: number, metric: string): string {
  return `<article class="card"><span>${label}</span><strong data-metric="${metric}">${formatCount(value)}</strong></article>`;
}

function formatCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  return Math.floor(value).toLocaleString("en-US");
}
