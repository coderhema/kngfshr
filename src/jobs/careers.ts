import type { OpportunityQuery } from "../opportunities/types.js";
import {
  postingsFromAshby,
  postingsFromGreenhouse,
  postingsFromLever,
  postingsFromSmartRecruiters,
} from "../sources/ats.js";
import type { IngestedPosting } from "../opportunities/types.js";
import type { SourceSpec } from "../sources/types.js";
import type { SearchHit } from "../types.js";
import { listedSources } from "../harness/runtime-config.js";
import { fetchKnownBoard } from "./ats-live.js";
import { fetchAvatureListings, type AvatureReader } from "./avature.js";
import { lookupBoard } from "./board-resolve.js";
import { noteVisit, type VisitOutcome } from "./diagnostics.js";
import { avatureBoard, boardSlugFor, officialSearchHosts } from "./employers.js";
import type { JobSearchRequest } from "./search.js";
import { buildStudentSearch } from "./search.js";
import { stageLabel } from "./slots.js";

/** Job boards searched in parallel with the employer's own board. Google Jobs is a separate query below. */
const AGGREGATOR_HOSTS = ["linkedin.com", "indeed.com", "glassdoor.com", "wellfound.com"] as const;

/**
 * Every TinyFish search for one ask, in start order.
 * The company's own careers host is first when we know it, so that call is the one that begins.
 * Aggregators follow the plain student query. A company-named ask still carries the role and stage.
 */
export function liveSearchRequests(query: OpportunityQuery): JobSearchRequest[] {
  const requests: JobSearchRequest[] = [];
  const official = officialCareersRequest(query);
  if (official) requests.push(official);
  if (query.company.trim()) requests.push(careersRequest(query));
  const student = buildStudentSearch(query);
  requests.push(student);
  for (const host of AGGREGATOR_HOSTS) {
    requests.push({
      ...student,
      includeDomains: [host],
      purpose: `Openings on ${host} for "${student.query}". One specific posting per result. Prefer the employer's own apply link.`.slice(
        0,
        2000,
      ),
    });
  }
  requests.push({
    ...student,
    purpose: `Google Jobs style results for "${student.query}". One specific open role per result. Prefer the employer's own apply link.`.slice(
      0,
      2000,
    ),
  });
  for (const host of listedSources()) {
    requests.push({
      ...student,
      includeDomains: [host],
      purpose: `Openings on ${host} for "${student.query}". One specific posting per result. Prefer the employer's own apply link.`.slice(0, 2000),
    });
  }
  return requests;
}

/** Same fan-out the student pipeline runs. Smoke search prints each of these calls. */
export function worldwideRequests(query: OpportunityQuery): JobSearchRequest[] {
  return liveSearchRequests(query);
}

export async function fetchOpenBoards(
  company: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  context?: { query?: OpportunityQuery | null; reader?: AvatureReader | null },
): Promise<SearchHit[]> {
  const known = lookupBoard(company);
  const hits: SearchHit[] = [];
  if (known && (known.kind !== "custom" || known.endpoint)) {
    hits.push(...(await fetchKnownBoard(known, fetchImpl, context?.query ?? null, context?.reader ?? null)));
  }
  const slug = known ? "" : boardSlugFor(company);
  if (slug) {
    const spec = boardSpec(company, slug);
    const loaded = await Promise.all([
      readBoard(fetchImpl, `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`, (body) =>
        postingsFromGreenhouse(spec, body),
      ),
      readBoard(fetchImpl, `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`, (body) =>
        postingsFromLever(spec, body),
      ),
      readBoard(fetchImpl, `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`, (body) =>
        postingsFromAshby(spec, body),
      ),
      readBoard(fetchImpl, `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings?limit=100`, (body) =>
        postingsFromSmartRecruiters(spec, body),
      ),
    ]);
    for (const batch of loaded) {
      for (const posting of batch) hits.push(hitFromPosting(posting));
    }
  }
  const avature = known?.kind === "avature" ? null : avatureBoard(company);
  if (avature) {
    const listed = await fetchAvatureListings({
      searchUrl: avature.searchUrl,
      organisation: company.trim() || "Bloomberg",
      query: context?.query ?? null,
      fetchImpl,
      reader: context?.reader ?? null,
    });
    hits.push(...listed);
  }
  return hits;
}

/** A search restricted to the company's own careers hosts. Null when the company has no known host. */
export function officialCareersRequest(query: OpportunityQuery): JobSearchRequest | null {
  const hosts = officialSearchHosts(query.company);
  if (hosts.length === 0) return null;
  const place = query.remoteOnly ? "" : query.location.trim();
  const kind = kindWord(query);
  const text = [query.company.trim(), query.role.trim(), kind, place]
    .filter(Boolean)
    .join(" ")
    .slice(0, 2000);
  const purpose = `Official ${query.company.trim()} careers pages only. One specific open role per result. ${
    place ? `The place ${place} is required.` : "Search worldwide. Do not assume a country."
  }`.slice(0, 2000);
  const countryCode = query.remoteOnly ? undefined : (query.country ?? undefined);
  const request: JobSearchRequest = { query: text, purpose, includeDomains: [...hosts] };
  return countryCode ? { ...request, countryCode } : request;
}

function careersRequest(query: OpportunityQuery): JobSearchRequest {
  const place = query.remoteOnly ? "" : query.location.trim();
  const kind = kindWord(query) || "internship";
  const text = `${query.company.trim()} careers ${kind} site ${place}`.replace(/\s+/g, " ").trim().slice(0, 2000);
  const purpose = `Find the official careers site and ATS board for ${query.company.trim()}. One specific open role per result. ${
    place ? `Keep ${place}.` : "Search worldwide."
  }`.slice(0, 2000);
  const countryCode = query.remoteOnly ? undefined : (query.country ?? undefined);
  return countryCode ? { query: text, purpose, countryCode } : { query: text, purpose };
}

function kindWord(query: OpportunityQuery): string {
  if (query.stage) return stageLabel(query.stage);
  switch (query.type) {
    case "internship":
      return "internship";
    case "job":
      return "job";
    case "opportunity":
      return "graduate scheme";
    case null:
      return "";
    default: {
      const neverType: never = query.type;
      return neverType;
    }
  }
}

function boardSpec(company: string, slug: string): SourceSpec {
  return {
    id: `boards:${slug}`,
    adapter: "greenhouse",
    organisation: company.trim(),
    board: slug,
    url: "",
    audienceHint: "general",
    query: "",
    country: "",
  };
}

async function readBoard(
  fetchImpl: typeof fetch,
  url: string,
  parse: (body: unknown) => IngestedPosting[] | null,
): Promise<IngestedPosting[]> {
  const source = boardSource(url);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "kngfshr/0.1" },
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) {
      noteVisit({ source, url, status: response.status, outcome: blockedStatus(response.status) ? "blocked" : "empty", hits: 0 });
      return [];
    }
    const parsed = parse(await response.json()) ?? [];
    noteVisit({ source, url, status: response.status, outcome: parsed.length > 0 ? "ok" : "empty", hits: parsed.length });
    return parsed;
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const outcome: VisitOutcome = name === "TimeoutError" || name === "AbortError" ? "timeout" : "error";
    noteVisit({ source, url, status: null, outcome, hits: 0 });
    return [];
  }
}

function blockedStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 429 || status === 503;
}

function boardSource(url: string): string {
  if (url.includes("greenhouse.io")) return "greenhouse";
  if (url.includes("lever.co")) return "lever";
  if (url.includes("ashbyhq.com")) return "ashby";
  if (url.includes("smartrecruiters.com")) return "smartrecruiters";
  return "board";
}

function hitFromPosting(posting: IngestedPosting): SearchHit {
  const updated = posting.postedAt;
  return {
    title: posting.title,
    siteName: posting.organisation,
    url: posting.url,
    snippet: [posting.locationText, posting.workplace, posting.employmentType, posting.description]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240),
    ...(updated !== null ? { posted: new Date(updated).toISOString().slice(0, 10) } : {}),
    atsOpen: true,
    ...(updated !== null ? { atsUpdated: new Date(updated).toISOString().slice(0, 10) } : {}),
  };
}
