import { normalizeCountryCode } from "../opportunities/places.js";
import type { IngestedPosting } from "../opportunities/types.js";
import { asRecord, boolField, idField, objectArray, stringField } from "./json.js";
import { ashbyPay, greenhousePay, leverPay, remoteOkPay, schemaPay, sourcePayText } from "../jobs/listed-pay.js";
import { parsePostedAt } from "./posted.js";
import { posting } from "./posting.js";
import type { CollectResult, Source, SourceClient, SourceSpec } from "./types.js";

export function greenhouseSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(client: SourceClient): Promise<CollectResult> {
      const body = await client.getJson(
        `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(spec.board)}/jobs?pay_transparency=true`,
      );
      const jobs = postingsFromGreenhouse(spec, body);
      if (!jobs) return { complete: false, postings: [] };
      return { complete: true, postings: jobs };
    },
  };
}

export function postingsFromGreenhouse(spec: SourceSpec, body: unknown): IngestedPosting[] | null {
  const record = asRecord(body);
  if (!record) return null;
  const jobs = objectArray(record.jobs);
  if (!jobs) return null;
  const postings: IngestedPosting[] = [];
  for (const job of jobs) {
    const title = stringField(job, "title");
    const url = stringField(job, "absolute_url");
    const externalId = idField(job, "id");
    if (!title || !url || !externalId) continue;
    const location = asRecord(job.location);
    postings.push(
      posting({
        sourceId: spec.id,
        externalId,
        title,
        organisation: stringField(job, "company_name") || spec.organisation,
        url,
        locationText: location ? stringField(location, "name") : "",
        deadlineText: stringField(job, "application_deadline"),
        // first_published is the posted date; updated_at changes on any edit, so it is not used as one.
        postedAt: parsePostedAt(job.first_published),
        pay: greenhousePay(job.pay_input_ranges),
        audienceHint: spec.audienceHint,
      }),
    );
  }
  return postings;
}

const LEVER_HOSTS = ["https://api.lever.co", "https://api.eu.lever.co"];

export function leverSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(client: SourceClient): Promise<CollectResult> {
      const body = await loadLeverBoard(client, spec.board);
      const jobs = body === null ? null : postingsFromLever(spec, body);
      if (!jobs) return { complete: false, postings: [] };
      return { complete: true, postings: jobs };
    },
  };
}

async function loadLeverBoard(client: SourceClient, board: string): Promise<unknown[] | null> {
  const path = `/v0/postings/${encodeURIComponent(board)}?mode=json`;
  for (const host of LEVER_HOSTS) {
    const body = await readLeverHost(client, `${host}${path}`);
    if (body !== null) return body;
  }
  return null;
}

async function readLeverHost(client: SourceClient, url: string): Promise<unknown[] | null> {
  try {
    return leverList(await client.getJson(url));
  } catch {
    return null;
  }
}

function leverList(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  const record = asRecord(body);
  if (!record || record.ok === false) return null;
  return objectArray(record.data) ?? objectArray(record.postings);
}

export function postingsFromLever(spec: SourceSpec, body: unknown): IngestedPosting[] | null {
  const jobs = objectArray(body);
  if (!jobs) return null;
  const postings: IngestedPosting[] = [];
  for (const job of jobs) {
    const title = stringField(job, "text");
    const url = stringField(job, "applyUrl") || stringField(job, "hostedUrl");
    const externalId = idField(job, "id");
    if (!title || !url || !externalId) continue;
    const categories = asRecord(job.categories);
    const countryCode = normalizeCountryCode(stringField(job, "country"));
    postings.push(
      posting({
        sourceId: spec.id,
        externalId,
        title,
        organisation: spec.organisation,
        url,
        locationText: categories ? stringField(categories, "location") : "",
        description: [stringField(job, "descriptionPlain"), stringField(job, "additionalPlain")].filter(Boolean).join("\n"),
        department: categories ? stringField(categories, "department") : "",
        workplace: stringField(job, "workplaceType"),
        employmentType: categories ? stringField(categories, "commitment") : "",
        postedAt: parsePostedAt(job.createdAt),
        pay: leverPay(job.salaryRange) || sourcePayText(stringField(job, "salaryDescriptionPlain")),
        audienceHint: spec.audienceHint,
        ...(countryCode ? { countryCode } : {}),
      }),
    );
  }
  return postings;
}

export function ashbySource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(client: SourceClient): Promise<CollectResult> {
      const body = await client.getJson(
        `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(spec.board)}?includeCompensation=true`,
      );
      const jobs = postingsFromAshby(spec, body);
      if (!jobs) return { complete: false, postings: [] };
      return { complete: true, postings: jobs };
    },
  };
}

export function postingsFromAshby(spec: SourceSpec, body: unknown): IngestedPosting[] | null {
  const record = asRecord(body);
  if (!record) return null;
  const jobs = objectArray(record.jobs);
  if (!jobs) return null;
  const postings: IngestedPosting[] = [];
  for (const job of jobs) {
    const title = stringField(job, "title");
    const url = stringField(job, "applyUrl") || stringField(job, "jobUrl");
    const externalId = idField(job, "id");
    if (!title || !url || !externalId) continue;
    const remote = boolField(job, "isRemote");
    postings.push(
      posting({
        sourceId: spec.id,
        externalId,
        title,
        organisation: spec.organisation,
        url,
        locationText: stringField(job, "location"),
        description: stringField(job, "descriptionPlain"),
        department: stringField(job, "department") || stringField(job, "team"),
        workplace: remote ? "remote" : stringField(job, "workplaceType"),
        employmentType: stringField(job, "employmentType"),
        postedAt: parsePostedAt(job.publishedDate) ?? parsePostedAt(job.publishedAt),
        pay: ashbyPay(job.compensation),
        audienceHint: spec.audienceHint,
      }),
    );
  }
  return postings;
}

export function bamboohrSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(client: SourceClient): Promise<CollectResult> {
      if (!/^[a-z0-9-]+$/i.test(spec.board)) return { complete: false, postings: [] };
      const body = await client.getJson(`https://${spec.board}.bamboohr.com/careers/list`);
      const jobs = postingsFromBamboo(spec, body);
      if (!jobs) return { complete: false, postings: [] };
      return { complete: true, postings: jobs };
    },
  };
}

export function postingsFromBamboo(spec: SourceSpec, body: unknown): IngestedPosting[] | null {
  const record = asRecord(body);
  if (!record) return null;
  const jobs = objectArray(record.result);
  if (!jobs) return null;
  const postings: IngestedPosting[] = [];
  for (const job of jobs) {
    const title = stringField(job, "jobOpeningName");
    const externalId = idField(job, "id");
    if (!title || !externalId) continue;
    const location = asRecord(job.location);
    const city = location ? stringField(location, "city") : "";
    const state = location ? stringField(location, "state") : "";
    postings.push(
      posting({
        sourceId: spec.id,
        externalId,
        title,
        organisation: spec.organisation,
        url: `https://${spec.board}.bamboohr.com/careers/${encodeURIComponent(externalId)}`,
        locationText: [city, state].filter(Boolean).join(", "),
        department: stringField(job, "departmentLabel"),
        workplace: boolField(job, "isRemote") ? "remote" : "",
        employmentType: stringField(job, "employmentStatusLabel"),
        audienceHint: spec.audienceHint,
      }),
    );
  }
  return postings;
}

export function jsonFeedSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(client: SourceClient): Promise<CollectResult> {
      if (!spec.url) return { complete: false, postings: [] };
      const body = await client.getJson(spec.url);
      const jobs = postingsFromJsonFeed(spec, body);
      if (!jobs) return { complete: false, postings: [] };
      return { complete: true, postings: jobs };
    },
  };
}

export function postingsFromJsonFeed(spec: SourceSpec, body: unknown): IngestedPosting[] | null {
  const record = asRecord(body);
  if (!record) return null;
  const items = objectArray(record.items);
  if (!items) return null;
  const postings: IngestedPosting[] = [];
  for (const item of items) {
    const title = stringField(item, "title");
    const url = stringField(item, "url");
    const externalId = idField(item, "id");
    if (!title || !url || !externalId) continue;
    const place = feedPlace(item);
    postings.push(
      posting({
        sourceId: spec.id,
        externalId,
        title,
        organisation: spec.organisation,
        url,
        locationText: place.locationText,
        postedAt: parsePostedAt(item.date_published),
        pay: place.pay,
        deadlineText: place.deadline,
        audienceHint: spec.audienceHint,
        ...(place.countryCode ? { countryCode: place.countryCode } : {}),
      }),
    );
  }
  return postings;
}

function feedPlace(item: Record<string, unknown>): { locationText: string; countryCode: string; pay: string; deadline: string } {
  const schema = asRecord(item._jobposting);
  const pay = schema ? schemaPay(schema.baseSalary) : "";
  const deadline = schema ? stringField(schema, "validThrough") : "";
  const places = schema ? objectArray(schema.jobLocation) : null;
  const address = places && places[0] ? asRecord(places[0].address) : null;
  if (!address) return { locationText: "", countryCode: "", pay, deadline };
  const locality = stringField(address, "addressLocality");
  const country = stringField(address, "addressCountry");
  return {
    locationText: [locality, country].filter(Boolean).join(", "),
    countryCode: normalizeCountryCode(country) ?? "",
    pay,
    deadline,
  };
}

export function workableSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(client: SourceClient): Promise<CollectResult> {
      const body = await client.getJson(
        `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(spec.board)}`,
      );
      const jobs = postingsFromWorkable(spec, body);
      if (!jobs) return { complete: false, postings: [] };
      return { complete: true, postings: jobs };
    },
  };
}

export function postingsFromWorkable(spec: SourceSpec, body: unknown): IngestedPosting[] | null {
  const record = asRecord(body);
  if (!record) return null;
  const jobs = objectArray(record.jobs);
  if (!jobs) return null;
  const organisation = stringField(record, "name") || spec.organisation;
  const postings: IngestedPosting[] = [];
  for (const job of jobs) {
    const title = stringField(job, "title");
    const externalId = stringField(job, "shortcode");
    const url = stringField(job, "application_url") || stringField(job, "url");
    if (!title || !url || !externalId) continue;
    const city = stringField(job, "city");
    const country = stringField(job, "country");
    postings.push(
      posting({
        sourceId: spec.id,
        externalId,
        title,
        organisation,
        url,
        locationText: [city, country].filter(Boolean).join(", "),
        department: stringField(job, "department"),
        workplace: boolField(job, "telecommuting") ? "remote" : "",
        employmentType: stringField(job, "employment_type"),
        educationText: stringField(job, "education"),
        experienceText: stringField(job, "experience"),
        postedAt: parsePostedAt(job.published_on) ?? parsePostedAt(job.created_at),
        audienceHint: spec.audienceHint,
      }),
    );
  }
  return postings;
}

export function smartRecruitersSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(client: SourceClient): Promise<CollectResult> {
      const body = await client.getJson(
        `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(spec.board)}/postings?limit=100`,
      );
      const jobs = postingsFromSmartRecruiters(spec, body);
      if (!jobs) return { complete: false, postings: [] };
      return { complete: true, postings: jobs };
    },
  };
}

export function postingsFromSmartRecruiters(spec: SourceSpec, body: unknown): IngestedPosting[] | null {
  const record = asRecord(body);
  if (!record) return null;
  const jobs = objectArray(record.content);
  if (!jobs) return null;
  const postings: IngestedPosting[] = [];
  for (const job of jobs) {
    const title = stringField(job, "name");
    const externalId = idField(job, "id");
    if (!title || !externalId) continue;
    const company = asRecord(job.company);
    const companyId = company ? stringField(company, "identifier") : spec.board;
    const location = asRecord(job.location);
    const remote = location ? boolField(location, "remote") : false;
    const place = location
      ? stringField(location, "fullLocation") ||
        [stringField(location, "city"), stringField(location, "country")].filter(Boolean).join(", ")
      : "";
    postings.push(
      posting({
        sourceId: spec.id,
        externalId,
        title,
        organisation: spec.organisation,
        url: `https://jobs.smartrecruiters.com/${encodeURIComponent(companyId)}/${encodeURIComponent(externalId)}`,
        locationText: place,
        workplace: remote ? "remote" : location && boolField(location, "hybrid") ? "hybrid" : "",
        employmentType: stringField(job, "typeOfEmployment"),
        experienceText: stringField(job, "experienceLevel"),
        postedAt: parsePostedAt(job.releasedDate),
        audienceHint: spec.audienceHint,
      }),
    );
  }
  return postings;
}

export function remotiveSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(client: SourceClient): Promise<CollectResult> {
      if (!spec.url) return { complete: false, postings: [] };
      const body = await client.getJson(spec.url);
      const jobs = postingsFromRemotive(spec, body);
      if (!jobs) return { complete: false, postings: [] };
      return { complete: true, postings: jobs };
    },
  };
}

export function postingsFromRemotive(spec: SourceSpec, body: unknown): IngestedPosting[] | null {
  const record = asRecord(body);
  if (!record) return null;
  const jobs = objectArray(record.jobs);
  if (!jobs) return null;
  const postings: IngestedPosting[] = [];
  for (const job of jobs) {
    const title = stringField(job, "title");
    const url = stringField(job, "url");
    const externalId = idField(job, "id");
    if (!title || !url || !externalId) continue;
    postings.push(
      posting({
        sourceId: spec.id,
        externalId,
        title,
        organisation: stringField(job, "company_name") || spec.organisation,
        url,
        locationText: stringField(job, "candidate_required_location"),
        description: stringField(job, "category"),
        workplace: "remote",
        employmentType: stringField(job, "job_type"),
        postedAt: parsePostedAt(job.publication_date),
        pay: sourcePayText(job.salary),
        audienceHint: spec.audienceHint,
      }),
    );
  }
  return postings;
}

export function remoteOkSource(spec: SourceSpec): Source {
  return {
    id: spec.id,
    async collect(client: SourceClient): Promise<CollectResult> {
      if (!spec.url) return { complete: false, postings: [] };
      const body = await client.getJson(spec.url);
      const jobs = postingsFromRemoteOk(spec, body);
      if (!jobs) return { complete: false, postings: [] };
      return { complete: true, postings: jobs };
    },
  };
}

export function postingsFromRemoteOk(spec: SourceSpec, body: unknown): IngestedPosting[] | null {
  if (!Array.isArray(body)) return null;
  const postings: IngestedPosting[] = [];
  for (const item of body) {
    const job = asRecord(item);
    if (!job) continue;
    const title = stringField(job, "position");
    const url = stringField(job, "url") || stringField(job, "apply_url");
    const externalId = idField(job, "id");
    if (!title || !url || !externalId) continue;
    postings.push(
      posting({
        sourceId: spec.id,
        externalId,
        title,
        organisation: stringField(job, "company") || spec.organisation,
        url,
        locationText: stringField(job, "location") || "Remote",
        workplace: "remote",
        postedAt: parsePostedAt(job.date) ?? parsePostedAt(job.epoch),
        pay: remoteOkPay(job.salary_min, job.salary_max),
        audienceHint: spec.audienceHint,
      }),
    );
  }
  return postings;
}
