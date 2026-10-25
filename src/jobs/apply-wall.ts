/**
 * Sites where kngfshr cannot apply for a student: the form sits behind an account,
 * or the board was seen asking for a captcha. Detected from the URL before any paid fill.
 */

export interface ApplyWall {
  /** Site name the student will recognise, e.g. "Workday". */
  site: string;
  kind: "account" | "captcha";
}

const ACCOUNT_SITES: ReadonlyArray<[RegExp, string]> = [
  [/(^|\.)myworkdayjobs\.com$|(^|\.)myworkdaysite\.com$|(^|\.)workday\.com$/, "Workday"],
  [/(^|\.)oraclecloud\.com$|(^|\.)taleo\.net$/, "Oracle"],
  [/(^|\.)avature\.net$/, "Avature"],
  [/(^|\.)successfactors\.(?:com|eu)$|(^|\.)sapsf\.(?:com|eu)$/, "SuccessFactors"],
  [/(^|\.)icims\.com$/, "iCIMS"],
  [/(^|\.)brassring\.com$/, "BrassRing"],
  [/(^|\.)ultipro\.com$|(^|\.)ukg\.net$/, "UKG"],
  [/(^|\.)linkedin\.com$/, "LinkedIn"],
  [/(^|\.)indeed\.com$/, "Indeed"],
  [/(^|\.)glassdoor\.[a-z.]+$/, "Glassdoor"],
];

/** Boards kngfshr fills end to end without an account. */
const AUTO_APPLY: ReadonlyArray<[RegExp, string]> = [
  [/(^|\.)greenhouse\.io$/, "Greenhouse"],
  [/(^|\.)lever\.co$/, "Lever"],
  [/(^|\.)ashbyhq\.com$/, "Ashby"],
  [/(^|\.)workable\.com$/, "Workable"],
  [/(^|\.)smartrecruiters\.com$/, "SmartRecruiters"],
];

/** Multi-tenant boards keep the company in the first path segment. */
const TENANT_IN_PATH = /(^|\.)(?:jobs\.ashbyhq\.com|ashbyhq\.com|greenhouse\.io|lever\.co|apply\.workable\.com|jobs\.smartrecruiters\.com)$/;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Host plus the company slug on shared boards: "jobs.ashbyhq.com/roadrunner". */
export function wallKey(url: string): string {
  const host = hostOf(url);
  if (!host) return "";
  if (!TENANT_IN_PATH.test(host)) return host;
  try {
    const first = new URL(url).pathname.split("/").filter(Boolean)[0] ?? "";
    return first ? `${host}/${first.toLowerCase()}` : host;
  } catch {
    return host;
  }
}

/** Account site from the URL, or a board already seen with a captcha or login wall. */
export function applyWallFor(url: string, learned: ReadonlySet<string> = new Set()): ApplyWall | null {
  const host = hostOf(url);
  if (!host) return null;
  for (const [pattern, site] of ACCOUNT_SITES) {
    if (pattern.test(host)) return { site, kind: "account" };
  }
  const key = wallKey(url);
  if (key && learned.has(key)) return { site: autoApplySite(url) || host, kind: "captcha" };
  return null;
}

/** Name of a board kngfshr can fill without an account, or "". */
export function autoApplySite(url: string): string {
  const host = hostOf(url);
  for (const [pattern, site] of AUTO_APPLY) {
    if (pattern.test(host)) return site;
  }
  return "";
}

/** Ranking nudge: forms kngfshr can fill go up, account walls go down. */
export function applyabilityBonus(url: string): number {
  if (applyWallFor(url)) return -4;
  return autoApplySite(url) ? 3 : 0;
}

/** Summaries saved on failed applications that mean "this board walls automated applies". */
export const WALL_SUMMARY = /captcha|sign-in closed|asked for a login|create an account|asked to create an account|sign in required/i;

/** Upfront reply: the student applies on the site; kngfshr offers what it can do. */
export function applyWallText(wall: ApplyWall, job: { title: string; company: string; url: string }): string {
  const what = [job.title.trim() && `*${job.title.trim()}*`, job.company.trim() && `at ${job.company.trim()}`].filter(Boolean).join(" ") || "This job";
  const why =
    wall.kind === "account"
      ? `needs an account on ${wall.site}, so I can't apply for you there.`
      : `is on a ${wall.site} board that stopped my last try with a captcha or sign-in, so I can't apply for you there.`;
  return [
    `🔒 ${what} ${why} Nothing was submitted.`,
    `Apply yourself here:\n${job.url}`,
    "Want help? Reply to this message with *cover note* and I'll draft one, or *prep answers* and I'll help with their questions.",
  ].join("\n\n");
}
