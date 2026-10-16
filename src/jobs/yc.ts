import type { SearchHit } from "../types.js";
import { loadYcCatalog, ycCompanyByName } from "./yc-catalog.js";
import type { YcPublicCompany } from "./yc-sheet.js";

export interface YcRole {
  title: string;
  url: string;
  company: string;
  location: string;
  salary: string;
  employmentType: string;
}

const MAX_COMPANIES = 4;
const MAX_ROLES = 12;

export function wantsYcBlob(text: string): boolean {
  return /\byc\b|y combinator|startup/i.test(text);
}

export function isStartupResult(listing: { url: string; siteName: string }): boolean {
  if (/ycombinator\.com\/companies\/|workatastartup\.com/i.test(listing.url)) return true;
  return ycCompanyByName(listing.siteName) !== null;
}

/** Roles from a YC jobs page or a Work at a Startup company page. Account login URLs are dropped. */
export function parseYcJobsHtml(html: string): YcRole[] {
  const data = readDataPage(html);
  if (!data) return [];
  const props = asRecord(data.props);
  if (!props) return [];
  const fromJobs = rolesFromPostings(arrayOf(props.jobPostings));
  if (fromJobs.length > 0) return fromJobs;
  const company = asRecord(props.company);
  if (!company) return [];
  return rolesFromWaas(stringOf(company.name), arrayOf(company.jobs));
}

export function ycTargets(input: { company: string; titles: readonly string[]; startupOnly?: boolean }): YcPublicCompany[] {
  const named = input.company ? ycCompanyByName(input.company) : null;
  if (named) return [named];
  if (!input.startupOnly && !wantsYcBlob(`${input.company} ${input.titles.join(" ")}`)) return [];
  const titles = input.titles.map((title) => title.toLowerCase());
  const scored = loadYcCatalog().map((company) => ({
    company,
    score: company.sampleRoles.reduce(
      (sum, role) => sum + (titles.some((title) => tokenOverlap(role, title) > 0.5) ? 1 : 0),
      0,
    ),
  }));
  const matched = scored.filter((item) => item.score > 0).sort((left, right) => right.score - left.score);
  return (matched.length > 0 ? matched : scored).slice(0, MAX_COMPANIES).map((item) => item.company);
}

/**
 * Live roles from ycombinator.com/companies/<slug>/jobs, then workatastartup.com.
 * When both pages are empty, the public catalog's sample roles are used.
 * Titles that are not on the fetched page are not invented as extra live jobs.
 */
export async function collectYcRoles(input: {
  company: string;
  titles: readonly string[];
  now: number;
  startupOnly?: boolean;
  fetchPage?: (url: string) => Promise<string>;
  fetchImpl?: typeof fetch;
}): Promise<SearchHit[]> {
  const targets = ycTargets(input);
  if (targets.length === 0) return [];
  const hits: SearchHit[] = [];
  for (const company of targets) {
    const ycUrl = `https://www.ycombinator.com/companies/${company.slug}/jobs`;
    let roles = parseYcJobsHtml(await fetchYcHtml(ycUrl, input.fetchPage, input.fetchImpl));
    if (roles.length === 0) {
      const waas = `https://www.workatastartup.com/companies/${company.slug}`;
      roles = parseYcJobsHtml(await fetchYcHtml(waas, input.fetchPage, input.fetchImpl));
    }
    if (roles.length === 0) roles = catalogRoles(company);
    for (const role of pickRoles(roles, input.titles)) hits.push(toHit(role, company.name, input.now));
  }
  return hits;
}

function catalogRoles(company: YcPublicCompany): YcRole[] {
  return company.sampleRoles
    .map((title) => title.replace(/\s+/g, " ").trim())
    .filter((title) => title.length > 0)
    .map((title) => ({
      title,
      url: `https://www.ycombinator.com/companies/${encodeURIComponent(company.slug)}/jobs?role=${encodeURIComponent(title)}`,
      company: company.name,
      location: company.location,
      salary: "",
      employmentType: "",
    }));
}

export async function fetchYcHtml(
  url: string,
  fetchPage?: (url: string) => Promise<string>,
  fetchImpl?: typeof fetch,
): Promise<string> {
  if (fetchPage) {
    try {
      const html = await fetchPage(url);
      if (parseYcJobsHtml(html).length > 0) return html;
    } catch {
      // The Fetch API missed this page. A direct GET is the fallback.
    }
  }
  if (!fetchImpl) return "";
  try {
    const response = await fetchImpl(url, { redirect: "follow" });
    if (!response.ok) return "";
    return await response.text();
  } catch {
    return "";
  }
}

function pickRoles(roles: readonly YcRole[], titles: readonly string[]): YcRole[] {
  const wanted = titles.map((title) => title.trim()).filter((title) => tokens(title).length > 0);
  if (wanted.length === 0) return roles.slice(0, MAX_ROLES);
  return roles.filter((role) => wanted.some((title) => tokenOverlap(role.title, title) > 0.5)).slice(0, MAX_ROLES);
}

function toHit(role: YcRole, companyName: string, now: number): SearchHit {
  const location = role.location.replace(/\s+/g, " ").trim();
  return {
    title: role.title.replace(/\s+/g, " ").trim(),
    siteName: role.company || companyName,
    url: role.url,
    snippet: `Open on the YC jobs page. ${location}`.trim(),
    posted: new Date(now).toISOString(),
    atsOpen: true,
  };
}

function rolesFromPostings(items: readonly unknown[]): YcRole[] {
  const roles: YcRole[] = [];
  for (const item of items) {
    const row = asRecord(item);
    if (!row) continue;
    const title = stringOf(row.title);
    const rawUrl = stringOf(row.url);
    if (!title || !rawUrl) continue;
    const url = absoluteUrl(rawUrl, "https://www.ycombinator.com");
    if (!url || /account\.ycombinator\.com/i.test(url)) continue;
    roles.push({
      title,
      url,
      company: stringOf(row.companyName),
      location: stringOf(row.location),
      salary: stringOf(row.salaryRange),
      employmentType: stringOf(row.type),
    });
  }
  return roles;
}

function rolesFromWaas(company: string, items: readonly unknown[]): YcRole[] {
  const roles: YcRole[] = [];
  for (const item of items) {
    const row = asRecord(item);
    if (!row) continue;
    const id = stringOf(row.id);
    const title = stringOf(row.title);
    if (!title || !/^\d+$/.test(id)) continue;
    roles.push({
      title,
      url: `https://www.workatastartup.com/jobs/${id}`,
      company,
      location: stringOf(row.location),
      salary: stringOf(row.salaryRange),
      employmentType: stringOf(row.jobType),
    });
  }
  return roles;
}

function readDataPage(html: string): Record<string, unknown> | null {
  const match = /data-page="([^"]+)"/.exec(html);
  const raw = match?.[1];
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(decodeHtml(raw));
    return asRecord(parsed);
  } catch {
    return null;
  }
}

function decodeHtml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function absoluteUrl(value: string, base: string): string {
  try {
    return new URL(value, base).toString();
  } catch {
    return "";
  }
}

function tokenOverlap(title: string, wanted: string): number {
  const need = tokens(wanted);
  if (need.length === 0) return 0;
  const got = new Set(tokens(title));
  return need.filter((token) => got.has(token)).length / need.length;
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(
      (part) =>
        part.length > 1 &&
        part !== "startup" &&
        part !== "startups" &&
        part !== "yc" &&
        part !== "ycombinator" &&
        part !== "combinator" &&
        part !== "jobs" &&
        part !== "job",
    );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}
