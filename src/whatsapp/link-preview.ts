import { getUrlInfo } from "@whiskeysockets/baileys";

export interface JobLinkPreview {
  url: string;
  matchedText: string;
  title: string;
  description: string;
  jpegThumbnail?: Uint8Array;
}

export interface PreviewPage {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type PreviewFetch = (url: string, init: { signal: AbortSignal }) => Promise<PreviewPage>;

const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 4_000;
const HTML_LIMIT = 250_000;
const THUMB_LIMIT = 48_000;
const CACHE_LIMIT = 200;

interface CacheEntry {
  expires: number;
  value: JobLinkPreview | null;
}

/**
 * Open Graph preview for one job URL. A timeout or a page without a title
 * returns null so the caller can send the link as plain text.
 */
export function createLinkPreviewLoader(options: {
  fetch?: PreviewFetch;
  timeoutMs?: number;
  now?: () => number;
  successTtlMs?: number;
  failureTtlMs?: number;
} = {}): (url: string) => Promise<JobLinkPreview | null> {
  const cache = new Map<string, CacheEntry>();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const successTtlMs = options.successTtlMs ?? SUCCESS_TTL_MS;
  const failureTtlMs = options.failureTtlMs ?? FAILURE_TTL_MS;
  const fetchPage = options.fetch;

  return async (raw) => {
    const url = publicHttpUrl(raw);
    if (!url) return null;
    const key = url.toString();
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.value;
    let value: JobLinkPreview | null = null;
    try {
      value = await withTimeout(readPreview(key, timeoutMs, fetchPage), timeoutMs);
    } catch {
      value = null;
    }
    remember(cache, key, value, now() + (value ? successTtlMs : failureTtlMs));
    return value;
  };
}

export const loadLinkPreview = createLinkPreviewLoader();

async function readPreview(url: string, timeoutMs: number, fetchPage: PreviewFetch | undefined): Promise<JobLinkPreview | null> {
  if (!fetchPage) {
    const fromLibrary = await previewWithLinkPreviewJs(url, timeoutMs);
    if (fromLibrary) return fromLibrary;
  }
  return previewFromHtml(url, timeoutMs, fetchPage ?? fetch);
}

async function previewWithLinkPreviewJs(url: string, timeoutMs: number): Promise<JobLinkPreview | null> {
  try {
    const info = await getUrlInfo(url, {
      thumbnailWidth: 192,
      fetchOpts: { timeout: Math.min(timeoutMs, 3_000) },
    });
    if (!info?.title) return null;
    const thumbnail = info.jpegThumbnail ? new Uint8Array(info.jpegThumbnail) : undefined;
    return {
      url: info["canonical-url"] || url,
      matchedText: url,
      title: info.title,
      description: info.description ?? "",
      ...(thumbnail && thumbnail.byteLength > 0 ? { jpegThumbnail: thumbnail } : {}),
    };
  } catch {
    return null;
  }
}

async function previewFromHtml(url: string, timeoutMs: number, fetchPage: PreviewFetch): Promise<JobLinkPreview | null> {
  const page = await fetchPage(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!page.ok) return null;
  const type = page.headers.get("content-type") ?? "";
  if (type && !type.includes("html") && !type.includes("xml")) return null;
  const html = (await page.text()).slice(0, HTML_LIMIT);
  const title = decodeEntities(metaContent(html, "og:title") || metaContent(html, "twitter:title") || titleText(html));
  if (!title) return null;
  const description = decodeEntities(
    metaContent(html, "og:description") || metaContent(html, "twitter:description") || metaContent(html, "description"),
  ).slice(0, 300);
  const image = absoluteUrl(metaContent(html, "og:image") || metaContent(html, "twitter:image"), url);
  const jpegThumbnail = image ? await jpegThumb(image, timeoutMs, fetchPage) : undefined;
  return {
    url,
    matchedText: url,
    title: title.slice(0, 180),
    description,
    ...(jpegThumbnail ? { jpegThumbnail } : {}),
  };
}

async function jpegThumb(imageUrl: string, timeoutMs: number, fetchPage: PreviewFetch): Promise<Uint8Array | undefined> {
  const parsed = publicHttpUrl(imageUrl);
  if (!parsed) return undefined;
  try {
    const response = await fetchPage(parsed.toString(), { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return undefined;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength < 4 || bytes.byteLength > THUMB_LIMIT) return undefined;
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
    return bytes;
  } catch {
    return undefined;
  }
}

function metaContent(html: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta\\b[^>]*?(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*?content\\s*=\\s*["']([^"']*)["'][^>]*>`, "i"),
    new RegExp(`<meta\\b[^>]*?content\\s*=\\s*["']([^"']*)["'][^>]*?(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*>`, "i"),
  ];
  for (const pattern of patterns) {
    const found = pattern.exec(html);
    if (found?.[1]) return found[1].trim();
  }
  return "";
}

function titleText(html: string): string {
  const found = /<title[^>]*>([^<]*)<\/title>/i.exec(html);
  return found?.[1]?.trim() ?? "";
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, " ")
    .trim();
}

function absoluteUrl(raw: string, base: string): string {
  if (!raw) return "";
  try {
    return new URL(decodeEntities(raw), base).toString();
  } catch {
    return "";
  }
}

function publicHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "localhost" || host.endsWith(".local") || host === "0.0.0.0" || host === "::1") return null;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return null;
    return url;
  } catch {
    return null;
  }
}

function remember(cache: Map<string, CacheEntry>, key: string, value: JobLinkPreview | null, expires: number): void {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { expires, value });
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
        reject(error);
      },
    );
  });
}
