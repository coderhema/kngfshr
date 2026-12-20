/**
 * Greenhouse through its public board API.
 * Reads a job and its application questions without a browser or scraping.
 * The student apply form itself is not a public API, so nothing here submits.
 */

export interface GreenhouseRef {
  board: string;
  jobId: string;
}

export interface GreenhouseQuestionField {
  name: string;
  type: string;
}

export interface GreenhouseQuestion {
  label: string;
  required: boolean;
  fields: GreenhouseQuestionField[];
}

export interface GreenhouseJob {
  ref: GreenhouseRef;
  title: string;
  location: string;
  absoluteUrl: string;
  updatedAt: string;
  /** The posting body as HTML, as the API returns it. */
  content: string;
  questions: GreenhouseQuestion[];
}

const GREENHOUSE_HOST = /(^|\.)greenhouse\.io$/i;
const NUMERIC = /^\d+$/;

/** The board and job id from a Greenhouse URL, or null for any other link. */
export function greenhouseJobFromUrl(url: string): GreenhouseRef | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!GREENHOUSE_HOST.test(parsed.hostname)) return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  const jobs = parts.indexOf("jobs");
  const fromPath = jobs > 0 ? parts[jobs + 1] : "";
  if (jobs > 0 && parts[0] && fromPath && NUMERIC.test(fromPath)) {
    return { board: parts[0], jobId: fromPath };
  }
  const token = parsed.searchParams.get("token") ?? parsed.searchParams.get("gh_jid") ?? "";
  const board = parsed.searchParams.get("for") ?? parts[0] ?? "";
  if (board && NUMERIC.test(token)) return { board, jobId: token };
  return null;
}

/** GET the public board API. Null when the board or job is missing or the call fails. */
export async function fetchGreenhouseJob(
  ref: GreenhouseRef,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<GreenhouseJob | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(ref.board)}/jobs/${encodeURIComponent(ref.jobId)}?questions=true`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  const record = asRecord(body);
  if (!record) return null;
  return {
    ref,
    title: stringField(record, "title"),
    location: stringField(asRecord(record.location) ?? {}, "name"),
    absoluteUrl: stringField(record, "absolute_url"),
    updatedAt: stringField(record, "updated_at"),
    content: stringField(record, "content"),
    questions: readQuestions(record.questions),
  };
}

/** The question labels a student has to answer, in order, required first. */
export function requiredQuestionLabels(job: GreenhouseJob): string[] {
  return job.questions.filter((question) => question.required).map((question) => question.label);
}

function readQuestions(value: unknown): GreenhouseQuestion[] {
  if (!Array.isArray(value)) return [];
  const questions: GreenhouseQuestion[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const fields: GreenhouseQuestionField[] = [];
    for (const field of Array.isArray(record.fields) ? record.fields : []) {
      const entry = asRecord(field);
      if (!entry) continue;
      const name = stringField(entry, "name");
      if (!name) continue;
      fields.push({ name, type: stringField(entry, "type") });
    }
    questions.push({ label: stringField(record, "label"), required: record.required === true, fields });
  }
  return questions;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}
