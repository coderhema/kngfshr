import type { RankedHit } from "../opportunities/types.js";
import { PAGE_USER_AGENT } from "./page.js";
import { cleanApplyUrl, isListingLink, settledApplyUrl } from "./search.js";
import { cachedMetaJobIsFresh } from "./slow-board.js";

/** A link check stays short so a results list does not wait on a slow host. */
export const LINK_PROBE_TIMEOUT_MS = 4_000;
const BODY_LIMIT = 8_000;
const HOPS = 4;
const PROBE_LIMIT = 6;

const SOFT_404 =
  /\b(?:page not found|job not found|position not found|posting not found|no longer available|no longer accepting|has been filled|has been closed|this job has expired|job has expired|vacancy (?:is )?closed|does not exist|doesn't exist|404 not found|error 404)\b/i;

/** Hosts whose own GET or HEAD answers 400 to a bot. A direct status is not the verdict. */
const BOT_BLOCK_HOSTS = new Set(["metacareers.com"]);
/** The web fetcher can outlast a link check. Stop waiting so one Meta URL does not hold the list. */
const BOT_FETCH_TIMEOUT_MS = 20_000;

export interface ApplyProbe {
  ok: boolean;
  /** Clean posting URL when the link works. Empty otherwise. */
  url: string;
  /** 404, 410, a soft 404, or an index page. The catalog row can be turned off. */
  dead: boolean;
}

type ProbeBody =
  | { kind: "transport" }
  | { kind: "http"; status: number; location: string; landed: string; text: string };

export interface ApplyProbeOptions {
  /** The web fetcher for a host that blocks a direct GET. */
  fetchPage?: (url: string) => Promise<string>;
  now?: number;
}

/**
 * HEAD, then a short GET when the status is missing or the body might be a soft 404.
 * Accept 200, or a redirect that still lands on one posting. Reject 404, 410, soft-404 text, and index pages.
 * metacareers.com answers a direct request with HTTP 400. A fresh agent-cache `/job_details/<digits>` URL is
 * trusted, and any other URL on that host is checked with the web fetcher when one is available.
 */
export async function probeApplyLink(
  raw: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  options?: ApplyProbeOptions,
): Promise<ApplyProbe> {
  const start = cleanApplyUrl(raw);
  if (!start) return { ok: false, url: "", dead: true };
  if (botBlocksDirect(start)) {
    const trusted = trustedBotLink(start, options?.now ?? Date.now());
    if (trusted) return trusted;
    if (options?.fetchPage) return probeWithFetch(start, options.fetchPage);
  }
  return follow(start, fetchImpl, new Set<string>(), 0);
}

/** Follow Location as given. Do not strip www between hops: that turns a 301 to www back into the bare host. */
async function follow(current: string, fetchImpl: typeof fetch, seen: Set<string>, hop: number): Promise<ApplyProbe> {
  if (seen.has(current) || hop >= HOPS) return { ok: false, url: "", dead: true };
  seen.add(current);
  const head = await request(current, "HEAD", fetchImpl);
  if (head.kind === "transport" || head.status === 405 || head.status === 501) {
    return judge(current, await request(current, "GET", fetchImpl), fetchImpl, seen, hop);
  }
  if (isRedirect(head.status)) {
    const next = hopUrl(head.landed || current, head.location);
    if (!next) return { ok: false, url: "", dead: true };
    return follow(next, fetchImpl, seen, hop + 1);
  }
  if (head.status === 404 || head.status === 410) return { ok: false, url: "", dead: true };
  if (head.status === 200) return judge(current, await request(current, "GET", fetchImpl), fetchImpl, seen, hop);
  return { ok: false, url: "", dead: false };
}

/** Drop openings with no working posting link, and turn those catalog rows off. */
export async function linkedOpenings(input: {
  hits: readonly RankedHit[];
  store: { deactivateCatalog(ids: readonly string[], now: number): void };
  now: number;
  fetchImpl?: typeof fetch;
  /** The web fetcher. Used when a host blocks the direct link check. */
  fetchPage?: (url: string) => Promise<string>;
}): Promise<RankedHit[]> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checked = await mapPool(input.hits, PROBE_LIMIT, async (hit) => ({
    hit,
    probe: await probeApplyLink(hit.listing.url, fetchImpl, {
      now: input.now,
      ...(input.fetchPage ? { fetchPage: input.fetchPage } : {}),
    }),
  }));
  const dead: string[] = [];
  const kept: RankedHit[] = [];
  for (const item of checked) {
    if (item.probe.ok && item.probe.url) {
      kept.push({ ...item.hit, listing: { ...item.hit.listing, url: item.probe.url } });
      continue;
    }
    if (item.probe.dead && item.hit.listing.id) dead.push(item.hit.listing.id);
  }
  input.store.deactivateCatalog(dead, input.now);
  return kept;
}

async function judge(
  current: string,
  got: ProbeBody,
  fetchImpl: typeof fetch,
  seen: Set<string>,
  hop: number,
): Promise<ApplyProbe> {
  if (got.kind === "transport") return { ok: false, url: "", dead: false };
  if (isRedirect(got.status)) {
    const next = hopUrl(got.landed || current, got.location);
    if (!next || seen.has(next) || hop + 1 >= HOPS) return { ok: false, url: "", dead: true };
    seen.add(next);
    return judge(next, await request(next, "GET", fetchImpl), fetchImpl, seen, hop + 1);
  }
  if (got.status === 404 || got.status === 410) return { ok: false, url: "", dead: true };
  if (got.status !== 200) return { ok: false, url: "", dead: false };
  const landed = got.landed || current;
  if (!isListingLink(landed) || SOFT_404.test(got.text)) return { ok: false, url: "", dead: true };
  const url = settledApplyUrl(landed);
  if (!url || !isListingLink(url)) return { ok: false, url: "", dead: true };
  return { ok: true, url, dead: false };
}

function trustedBotLink(url: string, now: number): ApplyProbe | null {
  if (!/\/job_details\/\d+/.test(url) || !cachedMetaJobIsFresh(url, now)) return null;
  const settled = settledApplyUrl(url);
  if (!settled || !isListingLink(settled)) return null;
  return { ok: true, url: settled, dead: false };
}

async function probeWithFetch(url: string, fetchPage: (pageUrl: string) => Promise<string>): Promise<ApplyProbe> {
  let text = "";
  try {
    text = await withTimeout(fetchPage(url), BOT_FETCH_TIMEOUT_MS);
  } catch {
    return { ok: false, url: "", dead: false };
  }
  if (!text.trim()) return { ok: false, url: "", dead: false };
  if (!isListingLink(url) || SOFT_404.test(text)) return { ok: false, url: "", dead: true };
  const settled = settledApplyUrl(url);
  if (!settled || !isListingLink(settled)) return { ok: false, url: "", dead: true };
  return { ok: true, url: settled, dead: false };
}

function botBlocksDirect(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    return BOT_BLOCK_HOSTS.has(host);
  } catch {
    return false;
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("failed"));
      },
    );
  });
}

function hopUrl(current: string, location: string): string {
  if (!location) return "";
  try {
    const url = new URL(location, current);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function request(url: string, method: "HEAD" | "GET", fetchImpl: typeof fetch): Promise<ProbeBody> {
  try {
    const response = await fetchImpl(url, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(LINK_PROBE_TIMEOUT_MS),
      headers: {
        "User-Agent": PAGE_USER_AGENT,
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      },
    });
    const landed = response.url && /^https?:/i.test(response.url) ? response.url : url;
    return {
      kind: "http",
      status: response.status,
      location: response.headers.get("location") ?? "",
      landed,
      text: method === "GET" ? await readShort(response) : "",
    };
  } catch {
    return { kind: "transport" };
  }
}

async function readShort(response: Response): Promise<string> {
  if (!response.body) return (await response.text()).slice(0, BODY_LIMIT);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < BODY_LIMIT) {
      const next = await reader.read();
      if (next.done || !next.value) break;
      chunks.push(next.value);
      size += next.value.byteLength;
    }
  } catch {
    return "";
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const merged = new Uint8Array(Math.min(size, BODY_LIMIT));
  let offset = 0;
  for (const chunk of chunks) {
    const take = Math.min(chunk.byteLength, merged.byteLength - offset);
    if (take <= 0) break;
    merged.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return new TextDecoder().decode(merged);
}

async function mapPool<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Math.min(limit, items.length);
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await run(item);
    }
  }
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}
