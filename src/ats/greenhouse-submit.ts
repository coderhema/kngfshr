/**
 * Greenhouse application form, over plain HTTP.
 *
 * This is not an official API: it reads the same HTML form the student page renders and
 * posts it back. It never retries a submit, and it counts a submission only when the
 * response is a confirmation page. Call it only when the caller has decided to submit.
 */

import type { FillProfile } from "../browser/fill.js";
import type { GreenhouseJob } from "./greenhouse.js";

export interface GreenhouseFormField {
  name: string;
  type: string;
  required: boolean;
}

export interface GreenhouseApplicationForm {
  /** Absolute URL the form posts to. */
  action: string;
  authenticityToken: string;
  fields: GreenhouseFormField[];
}

export interface GreenhouseSubmitInput {
  url: string;
  job: GreenhouseJob;
  profile: FillProfile;
  /** Saved answers keyed by question label. */
  extras?: Readonly<Record<string, string>>;
  cv?: { bytes: Uint8Array; fileName: string; mime: string } | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface GreenhouseSubmitResult {
  submitted: boolean;
  confirmation: string;
  notes: string;
}

const CONFIRMATION = /thank you for applying|application (?:has been |was )?(?:received|submitted)|we(?:'ve| have)? received your application|your application was submitted/i;

/** The first POST form on the page, with its hidden token and named fields. */
export function parseGreenhouseApplicationForm(html: string, pageUrl: string): GreenhouseApplicationForm | null {
  const form = html.match(/<form\b[^>]*method=["']?post["']?[^>]*>[\s\S]*?<\/form>/i)?.[0] ?? "";
  if (!form) return null;
  const open = form.match(/<form\b[^>]*>/i)?.[0] ?? "";
  const actionRaw = attribute(open, "action");
  const action = actionRaw ? new URL(actionRaw, pageUrl).toString() : pageUrl;
  const fields: GreenhouseFormField[] = [];
  let authenticityToken = "";
  const tag = /<(input|textarea|select)\b[^>]*>/gi;
  for (const match of form.matchAll(tag)) {
    const element = match[0];
    const name = attribute(element, "name");
    if (!name) continue;
    const type = match[1]?.toLowerCase() === "input" ? attribute(element, "type") || "text" : (match[1] ?? "").toLowerCase();
    if (type === "hidden" && name === "authenticity_token") { authenticityToken = attribute(element, "value"); continue; }
    if (type === "submit" || type === "button") continue;
    fields.push({ name, type, required: /\brequired\b/i.test(element) });
  }
  return { action, authenticityToken, fields };
}

/** Form values from the profile and saved answers, keyed by the form's own field names. */
export function greenhouseFieldValues(
  form: GreenhouseApplicationForm,
  job: GreenhouseJob,
  profile: FillProfile,
  extras: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const [first = "", ...rest] = profile.name.trim().split(/\s+/);
  const known: Record<string, string> = {
    first_name: first,
    last_name: rest.join(" "),
    email: profile.email,
    phone: profile.phone,
    location: profile.city,
    city: profile.city,
    linkedin: profile.links,
    website: profile.links,
    portfolio: profile.links,
    school: profile.school,
    degree: profile.level,
    graduation_year: profile.graduationYear,
  };
  const answers = new Map<string, string>();
  for (const question of job.questions) {
    const label = question.label.trim().toLowerCase();
    const answer = Object.entries(extras).find(([key]) => key.trim().toLowerCase() === label)?.[1] ?? known[label] ?? "";
    for (const field of question.fields) answers.set(field.name, answer);
  }
  const values: Record<string, string> = {};
  for (const field of form.fields) {
    if (field.type === "file") continue;
    const value = answers.get(field.name) || known[field.name.toLowerCase()] || "";
    if (value) values[field.name] = value;
  }
  return values;
}

/**
 * GET the form, fill it, POST once, and require a confirmation page.
 * Never retries: an unclear result is reported as not submitted.
 */
export async function submitGreenhouseApplication(input: GreenhouseSubmitInput): Promise<GreenhouseSubmitResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeout = input.timeoutMs ?? 30_000;
  const page = await fetchImpl(input.url, { signal: AbortSignal.timeout(timeout) }).catch(() => null);
  if (!page || !page.ok) return { submitted: false, confirmation: "", notes: "The application page did not open." };
  const form = parseGreenhouseApplicationForm(await page.text(), input.url);
  if (!form) return { submitted: false, confirmation: "", notes: "No application form was found on that page." };

  const body = new FormData();
  if (form.authenticityToken) body.append("authenticity_token", form.authenticityToken);
  body.append("utf8", "✓");
  for (const [name, value] of Object.entries(greenhouseFieldValues(form, input.job, input.profile, input.extras))) {
    body.append(name, value);
  }
  const fileField = form.fields.find((field) => field.type === "file");
  if (fileField && input.cv) {
    const copy = new Uint8Array(input.cv.bytes.byteLength);
    copy.set(input.cv.bytes);
    body.append(fileField.name, new Blob([copy], { type: input.cv.mime }), input.cv.fileName);
  }

  const response = await fetchImpl(form.action, { method: "POST", body, redirect: "follow", signal: AbortSignal.timeout(timeout) }).catch(() => null);
  if (!response) return { submitted: false, confirmation: "", notes: "The submit request failed." };
  const text = (await response.text().catch(() => "")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  if (response.ok && CONFIRMATION.test(text)) {
    return { submitted: true, confirmation: text.slice(0, 200), notes: "" };
  }
  return {
    submitted: false,
    confirmation: "",
    notes: response.ok
      ? "The site answered without a confirmation page, so this does not count as submitted."
      : `The site refused the submission (HTTP ${response.status}).`,
  };
}

function attribute(element: string, name: string): string {
  const match = element.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return (match?.[2] ?? match?.[3] ?? match?.[4] ?? "").trim();
}
