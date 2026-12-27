import { assertNever } from "../assert-never.js";
import { normalizeFields, type NeededField } from "./form.js";
import { isAvatureJobDetail } from "./search.js";
import { asRecord, stringField } from "../sources/json.js";
import { readJobPage, type ApplicationForm, type JobPage } from "../web/tools.js";

/** Plain HTTP budget for a job page or an ATS API. WebTools is only the fallback. */
export const PAGE_FETCH_TIMEOUT_MS = 10_000;

export const PAGE_USER_AGENT =
  "Mozilla/5.0 (compatible; kngfshr/0.1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

const HTML_ACCEPT = "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8";
const JSON_ACCEPT = "application/json";

const UNREADABLE_TITLE =
  /^(?:just a moment\.{0,3}|one moment\.{0,3}|just a second\.{0,3}|please wait\.{0,3}|loading\.{0,3}|attention required|access denied|forbidden|not found|untitled(?: role)?|error|403|404|500|cloudflare|checking your browser|enable javascript|javascript (?:is )?required)$/i;

export interface FastJobPage {
  page: JobPage;
  fields: NeededField[];
}

type AtsKind = "greenhouse" | "lever" | "ashby" | "workable" | "smartrecruiters" | "bamboohr";

interface AtsTarget {
  kind: AtsKind;
  board: string;
  id: string;
  apiUrls: string[];
}

/**
 * Read a posting without a browser: the ATS's own API when the URL is one we know,
 * otherwise the HTML (JSON-LD JobPosting, then Open Graph / meta). Null means the
 * page is a JS shell or a block page, and the caller should use WebTools.
 */
export async function readJobPageFast(url: string, fetchImpl?: typeof fetch): Promise<FastJobPage | null> {
  const fetchPage = fetchImpl ?? globalThis.fetch.bind(globalThis);
  const target = atsTarget(url);
  if (target) {
    for (const apiUrl of target.apiUrls) {
      const body = await fetchJson(apiUrl, fetchPage);
      if (body === null) continue;
      const parsed = parseAts(target, body, url);
      if (parsed && isReadableTitle(parsed.page.title)) return parsed;
    }
  }
  const html = await fetchText(url, fetchPage);
  if (!html) return null;
  const parsed = parseDocument(html, url);
  const followed = await followAvatureApply(html, url, fetchPage, parsed);
  const page = followed ?? parsed;
  if (!page || !isReadableTitle(page.page.title)) return null;
  if (page.fields.length > 0 || !isAvatureHost(url)) return page;
  const fields = fieldsFromHtml(html);
  return fields.length > 0 ? { ...page, fields } : page;
}

export function applicationFromFast(fast: FastJobPage): ApplicationForm {
  return {
    ...fast.page,
    blocker: "none",
    blockerNote: "",
    fields: fast.fields,
  };
}

/** A partial WebTools result is worth saving when it already has a real title. */
export function pageFromPartial(result: unknown, pageUrl: string): JobPage | null {
  if (!result || typeof result !== "object") return null;
  const page = readJobPage(result, pageUrl);
  if (!isReadableTitle(page.title)) return null;
  return page;
}

export function isReadableTitle(title: string): boolean {
  const text = title.replace(/\s+/g, " ").trim();
  if (text.length < 2 || /^\d+$/.test(text)) return false;
  return !UNREADABLE_TITLE.test(text);
}

/**
 * Turn a fetched page or browser page text into a posting.
 * HTML and JSON-LD use the same parsers as the fast path. Plain text uses the first heading.
 */
export function jobPageFromContent(text: string, pageUrl: string): JobPage | null {
  const parsed = parseDocument(text, pageUrl);
  if (parsed && isReadableTitle(parsed.page.title)) return parsed.page;
  return pageFromPlain(text, pageUrl);
}

export function applicationFromPage(page: JobPage): ApplicationForm {
  return { ...page, blocker: "none", blockerNote: "", fields: [] };
}

function pageFromPlain(text: string, pageUrl: string): JobPage | null {
  const withoutScripts = text.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const stripped = withoutScripts.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const source = stripped.length >= 40 ? stripped : text.replace(/\s+/g, " ").trim();
  if (source.length < 40) return null;
  const heading = text.match(/^#{1,3}\s+(.+)$/m)?.[1]?.trim() ?? "";
  const title = (heading || source.split(/(?<=[.!?])\s/)[0] || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!isReadableTitle(title) || title.length > 120) return null;
  let host = "";
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, "");
  } catch {
    host = "";
  }
  return {
    title,
    company: host,
    location: "",
    remote: "",
    deadline: "",
    requirements: source.slice(0, 1_500),
    eligibility: "",
    salary: "",
    applyUrl: pageUrl,
    pageUrl,
  };
}

function parseAts(target: AtsTarget, body: unknown, pageUrl: string): FastJobPage | null {
  switch (target.kind) {
    case "greenhouse":
      return parseGreenhouse(body, pageUrl, target.board);
    case "lever":
      return parseLever(body, pageUrl, target.board);
    case "ashby":
      return parseAshby(body, pageUrl, target.board, target.id);
    case "workable":
      return parseWorkable(body, pageUrl, target.board, target.id);
    case "smartrecruiters":
      return parseSmartRecruiters(body, pageUrl, target.board);
    case "bamboohr":
      return parseBamboo(body, pageUrl, target.board);
    default:
      return assertNever(target.kind);
  }
}

function atsTarget(raw: string): AtsTarget | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean).map(decodePart);
  if (host.endsWith("greenhouse.io")) return greenhouseTarget(host, parts);
  if (host === "jobs.lever.co" || host === "jobs.eu.lever.co") return leverTarget(host, parts);
  if (host === "jobs.ashbyhq.com") return ashbyTarget(parts);
  if (host === "apply.workable.com" || host.endsWith(".workable.com")) return workableTarget(host, parts);
  if (host === "jobs.smartrecruiters.com") return smartRecruitersTarget(parts);
  if (host.endsWith(".bamboohr.com")) return bambooTarget(host, parts);
  return null;
}

function greenhouseTarget(host: string, parts: string[]): AtsTarget | null {
  const jobsAt = parts.indexOf("jobs");
  const board = jobsAt > 0 ? parts[jobsAt - 1] ?? "" : "";
  const id = jobsAt >= 0 ? parts[jobsAt + 1] ?? "" : "";
  if (!slug(board) || !/^\d+$/.test(id)) return null;
  const eu = host.endsWith(".eu.greenhouse.io");
  const roots = eu
    ? ["https://boards-api.eu.greenhouse.io", "https://boards-api.greenhouse.io"]
    : ["https://boards-api.greenhouse.io", "https://boards-api.eu.greenhouse.io"];
  return {
    kind: "greenhouse",
    board,
    id,
    apiUrls: roots.map(
      (root) => `${root}/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(id)}?questions=true`,
    ),
  };
}

function leverTarget(host: string, parts: string[]): AtsTarget | null {
  const board = parts[0] ?? "";
  const id = parts[1] ?? "";
  if (!slug(board) || !postingId(id)) return null;
  const eu = host === "jobs.eu.lever.co";
  const roots = eu ? ["https://api.eu.lever.co", "https://api.lever.co"] : ["https://api.lever.co", "https://api.eu.lever.co"];
  return {
    kind: "lever",
    board,
    id,
    apiUrls: roots.map((root) => `${root}/v0/postings/${encodeURIComponent(board)}/${encodeURIComponent(id)}`),
  };
}

function ashbyTarget(parts: string[]): AtsTarget | null {
  const board = parts[0] ?? "";
  const id = parts[1] ?? "";
  if (!slug(board) || !postingId(id)) return null;
  return {
    kind: "ashby",
    board,
    id,
    apiUrls: [`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board)}`],
  };
}

function workableTarget(host: string, parts: string[]): AtsTarget | null {
  let account = "";
  let code = "";
  if (host === "apply.workable.com") {
    account = parts[0] ?? "";
    code = parts[1] === "j" ? parts[2] ?? "" : "";
  } else {
    account = host.replace(/\.workable\.com$/, "");
    code = parts[0] === "j" ? parts[1] ?? "" : "";
  }
  if (!slug(account) || account === "apply" || !postingId(code)) return null;
  return {
    kind: "workable",
    board: account,
    id: code,
    apiUrls: [
      `https://apply.workable.com/api/v2/accounts/${encodeURIComponent(account)}/jobs/${encodeURIComponent(code)}`,
      `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(account)}`,
    ],
  };
}

function smartRecruitersTarget(parts: string[]): AtsTarget | null {
  const company = parts[0] ?? "";
  const id = parts[1] ?? "";
  if (!slug(company) || !postingId(id)) return null;
  return {
    kind: "smartrecruiters",
    board: company,
    id,
    apiUrls: [`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(company)}/postings/${encodeURIComponent(id)}`],
  };
}

function bambooTarget(host: string, parts: string[]): AtsTarget | null {
  const board = host.replace(/\.bamboohr\.com$/, "");
  const id = parts[0] === "careers" ? parts[1] ?? "" : "";
  if (!/^[a-z0-9-]+$/i.test(board) || board === "www" || !/^\d+$/.test(id)) return null;
  return {
    kind: "bamboohr",
    board,
    id,
    apiUrls: [`https://${board}.bamboohr.com/careers/${encodeURIComponent(id)}/detail`],
  };
}

function parseGreenhouse(body: unknown, pageUrl: string, board: string): FastJobPage | null {
  const record = asRecord(body);
  if (!record) return null;
  const title = stringField(record, "title");
  if (!title) return null;
  const location = asRecord(record.location);
  const place = location ? stringField(location, "name") : "";
  return {
    page: jobPage({
      title,
      company: stringField(record, "company_name") || labelFromSlug(board),
      location: place,
      remote: remoteWord(place),
      deadline: stringField(record, "application_deadline"),
      requirements: stringField(record, "content"),
      applyUrl: stringField(record, "absolute_url") || pageUrl,
      pageUrl,
      posted: textValue(record.updated_at) || textValue(record.first_published),
    }),
    fields: greenhouseFields(record.questions),
  };
}

function parseLever(body: unknown, pageUrl: string, board: string): FastJobPage | null {
  const record = asRecord(body);
  if (!record) return null;
  const title = stringField(record, "text");
  if (!title) return null;
  const categories = asRecord(record.categories);
  const place = categories ? stringField(categories, "location") : "";
  const workplace = stringField(record, "workplaceType");
  return {
    page: jobPage({
      title,
      company: labelFromSlug(board),
      location: place,
      remote: remoteWord(workplace || place),
      requirements: stringField(record, "descriptionPlain") || stringField(record, "description"),
      applyUrl: stringField(record, "applyUrl") || stringField(record, "hostedUrl") || pageUrl,
      pageUrl,
      posted: textValue(record.createdAt),
    }),
    fields: [],
  };
}

function parseAshby(body: unknown, pageUrl: string, board: string, id: string): FastJobPage | null {
  const record = asRecord(body);
  const jobs = record ? objectList(record.jobs) : null;
  if (!jobs) return null;
  const job = jobs.find((item) => {
    const jobId = textValue(item.id);
    return jobId === id || stringField(item, "jobUrl").includes(id) || stringField(item, "applyUrl").includes(id);
  });
  if (!job) return null;
  const title = stringField(job, "title");
  if (!title) return null;
  const remote = job.isRemote === true;
  return {
    page: jobPage({
      title,
      company: labelFromSlug(board),
      location: stringField(job, "location"),
      remote: remote ? "remote" : remoteWord(stringField(job, "workplaceType")),
      requirements: stringField(job, "descriptionPlain") || stringField(job, "descriptionHtml"),
      applyUrl: stringField(job, "applyUrl") || stringField(job, "jobUrl") || pageUrl,
      pageUrl,
      posted: textValue(job.publishedDate) || textValue(job.publishedAt),
    }),
    fields: [],
  };
}

function parseWorkable(body: unknown, pageUrl: string, account: string, shortcode: string): FastJobPage | null {
  const record = asRecord(body);
  if (!record) return null;
  const jobs = objectList(record.jobs);
  const job = jobs ? jobs.find((item) => stringField(item, "shortcode") === shortcode) ?? null : record;
  if (!job || (jobs && stringField(job, "shortcode") !== shortcode)) return null;
  const title = stringField(job, "title") || stringField(job, "full_title");
  if (!title) return null;
  const location = asRecord(job.location);
  const city = location ? stringField(location, "city") : stringField(job, "city");
  const country = location ? stringField(location, "country") : stringField(job, "country");
  const telecommuting = job.telecommuting === true || location?.telecommuting === true;
  return {
    page: jobPage({
      title,
      company: stringField(record, "name") || labelFromSlug(account),
      location: [city, country].filter(Boolean).join(", "),
      remote: telecommuting ? "remote" : "unknown",
      requirements: stringField(job, "description") || stringField(job, "requirements"),
      applyUrl: stringField(job, "application_url") || stringField(job, "url") || pageUrl,
      pageUrl,
      posted: textValue(job.created_at) || textValue(job.published_on),
    }),
    fields: [],
  };
}

function parseSmartRecruiters(body: unknown, pageUrl: string, companyId: string): FastJobPage | null {
  const record = asRecord(body);
  if (!record) return null;
  const title = stringField(record, "name") || stringField(record, "title");
  if (!title) return null;
  const company = asRecord(record.company);
  const location = asRecord(record.location);
  const place = location
    ? stringField(location, "fullLocation") ||
      [stringField(location, "city"), stringField(location, "country")].filter(Boolean).join(", ")
    : "";
  const remote = location?.remote === true;
  const hybrid = location?.hybrid === true;
  return {
    page: jobPage({
      title,
      company: (company && stringField(company, "name")) || labelFromSlug(companyId),
      location: place,
      remote: remote ? "remote" : hybrid ? "hybrid" : "unknown",
      requirements: smartRecruitersText(record),
      applyUrl: pageUrl,
      pageUrl,
      posted: textValue(record.releasedDate),
    }),
    fields: [],
  };
}

function parseBamboo(body: unknown, pageUrl: string, board: string): FastJobPage | null {
  const opening = bambooOpening(body);
  if (!opening) return null;
  const title = stringField(opening, "jobOpeningName") || stringField(opening, "title");
  if (!title) return null;
  const ats = asRecord(opening.atsLocation);
  const location = asRecord(opening.location);
  const place = ats
    ? [stringField(ats, "city"), stringField(ats, "country") || stringField(ats, "state")].filter(Boolean).join(", ")
    : location
      ? [stringField(location, "city"), stringField(location, "state")].filter(Boolean).join(", ")
      : "";
  return {
    page: jobPage({
      title,
      company: labelFromSlug(board),
      location: place,
      remote: opening.isRemote === true ? "remote" : remoteWord(place),
      requirements: stringField(opening, "description"),
      applyUrl: stringField(opening, "jobOpeningShareUrl") || pageUrl,
      pageUrl,
      posted: textValue(opening.datePosted),
    }),
    fields: [],
  };
}

function bambooOpening(body: unknown): Record<string, unknown> | null {
  const record = asRecord(body);
  if (!record) return null;
  const result = asRecord(record.result);
  if (result) return asRecord(result.jobOpening) ?? result;
  return record;
}

function smartRecruitersText(job: Record<string, unknown>): string {
  const ad = asRecord(job.jobAd);
  const sections = ad ? asRecord(ad.sections) : null;
  if (!sections) return stringField(job, "description");
  const parts: string[] = [];
  for (const key of ["jobDescription", "qualifications", "additionalInformation"]) {
    const section = asRecord(sections[key]);
    if (section) parts.push(stringField(section, "text"));
  }
  return parts.filter(Boolean).join("\n");
}

/** Greenhouse puts choices under fields[].values[].label. */
function greenhouseOptions(record: Record<string, unknown>): string[] {
  const inputs = Array.isArray(record.fields) ? record.fields : [];
  const labels: string[] = [];
  for (const input of inputs) {
    const values = asRecord(input)?.values;
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      const label = stringField(asRecord(value) ?? {}, "label");
      if (label) labels.push(label);
    }
  }
  // A country/nationality/location list is matched by the student's typed answer (name or dial code),
  // so keep every option rather than truncating one whose entry sits deep in alphabetical order.
  const label = stringField(record, "label");
  if (/\b(country|nationality|citizenship|residence|location)\b/i.test(label)) return labels;
  return labels.slice(0, 20);
}

function greenhouseFields(value: unknown): NeededField[] {
  if (!Array.isArray(value)) return [];
  const shaped: Array<{ key: string; label: string; required: boolean; options?: string[]; multi?: boolean }> = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const label = stringField(record, "label");
    if (!label) continue;
    const options = greenhouseOptions(record);
    // Greenhouse marks a checkbox group as multi_value_multi_select.
    const inputs = Array.isArray(record.fields) ? record.fields : [];
    const multi = inputs.some((input) => /multi_select/i.test(stringField(asRecord(input) ?? {}, "type")));
    shaped.push({
      key: keyFromLabel(label),
      label,
      required: record.required !== false,
      ...(options.length > 0 ? { options } : {}),
      ...(multi && options.length > 0 ? { multi: true } : {}),
    });
  }
  return normalizeFields(shaped);
}

function keyFromLabel(label: string): string {
  const text = label.toLowerCase();
  if (/\be-?mail\b/.test(text)) return "email";
  if (/\b(phone|mobile)\b/.test(text)) return "phone";
  if (/\b(resume|curriculum vitae|\bcv\b)\b/.test(text)) return "cv";
  if (/\b(first name|last name|full name|your name)\b/.test(text) || text === "name") return "name";
  if (/\b(school|university|college)\b/.test(text)) return "school";
  if (/\b(course|major|field of study|programme|program)\b/.test(text)) return "course";
  if (/\bgraduat/.test(text)) return "graduation_year";
  if (/\b(education|degree|qualification)\b/.test(text)) return "level";
  if (/\b(city|location)\b/.test(text)) return "location";
  if (/\bskills?\b/.test(text)) return "skills";
  return "other";
}

function parseDocument(text: string, pageUrl: string): FastJobPage | null {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const fromJson = jobPostingPage(JSON.parse(trimmed) as unknown, pageUrl);
      if (fromJson) return { page: fromJson, fields: [] };
    } catch {
      // Fall through to the HTML parsers.
    }
  }
  const fromLd = jobPostingPage(extractJobPostings(text), pageUrl);
  if (fromLd) return { page: fromLd, fields: [] };
  const fromMeta = metaPage(text, pageUrl);
  return fromMeta ? { page: fromMeta, fields: [] } : null;
}

function extractJobPostings(html: string): unknown[] {
  const found: unknown[] = [];
  const pattern = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      collectJobPostings(JSON.parse(raw) as unknown, found);
    } catch {
      // A broken script does not hide a later JobPosting block.
    }
  }
  return found;
}

function collectJobPostings(value: unknown, found: unknown[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectJobPostings(item, found);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  if (isJobPosting(record["@type"])) found.push(record);
  if (record["@graph"]) collectJobPostings(record["@graph"], found);
}

function jobPostingPage(value: unknown, pageUrl: string): JobPage | null {
  const records = Array.isArray(value) ? value : [value];
  for (const item of records) {
    const record = asRecord(item);
    if (!record) continue;
    const typed = record["@type"] !== undefined;
    if (typed && !isJobPosting(record["@type"])) continue;
    if (!typed && !record.hiringOrganization && !record.description && !record.datePosted) continue;
    const title = plain(textValue(record.title) || textValue(record.name));
    if (!isReadableTitle(title)) continue;
    const place = placeText(record.jobLocation);
    const remoteType = textValue(record.jobLocationType);
    return jobPage({
      title,
      company: organisationName(record.hiringOrganization),
      location: place,
      remote: /telecommute/i.test(remoteType) ? "remote" : remoteWord(place),
      deadline: textValue(record.validThrough),
      requirements: plain(textValue(record.description)),
      salary: salaryText(record.baseSalary),
      applyUrl: textValue(record.url) || pageUrl,
      pageUrl,
      posted: textValue(record.datePosted),
    });
  }
  return null;
}

function metaPage(html: string, pageUrl: string): JobPage | null {
  const title = plain(metaContent(html, "og:title") || titleText(html));
  const description = plain(metaContent(html, "og:description") || metaContent(html, "description"));
  if (!isReadableTitle(title) || description.length < 20) return null;
  return jobPage({
    title,
    company: plain(metaContent(html, "og:site_name")),
    requirements: description,
    applyUrl: metaContent(html, "og:url") || pageUrl,
    pageUrl,
  });
}

function metaContent(html: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`, "i"),
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) return decodeEntities(match[1]);
  }
  return "";
}

function titleText(html: string): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match?.[1] ? decodeEntities(match[1]) : "";
}

function organisationName(value: unknown): string {
  if (typeof value === "string") return value;
  const record = asRecord(value);
  return record ? stringField(record, "name") : "";
}

function placeText(value: unknown): string {
  const records = Array.isArray(value) ? value : [value];
  for (const item of records) {
    const record = asRecord(item);
    const address = record ? asRecord(record.address) ?? record : null;
    if (!address) continue;
    const country = address.addressCountry;
    const countryName = typeof country === "string" ? country : asRecord(country) ? stringField(asRecord(country) ?? {}, "name") : "";
    const place = [stringField(address, "addressLocality"), stringField(address, "addressRegion"), countryName]
      .filter(Boolean)
      .join(", ");
    if (place) return place;
  }
  return "";
}

function salaryText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return textValue(value);
  const record = asRecord(value);
  if (!record) return "";
  const currency = stringField(record, "currency");
  const inner = asRecord(record.value);
  const amount = inner ? textValue(inner.value) || textValue(inner.minValue) : textValue(record.value);
  const unit = inner ? stringField(inner, "unitText") : stringField(record, "unitText");
  return [currency, amount, unit].filter(Boolean).join(" ");
}

function jobPage(input: Partial<JobPage> & { title: string; pageUrl: string }): JobPage {
  return {
    title: plain(input.title),
    company: plain(input.company ?? ""),
    location: plain(input.location ?? ""),
    remote: input.remote && input.remote !== "unknown" ? input.remote : "unknown",
    deadline: plain(input.deadline ?? ""),
    requirements: plain(input.requirements ?? "").slice(0, 800),
    eligibility: plain(input.eligibility ?? "").slice(0, 400),
    salary: plain(input.salary ?? ""),
    applyUrl: (input.applyUrl || input.pageUrl).trim(),
    pageUrl: input.pageUrl,
    posted: plain(input.posted ?? ""),
  };
}

function remoteWord(value: string): string {
  const text = value.toLowerCase();
  if (!text) return "unknown";
  if (text.includes("hybrid")) return "hybrid";
  if (text.includes("remote") || text.includes("telecommute")) return "remote";
  if (text.includes("onsite") || text.includes("on-site") || text.includes("on site")) return "onsite";
  return "unknown";
}

/**
 * Avature JobDetail pages link to the form with Apply Now.
 * A login href stays on the posting; the filler treats that as a sign-in wall.
 */
async function followAvatureApply(
  html: string,
  pageUrl: string,
  fetchImpl: typeof fetch,
  parsed: FastJobPage | null,
): Promise<FastJobPage | null> {
  if (!parsed || !isAvatureJobDetail(pageUrl)) return parsed;
  const target = avatureApplyTarget(html, pageUrl);
  if (!target || target.login) return parsed;
  const formHtml = await fetchText(target.url, fetchImpl);
  const fields = formHtml ? fieldsFromHtml(formHtml) : [];
  return { page: { ...parsed.page, applyUrl: target.url }, fields };
}

/** The first Apply Now link on an Avature posting. Login links are flagged and not followed. */
export function avatureApplyTarget(html: string, pageUrl: string): { url: string; login: boolean } | null {
  const pattern = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(pattern)) {
    const text = (match[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (!/^(?:apply now|apply)$/i.test(text)) continue;
    const url = absoluteHttp(decodeEntities(match[1] ?? ""), pageUrl);
    if (!url) continue;
    const path = new URL(url).pathname;
    return { url, login: /\/(?:login|signin|sign-in)(?:\/|$)/i.test(path) };
  }
  return null;
}

function isAvatureHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    return host === "avature.net" || host.endsWith(".avature.net");
  } catch {
    return false;
  }
}

function absoluteHttp(href: string, pageUrl: string): string {
  try {
    const url = new URL(href, pageUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

/** Required inputs on an employer form, so the student is asked before confirm. */
export function fieldsFromHtml(html: string): NeededField[] {
  const shaped: Array<{ key: string; label: string; required: boolean }> = [];
  for (const match of html.matchAll(/<(input|textarea|select)\b([^>]*)>/gi)) {
    const tag = (match[1] ?? "").toLowerCase();
    const attrs = match[2] ?? "";
    const type = htmlAttr(attrs, "type").toLowerCase();
    if (tag === "input" && /^(?:hidden|submit|button|reset|image|checkbox|radio)$/.test(type)) continue;
    const required = /\brequired\b/i.test(attrs) || htmlAttr(attrs, "aria-required") === "true";
    if (!required && type !== "email" && type !== "tel" && type !== "file") continue;
    const id = htmlAttr(attrs, "id");
    const label = labelForControl(html, id) || htmlAttr(attrs, "aria-label") || htmlAttr(attrs, "placeholder") || htmlAttr(attrs, "name");
    if (!label) continue;
    shaped.push({ key: keyFromLabel(label), label, required: true });
  }
  return normalizeFields(shaped);
}

function htmlAttr(attrs: string, name: string): string {
  const match = attrs.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i"));
  return match?.[1] ? decodeEntities(match[1]).replace(/\s+/g, " ").trim() : "";
}

function labelForControl(html: string, id: string): string {
  if (!id) return "";
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(new RegExp(`<label\\b[^>]*\\bfor=["']${escaped}["'][^>]*>([\\s\\S]*?)<\\/label>`, "i"));
  return match?.[1] ? decodeEntities(match[1]).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
}

async function fetchJson(url: string, fetchImpl: typeof fetch): Promise<unknown | null> {
  const text = await fetchText(url, fetchImpl, JSON_ACCEPT);
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function fetchText(url: string, fetchImpl: typeof fetch, accept = HTML_ACCEPT): Promise<string | null> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
      headers: {
        "User-Agent": PAGE_USER_AGENT,
        Accept: accept,
      },
    });
    if (!response.ok) return null;
    const text = await response.text();
    return text.slice(0, 1_500_000);
  } catch {
    return null;
  }
}

function objectList(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value)) return null;
  const records = value.filter((item): item is Record<string, unknown> => asRecord(item) !== null);
  return records.length > 0 || value.length === 0 ? records : null;
}

function isJobPosting(value: unknown): boolean {
  if (typeof value === "string") return value.toLowerCase() === "jobposting";
  if (!Array.isArray(value)) return false;
  return value.some((item) => typeof item === "string" && item.toLowerCase() === "jobposting");
}

function plain(value: string): string {
  return decodeEntities(value)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function textValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function labelFromSlug(value: string): string {
  return value
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function slug(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,80}$/i.test(value);
}

function postingId(value: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/.test(value);
}

function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
