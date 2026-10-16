import { publicBoardApplyUrl, type PublicBoardFacts } from "./employer-board.js";
import { LINKEDIN_GUEST_HEADERS } from "./linkedin.js";
import { canonicalApplyUrl, isApplyUrl, isLinkedInJobUrl } from "./search.js";

const GUEST_JOB = "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting";

export type LinkedInApplyRead = { kind: "external"; url: string } | { kind: "easy_apply" } | { kind: "offsite" };

/** Click Apply on a public LinkedIn page and return the employer URL it opens. */
export type OpenOffsite = (url: string) => Promise<string | null>;

/**
 * Public LinkedIn job id from `/jobs/view/<slug>-<id>` or `/jobs/view/<id>`.
 * Country hosts such as ie.linkedin.com count.
 */
export function linkedInJobId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return null;
  if (!parsed.pathname.toLowerCase().includes("/jobs/view/")) return null;
  const last = parsed.pathname.split("/").filter(Boolean).pop() ?? "";
  return last.match(/(\d{6,})$/)?.[1] ?? null;
}

export function guestJobPostingUrl(id: string): string {
  return `${GUEST_JOB}/${id}`;
}

/**
 * Follow `linkedin.com/redir/redirect?url=` and `externalApply` wrappers.
 * A LinkedIn page that is not a wrapper returns empty so it is not treated as the employer.
 */
export function unwrapLinkedInRedirect(raw: string): string {
  let current = decodeHtml(raw.trim());
  for (let hop = 0; hop < 4; hop += 1) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      return "";
    }
    if (!isLinkedInHost(parsed.hostname) || !isRedirectWrapper(parsed)) {
      if (isLinkedInHost(parsed.hostname)) return "";
      return canonicalApplyUrl(parsed.toString()) || "";
    }
    const next = parsed.searchParams.get("url") || parsed.searchParams.get("externalApply") || "";
    if (!next) return "";
    current = next;
  }
  return "";
}

/** applyUrl / companyApplyUrl, an offsite redirect, or Easy Apply. Null when the HTML does not say. */
export function parseLinkedInApplyTarget(html: string, pageUrl: string): LinkedInApplyRead | null {
  const external = firstEmployerUrl(html, pageUrl);
  if (external) return { kind: "external", url: external };
  const offsite = isOffsiteHtml(html);
  const easy = isEasyApplyHtml(html);
  if (easy && !offsite) return { kind: "easy_apply" };
  if (offsite) return { kind: "offsite" };
  return null;
}

/** The first employer URL among pages a click opened. LinkedIn stays out. */
export function employerUrlFromPages(urls: readonly string[]): string {
  for (const raw of urls) {
    const unwrapped = unwrapLinkedInRedirect(raw);
    const direct = !isLinkedInHost(hostnameOf(raw)) ? canonicalApplyUrl(raw) || "" : "";
    const url = unwrapped || direct;
    if (url && isApplyUrl(url) && !isLinkedInJobUrl(url)) return url;
  }
  return "";
}

/**
 * Replace a public LinkedIn job URL with the employer apply page when the posting is not Easy Apply.
 * `easyApply` is true only when the page is Easy Apply, or the HTML never says and no employer URL opened.
 */
export async function resolveLinkedInApply(input: {
  url: string;
  fetchImpl?: typeof fetch;
  openOffsite?: OpenOffsite;
  /** `offsite` clicks only when the HTML says the apply is off LinkedIn. `any` also clicks when the HTML is silent. */
  browser?: "offsite" | "any";
}): Promise<{ url: string; easyApply: boolean }> {
  if (!isLinkedInJobUrl(input.url)) return { url: input.url, easyApply: false };
  const html = input.fetchImpl ? await loadGuestHtml(input.url, input.fetchImpl) : "";
  const read = html ? parseLinkedInApplyTarget(html, input.url) : null;
  if (read?.kind === "external") return { url: read.url, easyApply: false };
  if (read?.kind === "easy_apply") return { url: input.url, easyApply: true };
  const click = read?.kind === "offsite" || (input.browser === "any" && read === null);
  if (click && input.openOffsite) {
    const opened = await input.openOffsite(input.url).catch(() => null);
    const next = opened ? employerUrlFromPages([opened]) : "";
    if (next) return { url: next, easyApply: false };
  }
  if (read?.kind === "offsite" && input.fetchImpl) {
    const board = await publicBoardApplyUrl(parseLinkedInPostingFacts(html), input.fetchImpl);
    if (board) return { url: board, easyApply: false };
  }
  if (read?.kind === "offsite") return { url: input.url, easyApply: false };
  return { url: input.url, easyApply: true };
}

/** Title, company, and city from a public LinkedIn job page. */
export function parseLinkedInPostingFacts(html: string): PublicBoardFacts {
  return {
    title: visibleText(html.match(/class="[^"]*topcard__title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i)?.[1] ?? ""),
    company: visibleText(html.match(/class="[^"]*topcard__org-name-link[^"]*"[^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? ""),
    location: visibleText(html.match(/class="[^"]*topcard__flavor--bullet[^"]*"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? ""),
  };
}

/** Wording for a LinkedIn URL that stayed on LinkedIn. Offsite pages do not claim a login is required. */
export async function linkedInHandoffReason(url: string, fetchImpl?: typeof fetch): Promise<"linkedin" | "offsite"> {
  const html = fetchImpl ? await loadGuestHtml(url, fetchImpl) : "";
  const read = html ? parseLinkedInApplyTarget(html, url) : null;
  return read?.kind === "offsite" ? "offsite" : "linkedin";
}

function isRedirectWrapper(url: URL): boolean {
  return /\/(?:redir\/redirect|safety\/go|externalapply)(?:\/|$)/i.test(url.pathname);
}

function isOffsiteHtml(html: string): boolean {
  return /offsite-apply|apply-link-offsite|responses managed off linkedin|companyApplyUrl|offsiteApply|"applyMethod"\s*:\s*"OFFSITE"/i.test(html);
}

function isEasyApplyHtml(html: string): boolean {
  return /easy\s*apply|apply-button--easy|easyApply|"applyMethod"\s*:\s*"EASY_APPLY"/i.test(html);
}

function firstEmployerUrl(html: string, pageUrl: string): string {
  const candidates: string[] = [];
  for (const match of html.matchAll(/"(?:applyUrl|companyApplyUrl|offsiteApplyUrl|externalApplyUrl)"\s*:\s*"((?:\\.|[^"\\])*)"/gi)) {
    const raw = match[1] ?? "";
    if (raw) candidates.push(jsonUnescape(raw));
  }
  for (const match of html.matchAll(
    /<code\b[^>]*\bid=["'](?:applyUrl|companyApplyUrl|offsiteApplyUrl|externalApplyUrl)["'][^>]*>\s*<!--\s*"?([^<>"]+)"?\s*-->/gi,
  )) {
    const raw = match[1]?.trim() ?? "";
    if (raw) candidates.push(decodeHtml(raw));
  }
  for (const match of html.matchAll(/href=["']([^"']+)["']/gi)) {
    const href = decodeHtml(match[1] ?? "");
    if (/redir\/redirect|\/safety\/go|externalApply/i.test(href)) candidates.push(absoluteHttp(href, pageUrl));
  }
  return employerUrlFromPages(candidates);
}

async function loadGuestHtml(url: string, fetchImpl: typeof fetch): Promise<string> {
  const id = linkedInJobId(url);
  const targets = id ? [guestJobPostingUrl(id), url] : [url];
  const parts: string[] = [];
  for (const target of targets) {
    const html = await fetchGuest(target, fetchImpl);
    if (!html) continue;
    parts.push(html);
    const read = parseLinkedInApplyTarget(parts.join("\n"), url);
    if (read) break;
  }
  return parts.join("\n");
}

async function fetchGuest(url: string, fetchImpl: typeof fetch): Promise<string> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      headers: LINKEDIN_GUEST_HEADERS,
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return "";
    return (await response.text()).slice(0, 1_500_000);
  } catch {
    return "";
  }
}

function jsonUnescape(value: string): string {
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return decodeHtml(value);
  }
}

function absoluteHttp(href: string, pageUrl: string): string {
  try {
    const url = new URL(href, pageUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.toString();
  } catch {
    return "";
  }
}

function hostnameOf(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return "";
  }
}

function isLinkedInHost(hostname: string): boolean {
  const host = hostname.replace(/^www\./, "").toLowerCase();
  return host === "linkedin.com" || host.endsWith(".linkedin.com") || host === "licdn.com" || host.endsWith(".licdn.com");
}

function visibleText(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}
