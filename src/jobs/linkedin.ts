import type { SearchHit } from "../types.js";
import { payFromText } from "./listed-pay.js";

const GUEST_SEARCH = "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search";
const CACHE_MS = 15 * 60 * 1000;
const GAP_MS = 2_000;

/** Guest requests only. No cookies, no account, no session token. */
export const LINKEDIN_GUEST_HEADERS: Readonly<Record<string, string>> = {
  Accept: "text/html",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
};

export interface LinkedInCard {
  title: string;
  company: string;
  location: string;
  url: string;
  postedAt: number | null;
  remote: boolean;
  /** The card's salary line, when LinkedIn shows one. */
  pay: string;
}

/** LinkedIn guest `f_TPR` for the past 30 days, in seconds. */
export const LINKEDIN_PAST_MONTH_SECONDS = 2_592_000;

/** Public guest search. `location` is omitted when the student did not name a place. */
export function linkedInSearchUrl(input: {
  keywords: string;
  location: string;
  now: number;
  start?: number;
  internship?: boolean;
  /** LinkedIn company id (`f_C`). Meta's id is 10667. */
  companyId?: string;
  /** Posted-within window in seconds (`f_TPR=r86400` is the last 24 hours). Defaults to 30 days. */
  pastSeconds?: number;
  /** LinkedIn's own remote filter (`f_WT=2`). */
  remote?: boolean;
}): string {
  const past = input.pastSeconds && input.pastSeconds > 0 ? Math.min(Math.round(input.pastSeconds), LINKEDIN_PAST_MONTH_SECONDS) : LINKEDIN_PAST_MONTH_SECONDS;
  const params = new URLSearchParams({
    keywords: input.keywords.trim(),
    f_TPR: `r${past}`,
    sortBy: "DD",
    start: String(input.start ?? 0),
  });
  const companyId = input.companyId?.trim() ?? "";
  if (companyId) params.set("f_C", companyId);
  const place = input.location.trim();
  if (place) params.set("location", place);
  if (input.internship) params.set("f_E", "1");
  if (input.remote) params.set("f_WT", "2");
  void input.now;
  return `${GUEST_SEARCH}?${params.toString()}`;
}

/** Individual /jobs/view/ cards. Keyword landing pages are ignored. */
export function parseLinkedInGuestHtml(html: string, now: number): LinkedInCard[] {
  const cards: LinkedInCard[] = [];
  const seen = new Set<string>();
  for (const block of html.split(/<li\b/i).slice(1)) {
    const href = block.match(/href="(https:[^"]*linkedin\.com\/jobs\/view\/[^"?#]+)/i)?.[1] ?? "";
    const url = cleanLinkedInUrl(decodeHtml(href));
    if (!url || seen.has(url)) continue;
    const title = textOf(block.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1] ?? "");
    const company = textOf(block.match(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i)?.[1] ?? "");
    const location = textOf(block.match(/job-search-card__location[^>]*>([\s\S]*?)<\//i)?.[1] ?? "");
    if (!title || !company) continue;
    const stamp = block.match(/<time\b[^>]*datetime="([^"]+)"[^>]*>([\s\S]*?)<\/time>/i);
    const postedAt = readPosted(stamp?.[1] ?? "", stamp?.[2] ?? "", now);
    const remote = /\bremote\b|work from home/i.test(`${location} ${textOf(block)}`);
    const salary = textOf(block.match(/job-search-card__salary-info[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? "");
    const pay = salary ? payFromText(salary, true) : "";
    seen.add(url);
    cards.push({ title, company, location, url, postedAt, remote, pay });
  }
  return cards;
}

/** With `remote`, LinkedIn filtered to remote roles, so every card is remote even when it shows the employer's city. */
function linkedInHits(cards: readonly LinkedInCard[], remote = false): SearchHit[] {
  return cards.map((card) => ({ ...card, remote: card.remote || remote })).map((card) => ({
    title: card.title,
    siteName: card.company,
    url: card.url,
    snippet: [card.location, card.remote ? "Remote" : ""].filter(Boolean).join(". "),
    ...(card.postedAt !== null ? { posted: new Date(card.postedAt).toISOString() } : {}),
    ...(card.pay ? { pay: card.pay } : {}),
  }));
}

export class LinkedInGuest {
  private readonly cache = new Map<string, { at: number; hits: SearchHit[] }>();
  private lastAt = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly options: {
      fetchImpl?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
    } = {},
  ) {}

  async search(input: { keywords: string; location: string; now: number; internship?: boolean; pastSeconds?: number; remote?: boolean }): Promise<SearchHit[]> {
    const keywords = input.keywords.trim();
    if (!keywords) return [];
    const url = linkedInSearchUrl(input);
    const cached = this.cache.get(url);
    const now = this.options.now?.() ?? Date.now();
    if (cached && now - cached.at < CACHE_MS) return cached.hits;
    await this.pace();
    try {
      const response = await (this.options.fetchImpl ?? globalThis.fetch)(url, {
        method: "GET",
        headers: LINKEDIN_GUEST_HEADERS,
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) return [];
      const html = await response.text();
      const hits = linkedInHits(parseLinkedInGuestHtml(html, input.now), input.remote === true);
      this.cache.set(url, { at: this.options.now?.() ?? Date.now(), hits });
      return hits;
    } catch {
      return [];
    }
  }

  private pace(): Promise<void> {
    const sleep = this.options.sleep ?? delay;
    const run = this.chain.then(async () => {
      const now = this.options.now?.() ?? Date.now();
      const wait = GAP_MS - (now - this.lastAt);
      if (wait > 0) await sleep(wait);
      this.lastAt = this.options.now?.() ?? Date.now();
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function cleanLinkedInUrl(value: string): string {
  if (!/linkedin\.com\/jobs\/view\//i.test(value)) return "";
  try {
    const parsed = new URL(value);
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return "";
  }
}

function textOf(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function readPosted(datetime: string, label: string, now: number): number | null {
  const text = textOf(label).toLowerCase();
  // "10 hours ago" is finer than the card's date-only datetime.
  const recent = text.match(/(\d+)\s+(minute|min|hour)s?\s+ago/);
  if (recent?.[1] && recent[2]) return now - Number(recent[1]) * (recent[2] === "hour" ? 3_600_000 : 60_000);
  if (/just now|moments? ago/.test(text)) return now;
  const iso = Date.parse(datetime);
  if (Number.isFinite(iso)) return iso;
  if (!text) return null;
  if (text === "today" || text.includes("just now") || text.includes("hour")) return now;
  const amount = text.match(/(\d+)\s+(day|week|month)/);
  if (!amount?.[1] || !amount[2]) return null;
  const count = Number(amount[1]);
  switch (amount[2]) {
    case "day":
      return now - count * 86_400_000;
    case "week":
      return now - count * 7 * 86_400_000;
    case "month":
      return now - count * 30 * 86_400_000;
    default:
      return null;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
