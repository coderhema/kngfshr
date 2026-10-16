import type { SearchHit } from "../types.js";

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;

export function urlsInText(value: string): string[] {
  const found = new Set<string>();
  for (const match of value.match(URL_PATTERN) ?? []) {
    const clean = match.replace(/[.,]+$/, "");
    if (clean.startsWith("http://") || clean.startsWith("https://")) found.add(clean);
  }
  return [...found];
}

export function isXHost(url: string): boolean {
  const host = hostname(url);
  return host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com" || host === "mobile.x.com";
}

export function isShortLink(url: string): boolean {
  return hostname(url) === "t.co";
}

/** Follow t.co. A hop that is still a short link is not a job. */
export async function followShortLink(url: string, fetchImpl: typeof fetch): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 5; hop += 1) {
    let response: Response;
    try {
      response = await fetchImpl(current, { method: "GET", redirect: "manual" });
    } catch {
      return current;
    }
    const location = response.headers.get("location");
    if (location && response.status >= 300 && response.status < 400) {
      try {
        current = new URL(location, current).toString();
      } catch {
        return current;
      }
      if (!isShortLink(current)) return current;
      continue;
    }
    if (response.url && !isShortLink(response.url)) return response.url;
    return current;
  }
  return current;
}

/** Tweet URLs are dropped. Linked URLs are kept, and t.co is followed first. */
export async function linksFromXHit(hit: Pick<SearchHit, "url" | "snippet" | "title">, fetchImpl?: typeof fetch): Promise<string[]> {
  const raw = urlsInText(`${hit.url}\n${hit.snippet}\n${hit.title}`);
  const kept: string[] = [];
  for (const url of raw) {
    if (isXHost(url)) continue;
    const resolved = isShortLink(url) && fetchImpl ? await followShortLink(url, fetchImpl) : url;
    if (isXHost(resolved) || isShortLink(resolved)) continue;
    kept.push(resolved);
  }
  return kept;
}

export interface XApiPost {
  urls: string[];
}

/**
 * Official recent search. Called only when X_BEARER_TOKEN is set.
 * The token stays in the Authorization header and is not returned.
 */
export async function recentPostUrls(token: string, query: string, fetchImpl: typeof fetch): Promise<string[]> {
  const trimmed = token.trim();
  if (!trimmed) return [];
  const endpoint = new URL("https://api.x.com/2/tweets/search/recent");
  endpoint.searchParams.set("query", `${query} has:links`);
  endpoint.searchParams.set("max_results", "10");
  endpoint.searchParams.set("tweet.fields", "entities");
  let response: Response;
  try {
    response = await fetchImpl(endpoint.toString(), { headers: { Authorization: `Bearer ${trimmed}` } });
  } catch {
    return [];
  }
  if (!response.ok) return [];
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return [];
  }
  return urlsFromApi(body);
}

function urlsFromApi(body: unknown): string[] {
  if (!body || typeof body !== "object" || !("data" in body) || !Array.isArray(body.data)) return [];
  const urls: string[] = [];
  for (const tweet of body.data) {
    if (!tweet || typeof tweet !== "object" || !("entities" in tweet)) continue;
    const entities = tweet.entities;
    if (!entities || typeof entities !== "object" || !("urls" in entities) || !Array.isArray(entities.urls)) continue;
    for (const item of entities.urls) {
      if (!item || typeof item !== "object") continue;
      const expanded = "expanded_url" in item && typeof item.expanded_url === "string" ? item.expanded_url : "";
      const short = "url" in item && typeof item.url === "string" ? item.url : "";
      if (expanded) urls.push(expanded);
      else if (short) urls.push(short);
    }
  }
  return urls;
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}
