import { finishSearch, noteDrops, noteVisit, withSearchTrace, type StageNote } from "../jobs/diagnostics.js";
import { resolveLinkedInApply } from "../jobs/linkedin-apply.js";
import { collectYcRoles } from "../jobs/yc.js";
import type { JobSearchRequest } from "../jobs/search.js";
import type { SearchHit } from "../types.js";
import { classifyJobUrl, postingLinksFromHtml } from "./classify.js";
import { hardFilter, loosenLine, type LoosenStep, type PostingFacts } from "./filter.js";
import { BROWSER_SESSION_CAP, PIPELINE_BUDGET_MS, createSearchMeter, type SearchMeter } from "./meter.js";
import type { NormalizedSearch } from "./normalize.js";
import { buildQueries, xQueries, type BuiltQuery } from "./query.js";
import { rankPostings, type RankedPosting } from "./rank.js";
import { isShortLink, isXHost, linksFromXHit, recentPostUrls, urlsInText } from "./x.js";

export interface PipelineDeps {
  search(request: JobSearchRequest): Promise<SearchHit[]>;
  fetchImpl?: typeof fetch;
  /** TinyFish Fetch. Tried before a direct GET for YC job pages. */
  fetchPage?: (url: string) => Promise<string>;
  /** Board pages. At most five run. */
  expandBoard?: (url: string) => Promise<string[]>;
  /** Optional official X API. Empty skips it. TinyFish Search still runs. */
  xBearerToken?: string;
  now: number;
  budgetMs?: number;
  searchLimit?: number;
  log?: (line: string) => void;
}

export interface PipelineResult {
  listings: RankedPosting[];
  loosened: LoosenStep;
  partial: boolean;
  searches: number;
  xSearches: number;
  stages: StageNote[];
}

interface TaggedHit {
  source: string;
  hit: SearchHit;
}

/** Search, classify, fetch, filter, rank. A short budget returns whatever has arrived. */
export async function runJobPipeline(spec: NormalizedSearch, deps: PipelineDeps): Promise<PipelineResult> {
  return withSearchTrace(async () => {
    const meter = createSearchMeter(deps.searchLimit);
    const deadline = Date.now() + (deps.budgetMs ?? PIPELINE_BUDGET_MS);
    const planned = buildQueries(spec);
    const collected = await collect(planned, deps, meter, deadline);
    const described = new Map<string, SearchHit>();
    const urls = await urlsFromHits(collected.hits, deps, described);
    const ycHits = await collectYcRoles({
      company: spec.company ?? "",
      titles: spec.titles,
      now: deps.now,
      ...(deps.fetchPage ? { fetchPage: deps.fetchPage } : {}),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    for (const hit of ycHits) {
      if (!described.has(hit.url)) described.set(hit.url, hit);
      urls.push(hit.url);
    }
    if (deps.xBearerToken?.trim()) {
      if (meter.take("x-api") && Date.now() < deadline) {
        const query = xQueries(spec)[0]?.request.query ?? "";
        const apiUrls = query && deps.fetchImpl ? await recentPostUrls(deps.xBearerToken, query, deps.fetchImpl) : [];
        for (const url of apiUrls) urls.push(url);
      } else collected.partial = true;
    }
    const classified = await classifyAll(urls, deps, deadline);
    const facts = classified.postings.map((url) => factsFromUrl(url, described));
    const filtered = chooseFilter(facts, spec, deps.now);
    const ranked = rankPostings(filtered.kept, spec, deps.now);
    const stages: StageNote[] = [
      { stage: "search", in: planned.length, out: collected.hits.length, note: `x ${collected.xSearches}` },
      { stage: "classify", in: urls.length, out: classified.postings.length, note: `boards ${classified.boards}` },
      { stage: "filter", in: facts.length, out: filtered.kept.length, note: filtered.step },
      { stage: "rank", in: filtered.kept.length, out: ranked.length, note: loosenLine(filtered.step) },
    ];
    noteDrops({
      company: filtered.drops.company,
      location: filtered.drops.location,
      stage: filtered.drops.stage + filtered.drops.mode,
      relevance: 0,
      recency: filtered.drops.recency,
      link: filtered.drops.link + filtered.drops.closed + filtered.drops.keyword + filtered.drops.title,
    });
    finishSearch({
      at: deps.now,
      company: spec.company ?? "",
      industry: spec.industry ?? "",
      location: spec.locations.join(", "),
      type: spec.stage ?? "",
      kept: ranked.length,
      stages,
      loosened: loosenLine(filtered.step),
    });
    deps.log?.(
      `pipeline searches=${meter.used} x=${collected.xSearches} kept=${ranked.length} loosened=${filtered.step} partial=${collected.partial}`,
    );
    return {
      listings: ranked,
      loosened: filtered.step,
      partial: collected.partial,
      searches: meter.count("x") + otherSearches(meter),
      xSearches: meter.count("x"),
      stages,
    };
  });
}

function otherSearches(meter: SearchMeter): number {
  return meter.used - meter.count("x") - meter.count("x-api");
}

async function collect(
  planned: readonly BuiltQuery[],
  deps: PipelineDeps,
  meter: SearchMeter,
  deadline: number,
): Promise<{ hits: TaggedHit[]; partial: boolean; xSearches: number }> {
  const x = planned.filter((query) => query.source === "x");
  const rest = planned.filter((query) => query.source !== "x");
  const hits: TaggedHit[] = [];
  let partial = false;
  const room = Math.max(0, (deps.searchLimit ?? 28) - x.length);
  const runOne = async (query: BuiltQuery): Promise<void> => {
    if (Date.now() >= deadline) {
      partial = true;
      return;
    }
    if (!meter.take(query.source)) {
      partial = true;
      return;
    }
    try {
      const found = await deps.search(query.request);
      noteVisit({
        source: query.source,
        url: query.source === "x" ? "https://x.com" : `https://${query.request.includeDomains?.[0] ?? "search"}`,
        status: 200,
        outcome: found.length > 0 ? "ok" : "empty",
        hits: found.length,
      });
      for (const hit of found) hits.push({ source: query.source, hit });
    } catch {
      partial = true;
      noteVisit({
        source: query.source,
        url: query.source === "x" ? "https://x.com" : `https://${query.request.includeDomains?.[0] ?? "search"}`,
        status: null,
        outcome: "error",
        hits: 0,
      });
    }
  };
  if (rest.length > room) partial = true;
  await runPool(rest.slice(0, room), runOne);
  await runPool(x, runOne);
  return { hits, partial, xSearches: meter.count("x") };
}

async function runPool(queries: readonly BuiltQuery[], runOne: (query: BuiltQuery) => Promise<void>): Promise<void> {
  let cursor = 0;
  const workers = Math.min(4, queries.length);
  async function worker(): Promise<void> {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const query = queries[index];
      if (!query) return;
      await runOne(query);
    }
  }
  await Promise.all(Array.from({ length: workers }, () => worker()));
}

async function urlsFromHits(
  hits: readonly TaggedHit[],
  deps: PipelineDeps,
  described: Map<string, SearchHit>,
): Promise<string[]> {
  const urls: string[] = [];
  const remember = (url: string, hit: SearchHit): void => {
    if (!described.has(url)) described.set(url, hit);
    urls.push(url);
  };
  for (const item of hits) {
    if (item.source === "x" || isXHost(item.hit.url) || isShortLink(item.hit.url)) {
      for (const url of await linksFromXHit(item.hit, deps.fetchImpl)) remember(url, item.hit);
      continue;
    }
    remember(item.hit.url, item.hit);
    for (const url of urlsInText(item.hit.snippet)) {
      if (!isXHost(url)) remember(url, item.hit);
    }
  }
  return unique(urls);
}

async function classifyAll(
  urls: readonly string[],
  deps: PipelineDeps,
  deadline: number,
): Promise<{ postings: string[]; boards: number }> {
  const postings: string[] = [];
  let boards = 0;
  for (const url of urls) {
    const kind = classifyJobUrl(url);
    if (kind === "posting") {
      postings.push(await resolveApply(url, deps));
      continue;
    }
    if (kind !== "board" || boards >= BROWSER_SESSION_CAP || Date.now() >= deadline) continue;
    boards += 1;
    const expanded = await expand(url, deps);
    for (const next of expanded) {
      if (classifyJobUrl(next) === "posting") postings.push(await resolveApply(next, deps));
    }
  }
  return { postings: unique(postings), boards };
}

async function expand(url: string, deps: PipelineDeps): Promise<string[]> {
  if (!deps.fetchImpl && !deps.expandBoard) return [];
  if (deps.fetchImpl) {
    try {
      const response = await deps.fetchImpl(url);
      const html = await response.text();
      const links = postingLinksFromHtml(html, url);
      if (links.length > 0) return links;
    } catch {
      return deps.expandBoard ? deps.expandBoard(url).catch(() => []) : [];
    }
  }
  if (!deps.expandBoard) return [];
  return deps.expandBoard(url).catch(() => []);
}

async function resolveApply(url: string, deps: PipelineDeps): Promise<string> {
  if (!/linkedin\.com\/jobs\/view\//i.test(url)) return url;
  const resolved = await resolveLinkedInApply({
    url,
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  }).catch(() => null);
  return resolved?.url || url;
}

function factsFromUrl(url: string, described: ReadonlyMap<string, SearchHit>): PostingFacts {
  const hit = described.get(url);
  const title = hit?.title?.trim() || "Open role";
  const evidence = hit?.snippet?.trim() || title;
  return {
    title,
    company: hit?.siteName?.trim() || hostCompany(url),
    location: placeFrom(evidence),
    workMode: modeFrom(evidence),
    employmentType: /intern/i.test(`${title} ${evidence}`) ? "internship" : "",
    salary: "",
    postedAt: postedMillis(hit?.posted),
    applyUrl: url,
    evidence,
    closed: false,
  };
}

function chooseFilter(
  facts: readonly PostingFacts[],
  spec: NormalizedSearch,
  now: number,
): { kept: PostingFacts[]; drops: ReturnType<typeof hardFilter>["drops"]; step: LoosenStep } {
  const first = hardFilter(facts, spec, "none", now);
  if (first.kept.length >= 5) return { ...first, step: "none" };
  const steps: LoosenStep[] = ["synonyms", "location", "seniority"];
  for (const step of steps) {
    const next = hardFilter(facts, spec, step, now);
    if (next.kept.length > first.kept.length) return { kept: next.kept, drops: next.drops, step };
  }
  return { ...first, step: "none" };
}

function postedMillis(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function placeFrom(text: string): string {
  const match = /\b(London|Lagos|Berlin|New York|United Kingdom|Nigeria|Remote|San Francisco)\b/i.exec(text);
  return match?.[1] ?? "";
}

function modeFrom(text: string): PostingFacts["workMode"] {
  if (/\bremote\b/i.test(text)) return "remote";
  if (/\bhybrid\b/i.test(text)) return "hybrid";
  if (/\bon-?site\b/i.test(text)) return "onsite";
  return "";
}

function hostCompany(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
