import { assertNever } from "../assert-never.js";
import { extraEmployerNames, extraIncludeDomains } from "../harness/runtime-config.js";
import { BOARD_ROWS } from "./board-catalog.js";
import { ycEmployerPhrases, ycPhraseWords } from "./yc-catalog.js";

/** Fold legal suffixes so Bloomberg LP and Bloomberg L.P. are the same employer. */
export function employerKey(value: string): string {
  const key = value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(?:l\.?\s*p\.?|lp|llc|inc\.?|ltd\.?|limited|corp\.?|corporation|plc|co\.?|company|group)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return ALIASES[key] ?? key;
}

export type Industry = "finance" | "fintech" | "tech" | "banking" | "consulting" | "finance and tech";

/** Avature SearchJobs is the board. Other ATS kinds can be added the same way. */
export interface EmployerAts {
  kind: "avature";
  searchUrl: string;
}

interface Employer {
  /** Hosts for a site: query on the official careers search. */
  searchHosts: readonly string[];
  /** Greenhouse, Lever, Ashby, and SmartRecruiters board slug. */
  boardSlug: string;
  /** The employer's own applicant board, when it is not Greenhouse, Lever, Ashby, or SmartRecruiters. */
  ats?: EmployerAts;
  ownsHost(host: string): boolean;
}

const ALIASES: Readonly<Record<string, string>> = {
  gs: "goldman sachs",
  facebook: "meta",
  alphabet: "google",
  aws: "amazon",
  "ernst and young": "ey",
  "jp morgan": "jpmorgan",
  "j p morgan": "jpmorgan",
  "jpmorgan chase": "jpmorgan",
};

const EMPLOYERS: Readonly<Record<string, Employer>> = {
  bloomberg: {
    searchHosts: ["bloomberg.avature.net", "bloomberg.com"],
    boardSlug: "bloomberg",
    ats: { kind: "avature", searchUrl: "https://bloomberg.avature.net/careers/SearchJobs" },
    ownsHost: (host) => onHost(host, "bloomberg.com") || (host.endsWith(".avature.net") && host.includes("bloomberg")),
  },
  "goldman sachs": {
    searchHosts: ["higher.gs.com", "goldmansachs.com"],
    boardSlug: "goldmansachs",
    ownsHost: (host) => onHost(host, "higher.gs.com") || onHost(host, "goldmansachs.com"),
  },
};

/**
 * Employers a student can name without "at" or "from". Lowercase phrase to display label.
 * Ordinary words stay out, so "visa" or "target" is never forced into a company.
 */
const EMPLOYER_NAMES: ReadonlyArray<[string, string]> = [
  ["goldman sachs", "Goldman Sachs"],
  ["gs", "Goldman Sachs"],
  ["jp morgan", "JPMorgan"],
  ["jpmorgan", "JPMorgan"],
  ["jpmorgan chase", "JPMorgan"],
  ["morgan stanley", "Morgan Stanley"],
  ["bank of america", "Bank of America"],
  ["citi", "Citi"],
  ["citigroup", "Citi"],
  ["barclays", "Barclays"],
  ["hsbc", "HSBC"],
  ["bloomberg", "Bloomberg"],
  ["blackrock", "BlackRock"],
  ["kpmg", "KPMG"],
  ["pwc", "PwC"],
  ["deloitte", "Deloitte"],
  ["ey", "EY"],
  ["ernst & young", "EY"],
  ["ernst and young", "EY"],
  ["accenture", "Accenture"],
  ["mckinsey", "McKinsey"],
  ["bcg", "BCG"],
  ["boston consulting group", "BCG"],
  ["bain", "Bain"],
  ["google", "Google"],
  ["alphabet", "Google"],
  ["deepmind", "DeepMind"],
  ["microsoft", "Microsoft"],
  ["amazon", "Amazon"],
  ["aws", "Amazon"],
  ["meta", "Meta"],
  ["facebook", "Meta"],
  ["apple", "Apple"],
  ["netflix", "Netflix"],
  ["nvidia", "NVIDIA"],
  ["ibm", "IBM"],
  ["oracle", "Oracle"],
  ["salesforce", "Salesforce"],
  ["stripe", "Stripe"],
  ["shopify", "Shopify"],
  ["spotify", "Spotify"],
  ["shell", "Shell"],
  ["uber", "Uber"],
  ["airbnb", "Airbnb"],
  ["tesla", "Tesla"],
  ["intel", "Intel"],
  ["samsung", "Samsung"],
  ["unilever", "Unilever"],
  ["nestle", "Nestlé"],
  ["nestlé", "Nestlé"],
  ["notion", "Notion"],
  ["gitlab", "GitLab"],
  ["github", "GitHub"],
  ["monzo", "Monzo"],
  ["revolut", "Revolut"],
  ["intercom", "Intercom"],
  ["paystack", "Paystack"],
  ["flutterwave", "Flutterwave"],
  ["kuda", "Kuda"],
  ["andela", "Andela"],
  ["interswitch", "Interswitch"],
  ["piggyvest", "PiggyVest"],
  ["cowrywise", "Cowrywise"],
  ["jumia", "Jumia"],
  ["moniepoint", "Moniepoint"],
  ["opay", "OPay"],
  ["dangote", "Dangote"],
  ["gtbank", "GTBank"],
  ["gtco", "GTBank"],
  ["access bank", "Access Bank"],
  ["mtn", "MTN"],
  ["safaricom", "Safaricom"],
];

const LONGEST_EMPLOYER_WORDS = Math.max(...EMPLOYER_NAMES.map(([name]) => name.split(" ").length));
const EMPLOYER_LABELS = new Map(EMPLOYER_NAMES);

/** The known employer that starts at `index`, longest name first. Tokens are lowercase. */
export function knownEmployerAt(tokens: readonly string[], index: number): { label: string; words: number } | null {
  const extra = extraEmployerNames();
  const extraWords = extra.reduce((max, [name]) => Math.max(max, name.split(" ").length), 1);
  const span = Math.min(Math.max(LONGEST_EMPLOYER_WORDS, extraWords, ycPhraseWords()), tokens.length - index);
  for (let words = span; words >= 1; words -= 1) {
    const phrase = tokens.slice(index, index + words).join(" ");
    const label = EMPLOYER_LABELS.get(phrase);
    if (label) return { label, words };
  }
  for (let words = span; words >= 1; words -= 1) {
    const phrase = tokens.slice(index, index + words).join(" ");
    const label = extra.find(([name]) => name === phrase)?.[1];
    if (label) return { label, words };
  }
  const seeded = ycEmployerPhrases();
  for (let words = span; words >= 1; words -= 1) {
    const label = seeded.get(tokens.slice(index, index + words).join(" "));
    if (label) return { label, words };
  }
  return null;
}

export function isKnownEmployer(name: string): boolean {
  const key = name.trim().toLowerCase();
  return EMPLOYER_LABELS.has(key) || extraEmployerNames().some(([phrase]) => phrase === key) || ycEmployerPhrases().has(key);
}

/** "kpmg" to "KPMG". Unknown names keep the student's own spelling. */
export function employerLabel(name: string): string {
  const key = name.trim().toLowerCase();
  return EMPLOYER_LABELS.get(key) ?? extraEmployerNames().find(([phrase]) => phrase === key)?.[1] ?? ycEmployerPhrases().get(key) ?? name.trim();
}

export function officialSearchHosts(company: string): readonly string[] {
  const key = employerKey(company);
  const known = EMPLOYERS[key]?.searchHosts ?? [];
  const curated = curatedHosts.get(key) ?? [];
  return [...new Set([...known, ...curated, ...extraIncludeDomains(key)])];
}

export function boardSlugFor(company: string): string {
  const known = EMPLOYERS[employerKey(company)]?.boardSlug;
  if (known) return known;
  const slug = company.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return slug.length >= 2 ? slug : "";
}

/** The company's own site: a known careers host, or its name as a .com domain. */
export function isEmployerHost(host: string, company: string): boolean {
  const key = employerKey(company);
  if (!key) return false;
  const clean = bareHost(host);
  const known = EMPLOYERS[key];
  if (known?.ownsHost(clean)) return true;
  if ((curatedHosts.get(key) ?? []).some((host) => onHost(clean, host))) return true;
  if (known) return false;
  return onHost(clean, `${key.replace(/\s+/g, "")}.com`);
}

/** Any employer careers host this bot knows, for ranking a link when no company was asked for. */
export function isKnownEmployerHost(host: string): boolean {
  const clean = bareHost(host);
  if (Object.values(EMPLOYERS).some((employer) => employer.ownsHost(clean))) return true;
  for (const hosts of curatedHosts.values()) {
    if (hosts.some((domain) => onHost(clean, domain))) return true;
  }
  return false;
}

const curatedHosts = new Map<string, string[]>();
for (const row of BOARD_ROWS) {
  const key = employerKey(row.name);
  const hosts = curatedHosts.get(key) ?? [];
  if (!hosts.includes(row.host)) hosts.push(row.host);
  if (!curatedHosts.has(key)) curatedHosts.set(key, hosts);
}

/** Goldman's higher.gs.com is always a role page. goldmansachs.com counts only under a careers path. */
export function isOfficialCareersPage(host: string, onCareersPath: boolean): boolean {
  const clean = bareHost(host);
  if (onHost(clean, "higher.gs.com")) return true;
  return onHost(clean, "goldmansachs.com") && onCareersPath;
}

function bareHost(host: string): string {
  return host.replace(/^www\./, "").toLowerCase();
}

function onHost(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** Bloomberg's Avature SearchJobs board, when this employer uses one. */
export function avatureBoard(company: string): EmployerAts | null {
  const ats = EMPLOYERS[employerKey(company)]?.ats;
  if (!ats) return null;
  switch (ats.kind) {
    case "avature":
      return ats;
    default:
      return assertNever(ats.kind);
  }
}

export function knownIndustry(value: string): Industry | null {
  switch (value) {
    case "finance":
    case "fintech":
    case "tech":
    case "banking":
    case "consulting":
    case "finance and tech":
      return value;
    default:
      return null;
  }
}

/** Employers searched when the student names a sector and no single company. */
export function employersInIndustry(industry: string): readonly string[] {
  const known = knownIndustry(industry);
  if (!known) return [];
  switch (known) {
    case "finance":
      return ["Goldman Sachs", "JPMorgan", "Morgan Stanley", "Barclays", "HSBC", "Citi", "Bloomberg", "BlackRock"];
    case "banking":
      return ["Goldman Sachs", "JPMorgan", "Morgan Stanley", "Barclays", "HSBC", "Citi"];
    case "fintech":
      return ["Monzo", "Revolut", "Stripe", "Paystack", "Flutterwave", "Kuda"];
    case "tech":
      return ["Google", "Microsoft", "Amazon", "Meta", "Apple", "NVIDIA"];
    case "consulting":
      return ["KPMG", "PwC", "Deloitte", "EY", "McKinsey", "BCG", "Bain", "Accenture"];
    case "finance and tech":
      return ["Bloomberg", "Goldman Sachs", "JPMorgan", "BlackRock", "Monzo", "Revolut", "Stripe", "Google"];
    default:
      return assertNever(known);
  }
}
