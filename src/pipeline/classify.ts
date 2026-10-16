export type UrlKind = "posting" | "board" | "discard";

const POSTING_HOST =
  /greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|smartrecruiters\.com|workable\.com|avature\.net|bamboohr\.com/i;

/** A single opening, a board that still needs its openings, or a page to drop. */
export function classifyJobUrl(raw: string): UrlKind {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "discard";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "discard";
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (isSocial(host)) return "discard";
  if (isPosting(host, path, url)) return "posting";
  if (isBoard(host, path, url)) return "board";
  return "discard";
}

export function postingLinksFromHtml(html: string, base: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    const href = match[1];
    if (!href) continue;
    let absolute = "";
    try {
      absolute = new URL(href, base).toString();
    } catch {
      continue;
    }
    if (classifyJobUrl(absolute) === "posting") found.add(absolute);
  }
  return [...found].slice(0, 8);
}

function isSocial(host: string): boolean {
  return (
    host === "x.com" ||
    host === "twitter.com" ||
    host === "t.co" ||
    host === "facebook.com" ||
    host === "instagram.com" ||
    host === "wikipedia.org" ||
    host.endsWith(".wikipedia.org")
  );
}

function isPosting(host: string, path: string, url: URL): boolean {
  if (host === "ycombinator.com" && /^\/companies\/[^/]+\/jobs\/[^/]+/.test(path)) return true;
  if (host === "workatastartup.com" && /^\/jobs\/\d+$/.test(path)) return true;
  if (/\/jobdetail\/[^/]+\/\d+$/i.test(path)) return true;
  if (host.endsWith("greenhouse.io") && /\/jobs\/\d+/.test(path)) return true;
  if (host.endsWith("lever.co") && /^\/[^/]+\/[^/]+$/.test(path) && !/\/jobs$/.test(path)) return true;
  if (host.endsWith("ashbyhq.com") && /^\/[^/]+\/[^/]+$/.test(path)) return true;
  if (host.includes("myworkdayjobs.com") && /\/job\//i.test(path)) return true;
  if (host.endsWith("linkedin.com") && /\/jobs\/view\//.test(path)) return true;
  if (host.includes("indeed.") && (path.includes("/viewjob") || url.searchParams.has("jk"))) return true;
  if (host.endsWith("workable.com") && /\/j\/[^/]+/.test(path)) return true;
  if (host.endsWith("smartrecruiters.com") && /\/\d{6,}/.test(path)) return true;
  if (POSTING_HOST.test(host) && /\/(?:jobs?|positions?)\/\d+/.test(path)) return true;
  if (/\/(?:jobs?|positions?|openings?)\/(?:\d+|[a-f0-9-]{8,})/i.test(path)) return true;
  return false;
}

function isBoard(host: string, path: string, url: URL): boolean {
  if (host === "ycombinator.com" && /^\/companies\/[^/]+\/jobs$/.test(path)) return true;
  if (host === "workatastartup.com" && /^\/companies\/[^/]+$/.test(path)) return true;
  if (/searchjobs/i.test(path)) return true;
  if (host.endsWith("linkedin.com") && /\/jobs\/search/.test(path)) return true;
  if (host.includes("indeed.") && /\/jobs/.test(path) && !path.includes("/viewjob")) return true;
  if (host.endsWith("greenhouse.io") && !/\/jobs\/\d+/.test(path)) return true;
  if (/\/(?:careers?|jobs|job-search|vacancies|openings)\/?$/i.test(path)) return true;
  if (host.endsWith("avature.net")) return true;
  if (url.searchParams.has("q") && /job/i.test(path)) return true;
  return false;
}
