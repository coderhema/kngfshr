/** Self-contained admin dashboard: inline SVG and CSS bars, no scripts, no external requests except fonts. */
import type { Report } from "./report.js";

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function lagos(iso: string, withTime = false): string {
  const date = new Date(Date.parse(iso) + 3_600_000);
  const day = date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  if (!withTime) return day;
  const time = date.toISOString().slice(11, 16);
  return `${day}, ${time} WAT`;
}

function shortDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

function empty(report: Report): string {
  return `<p class="empty">No data yet — tracking started ${esc(lagos(report.trackingSince))}</p>`;
}

function card(title: string, caption: string, body: string, wide = false): string {
  return `<section class="card${wide ? " wide" : ""}"><h2>${esc(title)}</h2><p class="cap">${esc(caption)}</p>${body}</section>`;
}

function kpi(label: string, value: string, delta: string, goodWhenUp: boolean): string {
  const up = delta.startsWith("+") && !/^\+0(?:%| pts)/.test(delta);
  const down = delta.startsWith("-");
  const tone = up || down ? ((up ? goodWhenUp : !goodWhenUp) ? "good" : "bad") : "flat";
  const arrow = up ? "▲" : down ? "▼" : "•";
  return `<div class="kpi"><span class="k-label">${esc(label)}</span><strong>${esc(value)}</strong><span class="delta ${tone}">${arrow} ${esc(delta)} <em>vs prev</em></span></div>`;
}

function areaChart(report: Report): string {
  const rows = report.daily;
  const max = Math.max(1, ...rows.map((row) => Math.max(row.searches, row.applications)));
  if (rows.every((row) => row.searches === 0 && row.applications === 0)) return empty(report);
  const w = 600;
  const h = 200;
  const pad = { l: 28, r: 8, t: 10, b: 24 };
  const x = (i: number) => pad.l + (rows.length === 1 ? 0 : (i / (rows.length - 1)) * (w - pad.l - pad.r));
  const y = (v: number) => h - pad.b - (v / max) * (h - pad.t - pad.b);
  const line = (key: "searches" | "applications") => rows.map((row, i) => `${x(i).toFixed(1)},${y(row[key]).toFixed(1)}`).join(" ");
  const area = (key: "searches" | "applications") => `${x(0).toFixed(1)},${y(0)} ${line(key)} ${x(rows.length - 1).toFixed(1)},${y(0)}`;
  const ticks = [0, Math.floor((rows.length - 1) / 2), rows.length - 1].filter((v, i, all) => all.indexOf(v) === i);
  return `<svg viewBox="0 0 ${w} ${h}" class="chart" role="img" aria-label="Daily searches and applications">
  <line x1="${pad.l}" y1="${y(0)}" x2="${w - pad.r}" y2="${y(0)}" class="axis"/>
  <line x1="${pad.l}" y1="${y(max)}" x2="${w - pad.r}" y2="${y(max)}" class="grid"/>
  <text x="${pad.l - 4}" y="${y(max) + 4}" class="tick" text-anchor="end">${max}</text>
  <text x="${pad.l - 4}" y="${y(0) + 4}" class="tick" text-anchor="end">0</text>
  <polygon points="${area("searches")}" class="fill-a"/><polyline points="${line("searches")}" class="line-a"/>
  <polygon points="${area("applications")}" class="fill-b"/><polyline points="${line("applications")}" class="line-b"/>
  ${ticks.map((i) => `<text x="${x(i)}" y="${h - 6}" class="tick" text-anchor="${i === 0 ? "start" : i === rows.length - 1 ? "end" : "middle"}">${esc(shortDay(rows[i]!.day))}</text>`).join("")}
</svg>
<div class="legend"><span><i class="sw a"></i>Searches</span><span><i class="sw b"></i>Applications</span></div>`;
}

function bars(rows: Array<{ label: string; value: number; note?: string }>, report: Report, tone = "bad"): string {
  if (rows.length === 0 || rows.every((row) => row.value === 0)) return empty(report);
  const max = Math.max(1, ...rows.map((row) => row.value));
  return `<div class="bars">${rows
    .map(
      (row) => `<div class="bar-row"><div class="bar-label" title="${esc(row.label)}">${esc(row.label)}</div><div class="bar-track"><div class="bar ${tone}" style="width:${Math.max(2, (row.value / max) * 100).toFixed(1)}%"></div></div><div class="bar-val">${esc(row.value)}${row.note ? ` <small>${esc(row.note)}</small>` : ""}</div></div>`,
    )
    .join("")}</div>`;
}

function funnel(report: Report): string {
  const steps = report.applications.funnel;
  if (steps.every((step) => step.count === 0)) return empty(report);
  const max = Math.max(1, ...steps.map((step) => step.count));
  return `<div class="funnel">${steps
    .map(
      (step, i) => `${i > 0 ? `<div class="drop">${step.dropPct === null ? "—" : `▼ ${step.dropPct}% drop`}</div>` : ""}<div class="f-row"><div class="f-bar" style="width:${Math.max(4, (step.count / max) * 100).toFixed(1)}%"><span>${esc(step.step)}</span></div><b>${step.count}</b></div>`,
    )
    .join("")}</div>`;
}

function outreachFunnel(report: Report): string {
  const o = report.outreach;
  if (!o) return empty(report);
  const steps = [
    { step: "Drafted", count: o.drafted },
    { step: "Sent", count: o.sent },
    { step: "Replied", count: o.replied },
  ];
  if (steps.every((step) => step.count === 0)) return empty(report);
  const max = Math.max(1, ...steps.map((step) => step.count));
  return `<div class="funnel">${steps
    .map((step) => `<div class="f-row"><div class="f-bar" style="width:${Math.max(4, (step.count / max) * 100).toFixed(1)}%"><span>${esc(step.step)}</span></div><b>${step.count}</b></div>`)
    .join("")}</div><p><small>Gmail connected: ${o.connected}. Follow-ups sent: ${o.followup}.</small></p>`;
}

function sourceHealth(report: Report): string {
  const rows = report.searches.sources;
  if (rows.length === 0) return empty(report);
  const max = Math.max(1, ...rows.map((row) => row.ok + row.empty + row.errors + row.timeouts + row.blocked));
  const seg = (value: number, cls: string, label: string) =>
    value > 0 ? `<div class="seg ${cls}" style="width:${((value / max) * 100).toFixed(1)}%" title="${label}: ${value}"></div>` : "";
  return `<div class="bars">${rows
    .map(
      (row) => `<div class="bar-row"><div class="bar-label" title="${esc(row.source)}">${esc(row.source)}</div><div class="bar-track stack">${seg(row.ok, "ok", "OK")}${seg(row.empty, "emp", "Empty")}${seg(row.timeouts, "to", "Timeout")}${seg(row.blocked, "blk", "Blocked")}${seg(row.errors, "err", "Error")}</div><div class="bar-val">${row.hits}<small> hits</small></div></div>`,
    )
    .join("")}</div><div class="legend"><span><i class="sw ok"></i>OK</span><span><i class="sw emp"></i>Empty</span><span><i class="sw to"></i>Timeout</span><span><i class="sw blk"></i>Blocked</span><span><i class="sw err"></i>Error</span></div>`;
}

function donut(report: Report): string {
  const { picked, ignored, zero } = report.searches.outcomes;
  const total = picked + ignored + zero;
  if (total === 0) return empty(report);
  const r = 60;
  const c = 2 * Math.PI * r;
  let offset = 0;
  const parts = [
    { value: picked, cls: "d-pick", label: "Picked a job" },
    { value: ignored, cls: "d-ign", label: "Picked nothing" },
    { value: zero, cls: "d-zero", label: "Zero results" },
  ];
  const arcs = parts
    .filter((part) => part.value > 0)
    .map((part) => {
      const length = (part.value / total) * c;
      const arc = `<circle r="${r}" cx="80" cy="80" class="${part.cls}" stroke-dasharray="${length.toFixed(2)} ${(c - length).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"/>`;
      offset += length;
      return arc;
    })
    .join("");
  return `<div class="donut-wrap"><svg viewBox="0 0 160 160" class="donut" role="img" aria-label="Search outcomes"><g transform="rotate(-90 80 80)">${arcs}</g><text x="80" y="78" text-anchor="middle" class="d-total">${total}</text><text x="80" y="96" text-anchor="middle" class="tick">searches</text></svg>
<ul class="d-legend">${parts.map((part) => `<li><i class="sw ${part.cls}"></i>${part.label}<b>${part.value} <small>(${Math.round((part.value / total) * 100)}%)</small></b></li>`).join("")}</ul></div>`;
}

function table(headers: string[], rows: string[][], report: Report): string {
  if (rows.length === 0) return empty(report);
  return `<div class="tbl"><table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div>`;
}

export function renderReportHtml(report: Report, token: string): string {
  const k = report.kpis;
  const link = (days: number) =>
    `<a href="/admin/report?token=${encodeURIComponent(token)}&amp;days=${days}" class="${report.days === days ? "on" : ""}">${days} days</a>`;
  const jsonLink = `/admin/report.json?token=${encodeURIComponent(token)}&amp;days=${report.days}`;
  const problems =
    report.problems.length === 0
      ? `<p class="empty">Nothing stands out yet. Tracking started ${esc(lagos(report.trackingSince))}.</p>`
      : `<ol class="problems">${report.problems
          .map((p) => `<li><div><strong>${esc(p.title)}</strong><p>${esc(p.detail)}</p></div><span class="pill">${p.students} student${p.students === 1 ? "" : "s"}</span></li>`)
          .join("")}</ol>`;
  const a = report.applications;
  const s = report.searches;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="color-scheme" content="light dark"><title>kngfshr · report</title>
<style>
:root{--ink:#000;--canvas:#fff;--panel:#f1f1f1;--line:#e2e2e2;--muted:#595959;--indigo:#4d49fc;--lime:#e4ff97;--lilac:#c4baff;--blush:#ffc9c1;--aqua:#c7f8fb;--teal:#33dfdf;--mustard:#b98e01;--bad:#e5484d;--good:#1f9d55}
@media (prefers-color-scheme:dark){:root{--ink:#f2f2f2;--canvas:#0d0d10;--panel:#17171c;--line:#2a2a31;--muted:#a3a3ad;--indigo:#8582ff;--bad:#ff6b6f;--good:#4cd38a}}
*{box-sizing:border-box}body{margin:0;background:var(--canvas);color:var(--ink);font:15px/1.45 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:1100px;margin:0 auto;padding:20px 16px 48px}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:end;justify-content:space-between;margin-bottom:16px}
h1{font-size:26px;margin:0;letter-spacing:-.02em}.sub{color:var(--muted);font:12px "JetBrains Mono",ui-monospace,monospace;margin-top:4px}
.range{display:flex;gap:6px}.range a{font:12px "JetBrains Mono",ui-monospace,monospace;padding:7px 12px;border:1px solid var(--line);border-radius:999px;color:var(--ink);text-decoration:none}
.range a.on{background:var(--indigo);border-color:var(--indigo);color:#fff}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:12px}
.kpi{background:var(--panel);border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:4px}
.k-label{font:11px "JetBrains Mono",ui-monospace,monospace;text-transform:uppercase;color:var(--muted);letter-spacing:.04em}
.kpi strong{font-size:28px;letter-spacing:-.02em}.delta{font-size:12px}.delta em{color:var(--muted);font-style:normal}
.good{color:var(--good)}.bad{color:var(--bad)}.flat{color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px}
.card{background:var(--panel);border-radius:16px;padding:16px;min-width:0}.card.wide{grid-column:1/-1}
.card h2{font-size:16px;margin:0}.cap{color:var(--muted);font-size:13px;margin:4px 0 12px}
.alert{background:var(--blush);color:#000;border-radius:16px;padding:16px;margin-bottom:12px}
@media (prefers-color-scheme:dark){.alert{background:#3a1d1d;color:var(--ink)}}
.alert h2{margin:0 0 8px;font-size:16px}.problems{margin:0;padding-left:20px}.problems li{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid rgba(0,0,0,.08)}
.problems li:first-child{border-top:0}.problems p{margin:2px 0 0;font-size:13px;opacity:.8}
.pill{white-space:nowrap;align-self:start;background:var(--ink);color:var(--canvas);border-radius:999px;font:12px "JetBrains Mono",ui-monospace,monospace;padding:3px 9px}
.chart{width:100%;height:auto}.axis{stroke:var(--muted);stroke-width:1}.grid line,.grid{stroke:var(--line)}
svg .grid{stroke:var(--line);stroke-dasharray:3 3}.tick{fill:var(--muted);font:10px "JetBrains Mono",ui-monospace,monospace}
.fill-a{fill:var(--indigo);opacity:.15}.line-a{fill:none;stroke:var(--indigo);stroke-width:2.5}
.fill-b{fill:var(--teal);opacity:.2}.line-b{fill:none;stroke:var(--teal);stroke-width:2.5}
.legend{display:flex;flex-wrap:wrap;gap:12px;font-size:12px;color:var(--muted);margin-top:8px}
.sw{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
.sw.a{background:var(--indigo)}.sw.b{background:var(--teal)}
.bars{display:flex;flex-direction:column;gap:8px}.bar-row{display:grid;grid-template-columns:minmax(80px,38%) 1fr auto;gap:8px;align-items:center;font-size:13px}
.bar-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bar-track{background:var(--line);border-radius:6px;height:14px;overflow:hidden;display:flex}
.bar{height:100%;border-radius:6px}.bar.bad{background:var(--bad)}.bar.info{background:var(--indigo)}.bar-val{font:12px "JetBrains Mono",ui-monospace,monospace;min-width:28px;text-align:right}
.bar-val small{color:var(--muted)}
.seg{height:100%}.seg.ok,.sw.ok{background:var(--good)}.seg.emp,.sw.emp{background:var(--lilac)}.seg.to,.sw.to{background:var(--mustard)}.seg.blk,.sw.blk{background:#999}.seg.err,.sw.err{background:var(--bad)}
.funnel{display:flex;flex-direction:column}.f-row{display:flex;align-items:center;gap:8px}
.f-bar{background:linear-gradient(90deg,var(--indigo),var(--lilac));color:#fff;border-radius:8px;padding:8px 10px;min-height:34px;white-space:nowrap;font-size:13px;overflow:visible}
.f-bar span{text-shadow:0 1px 2px rgba(0,0,0,.35)}.f-row b{font:13px "JetBrains Mono",ui-monospace,monospace}
.drop{font:11px "JetBrains Mono",ui-monospace,monospace;color:var(--bad);padding:3px 0 3px 12px}
.donut-wrap{display:flex;gap:16px;align-items:center;flex-wrap:wrap}.donut{width:150px;height:150px}
.donut circle{fill:none;stroke-width:22}.d-pick{stroke:var(--good)}.d-ign{stroke:var(--mustard)}.d-zero{stroke:var(--bad)}
.sw.d-pick{background:var(--good)}.sw.d-ign{background:var(--mustard)}.sw.d-zero{background:var(--bad)}
.d-total{fill:var(--ink);font-size:24px;font-weight:700}.d-legend{list-style:none;margin:0;padding:0;font-size:13px;flex:1;min-width:160px}
.d-legend li{display:flex;align-items:center;padding:4px 0}.d-legend b{margin-left:auto;font-weight:600}.d-legend small{color:var(--muted);font-weight:400}
.tbl{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:6px 8px;border-top:1px solid var(--line);vertical-align:top}
th{font:11px "JetBrains Mono",ui-monospace,monospace;color:var(--muted);text-transform:uppercase;border-top:0}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;font-size:13px}.stats div{background:var(--canvas);border-radius:10px;padding:8px 10px}
.stats b{display:block;font-size:18px}.empty{color:var(--muted);font-size:13px;padding:16px;border:1px dashed var(--line);border-radius:10px;text-align:center;margin:0}
footer{margin-top:18px;color:var(--muted);font-size:12px}footer a{color:var(--indigo)}
@media (max-width:520px){.kpi strong{font-size:22px}.grid{grid-template-columns:1fr}.bar-row{grid-template-columns:minmax(70px,40%) 1fr auto}}
</style></head><body><div class="wrap">
<header><div><h1>Student diagnostics</h1><div class="sub">${esc(lagos(report.from))} – ${esc(lagos(report.to, true))} · tracking since ${esc(lagos(report.trackingSince))}</div></div>
<nav class="range">${link(7)}${link(14)}${link(30)}</nav></header>
<section class="kpis">
${kpi("Searches", String(k.searches.value), k.searches.change, true)}
${kpi("Students", String(k.students.value), k.students.change, true)}
${kpi("Zero-result", `${k.zeroResultPct.value}%`, k.zeroResultPct.change, false)}
${kpi("Apps started", String(k.applicationsStarted.value), k.applicationsStarted.change, true)}
${kpi("Submitted", String(k.submitted.value), k.submitted.change, true)}
${kpi("Success rate", `${k.successRatePct.value}%`, k.successRatePct.change, true)}
</section>
<section class="alert"><h2>Biggest problems right now</h2>${problems}</section>
<div class="grid">
${card("Daily activity", "Searches and applications per day (WAT). A gap between the lines means students search but don't apply.", areaChart(report), true)}
${card("Application funnel", "How far applications get. The red number is the share lost at each step.", funnel(report))}
${card("Outreach funnel", "Founder and recruiter emails students drafted, sent from their Gmail, and got replies to.", outreachFunnel(report))}
${card("Search outcomes", "Did a search lead to an application? Red is searches that found nothing.", donut(report))}
${card("Failures by ATS / site", "Failed applications per application system; the note shows failed of total.", bars(a.byAts.filter((row) => row.failed > 0).map((row) => ({ label: row.ats, value: row.failed, note: `/${row.total}` })), report))}
${card("Top failure reasons", "Why submits failed, grouped by similar message.", bars(a.failureReasons.map((row) => ({ label: row.reason, value: row.count })), report))}
${card("Job source health", "Each job source's visits: green worked, red broke. Hits = listings returned.", sourceHealth(report))}
${card("Why searches find nothing", "Reasons behind zero-result searches.", bars(s.zeroReasons.map((row) => ({ label: row.reason, value: row.count })), report))}
${card("Top searches", "What students look for most (role · location).", bars(s.topQueries.map((row) => ({ label: row.text, value: row.count })), report, "info"))}
${card("Drop-off points", "Where students stop mid-application (idle for more than an hour).", `<div class="stats"><div><b>${a.dropOff.abandonedAfterQuestions}</b>quit during questions</div><div><b>${a.dropOff.screenshotNoReply}</b>no reply after screenshot</div><div><b>${a.dropOff.previewNotConfirmed}</b>preview not confirmed</div><div><b>${a.dropOff.submitFailed}</b>submit failed</div><div><b>${s.noPickPct}%</b>searches with no pick</div><div><b>${s.avgLatencyMs === null ? "—" : `${(s.avgLatencyMs / 1000).toFixed(1)}s`}</b>avg search time</div></div>`)}
${card("Errors by area", "Warnings and errors logged by each part of the system.", bars(report.errors.byCategory.map((row) => ({ label: row.category, value: row.count })), report))}
${card("Recruiter search (Context.dev, Exa fallback)", "Failed recruiter lookups by error code.", bars(report.errors.contextDev.map((row) => ({ label: row.code, value: row.count })), report))}
${card("Top error messages", "Most frequent warnings and errors, numbers and ids removed.", table(["Count", "Area", "Message"], report.errors.top.map((row) => [String(row.count), row.category, row.message]), report), true)}
${card("Last 30 conversations", `Anonymized outcome of each turn. ${report.errors.turnProblems} problem replies, ${report.errors.turnCrashes} crashes this period.`, table(["When (WAT)", "Student", "Intent", "Outcome", "Bot error reply"], report.outcomes.map((row) => [lagos(row.at, true), row.student, row.intent, row.outcome, row.error]), report), true)}
</div>
<footer>Historical data: ${esc(report.availability.historical.join("; "))}. Tracked only since ${esc(lagos(report.trackingSince))}: ${esc(report.availability.fromTrackingOnly.join("; "))}. Raw data: <a href="${jsonLink}">JSON</a>.</footer>
</div></body></html>`;
}
