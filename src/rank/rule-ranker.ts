import { applyabilityBonus } from "../jobs/apply-wall.js";
import { assertNever } from "../assert-never.js";
import {
  companyMatches,
  programmeMatches,
  roleRelevance,
  specificRolePhrase,
  unaskedTitleIssue,
  type TitleIssue,
} from "../jobs/constraints.js";
import { fresherFirst } from "../sources/posted.js";
import { countryCodeFor, countryName, countryQueryCode, isRemoteWord, placeNamesForCountry } from "../opportunities/places.js";
import { isRecentOpening } from "../jobs/freshness.js";
import { isJobPosting } from "../jobs/search.js";
import type {
  CatalogListing,
  EducationLevel,
  OpportunityQuery,
  OpportunityRanker,
  RankedHit,
  StudentSignals,
} from "../opportunities/types.js";

const STOP = new Set(["in", "and", "the", "for", "of", "a", "to", "with", "or"]);

/**
 * Deterministic eligibility and ranking. No network and no model call.
 * DecisionRanker uses this as a pre-filter and as the fallback when Microsoft-Decision-1 is off or down.
 */
export class RuleRanker implements OpportunityRanker {
  rank(input: {
    student: StudentSignals;
    listings: readonly CatalogListing[];
    query: OpportunityQuery;
    now: number;
    limit: number;
  }): RankedHit[] {
    const hits: RankedHit[] = [];
    for (const listing of input.listings) {
      const hit = scoreOne(listing, input.student, input.query, input.now);
      if (hit.eligible) hits.push(hit);
    }
    const matched = applyRelevanceCutoff(hits, input.query.role);
    matched.sort(
      (left, right) =>
        right.score - left.score ||
        fresherFirst(left.listing.postedAt, right.listing.postedAt) ||
        left.listing.title.localeCompare(right.listing.title),
    );
    return matched.slice(0, Math.max(0, input.limit));
  }
}

/**
 * Exact and title matches score at least 80. A description-only mention scores under 80.
 * When a real title match exists, drop the description-only padding.
 */
function applyRelevanceCutoff(hits: RankedHit[], role: string): RankedHit[] {
  if (!specificRolePhrase(role) || hits.length === 0) return hits;
  const best = hits.reduce((max, hit) => Math.max(max, hit.score), 0);
  const floor = best >= 80 ? 80 : 40;
  return hits.filter((hit) => hit.score >= floor);
}

function scoreOne(
  listing: CatalogListing,
  student: StudentSignals,
  query: OpportunityQuery,
  now: number,
): RankedHit {
  if (!eligible(listing, student, query, now)) {
    return { listing, score: 0, eligible: false, reasons: [], band: "skip" };
  }
  let fit = 0;
  const relevance = specificRolePhrase(query.role) ? roleRelevance(listing.title, roleBody(listing), query.role) : 0;
  if (student.field && fieldMatches(student.field, listing)) fit += 15;
  fit += overlap(student.skills, `${listing.skills.join(" ")} ${listing.title}`, 12);
  fit += overlap(tokens(student.experience).slice(0, 30), `${listing.title} ${listing.field}`, 8);
  fit += Math.min(10, placeScore(listing, student));
  fit += Math.min(8, educationScore(listing, student.education));
  if (
    student.workAuth === "needs_sponsorship" &&
    (listing.visa === "yes" || listing.international === "yes" || listing.remote === "remote")
  ) {
    fit += 4;
  }
  if (deadlineSoon(listing.deadlineAt, now)) fit += 4;
  const score = relevance * 40 + Math.min(35, fit) + placeBonus(listing, query.location) + applyabilityBonus(listing.url) - titlePenalty(unaskedTitleIssue(listing.title, query.role));
  return {
    listing,
    score,
    eligible: true,
    reasons: reasonsFor(listing, now),
    band: relevance >= 2 || score >= 24 ? "recommend" : "ask",
  };
}

function eligible(
  listing: CatalogListing,
  student: StudentSignals,
  query: OpportunityQuery,
  now: number,
): boolean {
  if (!listing.studentEligible || !listing.active) return false;
  if (listing.deadlineAt !== null && listing.deadlineAt < now) return false;
  if (query.type && listing.type !== query.type) return false;
  if (query.level && listing.educationLevels.length > 0 && !listing.educationLevels.includes(query.level)) {
    return false;
  }
  if (query.country && !countryMatches(listing, query.country)) return false;
  if (query.remoteOnly && listing.remote !== "remote") return false;
  if (blockedByYear(listing, student)) return false;
  if (blockedBySponsorship(listing, student)) return false;
  if (!companyMatches(listing.organisation, listing.title, query.company, listing.url)) return false;
  if (!isRecentOpening(listing, now)) return false;
  if (!isJobPosting({ url: listing.url, title: listing.title, snippet: listing.snippet })) return false;
  if (!programmeMatches(`${listing.title} ${listing.snippet}`, query.programme)) return false;
  if (specificRolePhrase(query.role) && unaskedTitleIssue(listing.title, query.role)) return false;
  if (specificRolePhrase(query.role) && roleRelevance(listing.title, roleBody(listing), query.role) === 0) return false;
  if (!placeMatches(listing, query.location)) return false;
  return true;
}

function titlePenalty(issue: TitleIssue | null): number {
  switch (issue) {
    case null:
      return 0;
    case "language":
      return 60;
    case "support":
      return 50;
    default:
      return assertNever(issue);
  }
}

function roleBody(listing: CatalogListing): string {
  return `${listing.snippet} ${listing.field} ${listing.skills.join(" ")}`;
}

/**
 * A named city must appear on the listing, unless the listing names no city at all and is in
 * that city's country (local boards like Jobberman often omit the city). A country name still
 * allows a remote role with no city.
 */
function placeMatches(listing: CatalogListing, location: string): boolean {
  const place = location.trim().toLowerCase();
  if (!place || isRemoteWord(place)) return true;
  const city = listing.city.trim().toLowerCase();
  if (cityMatches(city, place)) return true;
  const country = countryQueryCode(place);
  if (country) return countryMatches(listing, country);
  const home = countryCodeFor(place);
  return !city && Boolean(home) && listing.country === home;
}

/** Stated city first, then same-country listings with no city, so local jobs lead. */
function placeBonus(listing: CatalogListing, location: string): number {
  const place = location.trim().toLowerCase();
  if (!place || isRemoteWord(place)) return 0;
  if (cityMatches(listing.city.trim().toLowerCase(), place)) return 10;
  const home = countryQueryCode(place) ?? countryCodeFor(place);
  return home && listing.country === home ? 6 : 0;
}

function cityMatches(city: string, place: string): boolean {
  if (!city) return false;
  if (city === place) return true;
  if (place.length >= 3 && city.includes(place)) return true;
  if (city.length >= 3 && place.includes(city)) return true;
  return false;
}

function countryMatches(listing: CatalogListing, country: string): boolean {
  if (!country) return true;
  if (listing.country === country) return true;
  if (countryCodeFor(listing.city) === country) return true;
  const city = listing.city.trim().toLowerCase();
  if (!city) return false;
  return placeNamesForCountry(country).some((name) => name.length >= 3 && (city === name || city.includes(name)));
}

function blockedByYear(listing: CatalogListing, student: StudentSignals): boolean {
  if (!listing.finalYearOnly || student.studyYear === null || student.studyYear >= 3) return false;
  switch (student.education) {
    case "high_school":
    case "diploma":
    case "associate":
    case "ond":
    case "hnd":
    case "bsc":
      return true;
    case "masters":
    case "bootcamp":
    case "fresh_grad":
      return false;
    default: {
      const neverLevel: never = student.education;
      return neverLevel;
    }
  }
}

function blockedBySponsorship(listing: CatalogListing, student: StudentSignals): boolean {
  if (student.workAuth !== "needs_sponsorship") return false;
  if (listing.remote === "remote") return false;
  if (!listing.country || listing.country === student.basedCountry) return false;
  return listing.visa === "no" && listing.international === "no";
}

function placeScore(listing: CatalogListing, student: StudentSignals): number {
  if (listing.country && student.basedCountry && listing.country === student.basedCountry) return 15;
  if (listing.remote === "remote" || listing.remote === "hybrid") {
    return student.wantsRemote === false ? 4 : 12;
  }
  if (listing.visa === "yes" || listing.international === "yes") return 8;
  return 0;
}

function educationScore(listing: CatalogListing, education: EducationLevel): number {
  if (listing.educationLevels.includes(education)) return 10;
  if (listing.educationLevels.length === 0) return 4;
  return 0;
}

function fieldMatches(field: string, listing: CatalogListing): boolean {
  const needle = field.trim().toLowerCase();
  if (!needle) return false;
  return listing.field.toLowerCase() === needle || listing.title.toLowerCase().includes(needle);
}

function deadlineSoon(deadlineAt: number | null, now: number): boolean {
  if (deadlineAt === null) return false;
  const delta = deadlineAt - now;
  return delta >= 0 && delta <= 21 * 24 * 60 * 60 * 1000;
}

function reasonsFor(listing: CatalogListing, now: number): string[] {
  const reasons: string[] = [];
  if (listing.visa === "yes") reasons.push("Visa sponsorship");
  else if (listing.international === "yes") reasons.push("Open to international applicants");
  if (listing.remote === "remote") reasons.push("Remote");
  else if (listing.remote === "hybrid") reasons.push("Hybrid");
  const place = [listing.city, countryName(listing.country)].filter(Boolean).join(", ");
  if (place) reasons.push(place);
  if (listing.type === "internship") reasons.push("Internship");
  else if (listing.type === "opportunity") reasons.push("Student opportunity");
  if (listing.field) reasons.push(listing.field);
  if (deadlineSoon(listing.deadlineAt, now) && listing.deadlineAt !== null) {
    reasons.push(`Deadline ${new Date(listing.deadlineAt).toISOString().slice(0, 10)}`);
  }
  if (listing.educationLevels.length > 3) reasons.push("Students");
  else if (listing.educationLevels.length > 0) reasons.push(listing.educationLevels.join("/"));
  return reasons.slice(0, 3);
}

function overlap(needles: readonly string[], haystack: string, max: number): number {
  const wanted = needles.map((token) => token.toLowerCase()).filter((token) => token.length > 1);
  if (wanted.length === 0) return 0;
  const found = new Set(tokens(haystack));
  let hits = 0;
  for (const token of wanted) {
    if (found.has(token)) hits += 1;
  }
  return Math.round((hits / wanted.length) * max);
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9+]+/)
    .filter((token) => token.length > 1 && !STOP.has(token));
}
