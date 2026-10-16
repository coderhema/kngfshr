import type { RankedHit } from "../opportunities/types.js";
import type { FetchedPage, JobPage, TinyFish } from "../tinyfish/client.js";
import type { SearchHit } from "../types.js";
import { resolveLinkedInApply, type OpenOffsite } from "./linkedin-apply.js";
import { jobPageFromContent } from "./page.js";
import { canonicalApplyUrl, isApplyUrl, isJobPosting, isLinkedInJobUrl, linkPreference } from "./search.js";

/** How many non-ATS hits a student search may open with Fetch. Agent runs stay off this path. */
const FETCH_READ_LIMIT = 4;

/**
 * Read one posting with the Fetch API. Null when Fetch is missing, fails, or the text is not a posting.
 * Callers try this before any agent run.
 */
export async function readPostingWithFetch(tinyfish: TinyFish, url: string): Promise<JobPage | null> {
  if (!tinyfish.readPosting) return null;
  let fetched: FetchedPage | null;
  try {
    fetched = await tinyfish.readPosting(url);
  } catch {
    return null;
  }
  if (!fetched) return null;
  const pageUrl = fetched.finalUrl || url;
  const document = [fetched.title ? `# ${fetched.title}` : "", fetched.description, fetched.text].filter((part) => part.trim()).join("\n\n");
  const page = jobPageFromContent(document, pageUrl);
  if (!page) return null;
  const applyUrl = betterApplyUrl(page.applyUrl || pageUrl, [pageUrl, ...fetched.links, ...fetched.iframeLinks], page.company);
  return { ...page, applyUrl, pageUrl: url, posted: page.posted || fetched.publishedDate };
}

/**
 * Student search already has titles and links from Search. Fetch replaces an aggregator or LinkedIn
 * link with the employer's own posting when the page names one. It never starts an agent run.
 */
export async function preferFetchedApplyUrls(
  tinyfish: TinyFish | null,
  hits: readonly SearchHit[],
  limit = FETCH_READ_LIMIT,
): Promise<SearchHit[]> {
  if (!tinyfish?.readPosting || hits.length === 0) return [...hits];
  const targets = new Map<string, string>();
  for (const hit of hits) {
    if (targets.size >= limit) break;
    if (linkPreference(hit.url, hit.siteName) <= 1) continue;
    const key = canonicalApplyUrl(hit.url);
    if (key && !targets.has(key)) targets.set(key, hit.url);
  }
  if (targets.size === 0) return [...hits];
  const upgrades = new Map<string, string>();
  await Promise.all(
    [...targets.entries()].map(async ([key, url]) => {
      const page = await readPostingWithFetch(tinyfish, url);
      const next = page ? canonicalApplyUrl(page.applyUrl) : "";
      if (!page || !next || !isApplyUrl(next)) return;
      if (linkPreference(next, page.company) < linkPreference(url, page.company)) upgrades.set(key, next);
    }),
  );
  if (upgrades.size === 0) return [...hits];
  return hits.map((hit) => {
    const next = upgrades.get(canonicalApplyUrl(hit.url));
    return next ? { ...hit, url: next } : hit;
  });
}

/** How many listed openings to open with Fetch before the WhatsApp list goes out. */
const LISTING_FETCH_LIMIT = 8;

/**
 * Replace LinkedIn and other aggregator links on an already ranked list.
 * `unresolvedLinkedIn` is true when Fetch was available and a LinkedIn posting stayed LinkedIn.
 */
export async function upgradeListedApplyUrls(
  tinyfish: TinyFish | null,
  hits: readonly RankedHit[],
  options: { fetchImpl?: typeof fetch; openOffsite?: OpenOffsite } = {},
): Promise<{ hits: RankedHit[]; unresolvedLinkedIn: boolean }> {
  if (hits.length === 0) return { hits: [], unresolvedLinkedIn: false };
  const source: SearchHit[] = hits.map((hit) => ({
    title: hit.listing.title,
    siteName: hit.listing.organisation,
    url: hit.listing.url,
    snippet: hit.listing.snippet,
  }));
  const fetched = tinyfish?.readPosting
    ? await preferFetchedApplyUrls(tinyfish, source, Math.min(source.length, LISTING_FETCH_LIMIT))
    : source;
  const linked = await replaceLinkedInUrls(fetched, options);
  const upgraded = hits.map((hit, index) => {
    const url = linked[index]?.url || hit.listing.url;
    if (url === hit.listing.url) return hit;
    return { ...hit, listing: { ...hit.listing, url } };
  });
  return { hits: upgraded, unresolvedLinkedIn: upgraded.some((hit) => isLinkedInJobUrl(hit.listing.url)) };
}

/** Guest HTML first. One browser click when the page says the apply is off LinkedIn and the URL is not in the HTML. */
async function replaceLinkedInUrls(
  hits: readonly SearchHit[],
  options: { fetchImpl?: typeof fetch; openOffsite?: OpenOffsite },
): Promise<SearchHit[]> {
  let clicks = 0;
  const openOffsite = options.openOffsite
    ? async (url: string) => {
        if (clicks >= 1) return null;
        clicks += 1;
        return options.openOffsite?.(url) ?? null;
      }
    : undefined;
  const next: SearchHit[] = [];
  for (const hit of hits) {
    if (!isLinkedInJobUrl(hit.url)) {
      next.push(hit);
      continue;
    }
    const resolved = await resolveLinkedInApply({
      url: hit.url,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(openOffsite ? { openOffsite } : {}),
      browser: "offsite",
    });
    next.push(resolved.url === hit.url ? hit : { ...hit, url: resolved.url });
  }
  return next;
}

function betterApplyUrl(current: string, candidates: readonly string[], company: string): string {
  let best = canonicalApplyUrl(current) || current;
  let score = linkPreference(best, company);
  for (const raw of candidates) {
    const url = canonicalApplyUrl(raw);
    if (!url || !isApplyUrl(url) || !isJobPosting({ url, title: company })) continue;
    const next = linkPreference(url, company);
    if (next < score) {
      best = url;
      score = next;
    }
  }
  return best;
}
