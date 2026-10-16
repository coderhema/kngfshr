import { searchThresholds } from "../harness/runtime-config.js";
import type { CatalogListing } from "../opportunities/types.js";
import { roleRelevance, specificRolePhrase } from "./constraints.js";
import type { SourceVisit } from "./diagnostics.js";
import { isRecentOpening } from "./freshness.js";
import { isJobPosting } from "./search.js";

export interface SearchQuality {
  recent: string;
  valid: string;
  relevant: string;
}

/** Share of the kept rows that are recent, a real posting, and a title match. */
export function searchQuality(listings: readonly CatalogListing[], role: string, now: number): SearchQuality {
  const total = listings.length;
  if (total === 0) {
    return { recent: "0%", valid: "0%", relevant: specificRolePhrase(role) ? "0%" : "n/a" };
  }
  let recent = 0;
  let valid = 0;
  let relevant = 0;
  for (const listing of listings) {
    if (
      isRecentOpening(
        {
          postedAt: listing.postedAt,
          url: listing.url,
          sourceId: listing.sourceId,
          deadlineAt: listing.deadlineAt,
          atsOpen: /^(?:greenhouse|lever|ashby|workable|smartrecruiters|bamboohr|jsonfeed|ats):/.test(listing.sourceId),
        },
        now,
      )
    ) {
      recent += 1;
    }
    if (isJobPosting({ url: listing.url, title: listing.title, snippet: listing.snippet })) valid += 1;
    if (!specificRolePhrase(role) || roleRelevance(listing.title, listing.snippet, role) >= searchThresholds().relevanceCutoff) relevant += 1;
  }
  return {
    recent: percent(recent, total),
    valid: percent(valid, total),
    relevant: specificRolePhrase(role) ? percent(relevant, total) : "n/a",
  };
}

/** One line of per-source hit and error counts. Statuses are included for failures. */
export function sourceSummary(visits: readonly SourceVisit[]): string {
  if (visits.length === 0) return "sources: none";
  const grouped = new Map<string, { hits: number; errors: number; statuses: string[] }>();
  for (const visit of visits) {
    const row = grouped.get(visit.source) ?? { hits: 0, errors: 0, statuses: [] };
    row.hits += visit.hits;
    const failed = visit.outcome === "error" || visit.outcome === "blocked" || visit.outcome === "timeout" || (visit.status !== null && visit.status >= 400);
    if (failed) {
      row.errors += 1;
      if (visit.status !== null) row.statuses.push(String(visit.status));
    }
    grouped.set(visit.source, row);
  }
  const parts = [...grouped.entries()].map(([source, row]) => {
    const status = row.statuses.length > 0 ? ` status=${row.statuses.slice(0, 4).join(",")}` : "";
    return `${source} hits=${row.hits} err=${row.errors}${status}`;
  });
  return `sources: ${parts.join("; ")}`;
}

export function dropSummary(drops: {
  company: number;
  location: number;
  stage: number;
  relevance: number;
  recency: number;
  link: number;
}): string {
  return `drops: company=${drops.company} location=${drops.location} stage=${drops.stage} relevance=${drops.relevance} recency=${drops.recency} link=${drops.link}`;
}

function percent(count: number, total: number): string {
  return `${Math.round((count / total) * 100)}%`;
}
