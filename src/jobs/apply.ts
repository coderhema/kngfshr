import { assertNever } from "../assert-never.js";
import type { CvDelivery } from "../cv/files.js";
import { educationLabel } from "../opportunities/student.js";
import type { ApplicationRecord, ApplicationStatus, Profile, RunSnapshot } from "../types.js";

export interface ScreeningAsk {
  label: string;
  options: string[];
}

export interface ApplicationResult {
  submitted?: boolean;
  confirmation: string;
  notes: string;
  screenshot: string;
  blocker?: "none" | "login" | "captcha" | "account" | "closed";
  /** The form is filled and the submit click is waiting. */
  ready?: boolean;
  /** Named step when the run stopped. */
  step?: string;
  asks?: ScreeningAsk[];
  /** Labels and values the filler wrote before it stopped. */
  fields?: Array<{ label: string; value: string }>;
}

export type RunOutcome =
  | { kind: "pending" }
  | { kind: "ready"; summary: string }
  | { kind: "ask"; label: string; options: string[] }
  | { kind: "needs"; labels: string[]; summary: string }
  | { kind: "done"; status: Extract<ApplicationStatus, "submitted" | "failed" | "cancelled">; summary: string };

const STEP_NAMES: Record<string, string> = {
  open_page: "Opening the apply page",
  page_load: "Loading the application page",
  click_apply: "Clicking Apply",
  fill_fields: "Filling the form",
  upload_cv: "Uploading the CV",
  screening: "A screening question",
  sign_in: "Sign-in",
  submit: "Submitting",
  submit_unclear: "Submitting",
  email_code: "Email verification",
  confirm: "The confirm step",
  captcha: "The captcha check",
};

/** Names the step that failed and tells the student they can retry it. */
export function stepFailureText(step: string, detail: string): string {
  const name = STEP_NAMES[step] ?? "That step";
  // Detail may already be a failure text from a lower layer: never stack "X failed." or "Reply retry" twice.
  const sentences = detail
    .replace(/\s*Reply retry[^.]*\.?/gi, " ")
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part && part.toLowerCase() !== `${name.toLowerCase()} failed.`);
  const body = [...new Set(sentences)].join(" ");
  // Submit was clicked and the site said nothing: not a plain failure, and a blind retry could apply twice.
  if (step === "submit_unclear") {
    const cleaned = body.replace(/\s*If no confirmation email arrives,?[^.\n]*\.?/gi, "").trim();
    return `${cleaned || "I clicked Submit but saw no confirmation."} If no confirmation email arrives, reply retry.`;
  }
  return body ? `${name} failed. ${body} Reply retry to try that step again.` : `${name} failed. Reply retry to try that step again.`;
}

export function applicationGoal(
  profile: Profile,
  job: { title: string; url: string },
  delivery: CvDelivery | null = profile.cvUrl
    ? { mode: "link", url: profile.cvUrl }
    : profile.cvToken
      ? { mode: "local" }
      : null,
  extras: Readonly<Record<string, string>> = {},
  options: { uploadField?: boolean } = {},
): string {
  const experience = profile.experience.trim();
  const extraLines = Object.entries(extras)
    .filter(([, value]) => value.trim())
    .map(([label, value]) => `- ${label}: ${value}`);
  return [
    "Apply to this job for the student below. Submit the form only if you can complete it with the details given.",
    `Job title: ${job.title}`,
    `Page: ${job.url}`,
    "",
    "Use only these details:",
    `- Full name: ${profile.name}`,
    `- Email: ${profile.email}`,
    `- Phone: ${profile.phone}`,
    profile.school ? `- School: ${profile.school}` : "",
    profile.field ? `- Course: ${profile.field}` : "",
    `- Level: ${educationLabel(profile.education)}`,
    profile.graduationYear ? `- Graduation year: ${profile.graduationYear}` : "",
    profile.city ? `- Location: ${profile.city}` : "",
    profile.links?.trim() ? `- Links: ${profile.links.trim()}` : "",
    `- Skills: ${profile.skills}`,
    experience ? `- Experience you may quote, and must not add to:\n${experience.slice(0, 400)}` : "",
    ...extraLines,
    "",
    cvInstructions(delivery, options.uploadField === true),
    "",
    "Steps:",
    "1. Wait for the page to fully load. Close any cookie or consent banner.",
    "2. If this is a listing, click the Apply button once to open the application form. If the form opens in a frame or a new step, continue there.",
    "3. Fill the required fields from the details above. Optional fields stay empty unless a detail above answers them.",
    "4. If the form has several pages, click Next or Continue after each page and keep going until the final Submit button.",
    "5. Click Submit once, then wait for the confirmation page to load.",
    "6. Note the confirmation message and any reference number shown. You will need them for the answer.",
    "",
    "Rules:",
    "- Do not invent a work history, an answer, a password, or a file.",
    "- Do not create an account, log in, or sign up for job alerts or newsletters.",
    "- Ashby, Greenhouse, and Lever do not need an account. A header Sign in link is not a login wall.",
    "- A reCAPTCHA script or badge is not a blocker. Fill the form first. Set blocker to captcha only when a challenge blocks confirm or submit.",
    '- If the form needs a login, a CAPTCHA challenge, or a new account, stop without submitting and set blocker to "login", "captcha", or "account".',
    '- If the page says the role is closed or no longer accepting applications, stop and set blocker to "closed".',
    "- If required questions cannot be answered from the details above, stop without submitting. Put each missing label in asks. Do not explain your reasoning, and do not write 'Per the task instructions'.",
    "",
    'Return JSON like {"submitted": true, "confirmation": "Thank you for applying. Reference APP-1234.", "notes": "", "screenshot": "", "blocker": "none"}.',
    'submitted is false whenever you stopped before a confirmation page appeared. screenshot is an empty string unless the run gives a URL.',
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function cvInstructions(delivery: CvDelivery | null, uploadField: boolean): string {
  if (!delivery) {
    return "No CV file or link is available. If the form requires a resume, stop without submitting.";
  }
  switch (delivery.mode) {
    case "upload":
      return [
        uploadField ? "The form has a CV upload field. Download the student's CV and upload that file." : "",
        `The student's CV file is hosted at: ${delivery.url}`,
        "Download that file and upload it to the resume or CV file input.",
        "If the form has no file input, paste that same URL into the CV, portfolio, LinkedIn, or website field.",
        "If you cannot download the file and there is no URL field, stop without submitting.",
      ]
        .filter((line) => line !== "")
        .join("\n");
    case "link":
      return [
        `CV or portfolio URL: ${delivery.url}`,
        "Put that URL in a website, portfolio, LinkedIn, or resume-link field when one exists.",
        "Do not invent a file. If the site requires a resume file upload you cannot complete, stop without submitting.",
      ].join("\n");
    case "local":
      return [
        "The student's CV file is saved and is attached to this fill as a file upload.",
        "Upload that file to the resume or CV file input.",
        "Do not say that no CV file or link is available.",
        "If you cannot attach the file, keep filling the other fields and add CV to asks.",
      ].join("\n");
    default: {
      const neverDelivery: never = delivery;
      return neverDelivery;
    }
  }
}

export const APPLICATION_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    submitted: { type: "boolean" },
    confirmation: { type: "string" },
    notes: { type: "string" },
    screenshot: { type: "string" },
    blocker: { type: "string", enum: ["none", "login", "captcha", "account", "closed"] },
    asks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          options: { type: "array", items: { type: "string" } },
        },
        required: ["label"],
      },
    },
  },
  required: ["submitted", "confirmation", "notes", "screenshot", "blocker"],
} as const;

export function interpretRun(snapshot: RunSnapshot): RunOutcome {
  switch (snapshot.status) {
    case "PENDING":
    case "RUNNING":
      return { kind: "pending" };
    case "CANCELLED":
      return { kind: "done", status: "cancelled", summary: "Cancelled before it finished." };
    case "FAILED": {
      const raw = snapshot.errorMessage || "The application run failed.";
      const labels = missingAnswerLabels(raw);
      if (labels.length > 0) return { kind: "needs", labels, summary: missingFieldsLine(labels) };
      return {
        kind: "done",
        status: "failed",
        summary: studentStopText(raw),
      };
    }
    case "COMPLETED":
      return interpretCompleted(snapshot.result);
    default:
      return assertNever(snapshot.status);
  }
}

export function formatRunOutcome(application: Pick<ApplicationRecord, "title">, outcome: Extract<RunOutcome, { kind: "done" }>): string {
  switch (outcome.status) {
    case "submitted":
      return `Submitted: ${application.title}\n${outcome.summary}`;
    case "failed":
      return `I couldn't submit ${application.title}.\n${outcome.summary}`;
    case "cancelled":
      return `Stopped: ${application.title}\n${outcome.summary}`;
    default:
      return assertNever(outcome.status);
  }
}

function interpretCompleted(result: unknown): RunOutcome {
  const parsed = readApplicationResult(result);
  if (parsed.submitted === false && parsed.ready === true) {
    return { kind: "ready", summary: parsed.confirmation || "Filled. Waiting for confirm." };
  }
  const ask = parsed.asks?.[0];
  if (parsed.submitted !== true && ask) {
    return { kind: "ask", label: ask.label, options: ask.options };
  }
  if (parsed.submitted === false) {
    const raw = parsed.confirmation || parsed.notes || "The site did not accept the application.";
    const labels = applyBlocker(parsed) ? [] : missingAnswerLabels(raw);
    if (labels.length > 0) return { kind: "needs", labels, summary: missingFieldsLine(labels) };
    const detail = studentStopText(raw);
    return {
      kind: "done",
      status: "failed",
      summary: parsed.step ? stepFailureText(parsed.step, detail) : detail,
    };
  }
  if (parsed.submitted === true) {
    const summary = [parsed.confirmation || "Submitted.", parsed.screenshot ? `Screenshot: ${parsed.screenshot}` : ""]
      .filter(Boolean)
      .join("\n");
    return {
      kind: "done",
      status: "submitted",
      summary,
    };
  }
  return {
    kind: "done",
    status: "failed",
    summary: "The run ended without a confirmation page or an error, so I can't tell if it went through. Check your email for a confirmation before you try again.",
  };
}

/** A finished filler stopped because the site wants a login, a captcha, or a new account. */
export function applyBlocker(result: ApplicationResult): "login" | "captcha" | "account" | null {
  switch (result.blocker) {
    case "login":
    case "captcha":
    case "account":
      return result.blocker;
    case "closed":
    case "none":
    case undefined:
      break;
    default:
      return assertNever(result.blocker);
  }
  const text = `${result.confirmation}\n${result.notes}`.toLowerCase();
  if (/\bcaptcha\b/.test(text)) return "captcha";
  if (/\b(create an account|account creation|sign up|register an account)\b/.test(text)) return "account";
  if (/\b(log ?in|sign ?in)\b/.test(text)) return "login";
  return null;
}

/** Ashby, Greenhouse, and Lever application pages do not need a student sign-in. */
export function skipsSignIn(url: string): boolean {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return false;
  }
  return (
    host === "jobs.ashbyhq.com" ||
    host.endsWith(".ashbyhq.com") ||
    host === "greenhouse.io" ||
    host.endsWith(".greenhouse.io") ||
    host === "lever.co" ||
    host.endsWith(".lever.co")
  );
}

const INTERNAL_REASONING = /per the task|task instructions|do not invent|no cv file or link|not reachable from the internet/i;

const MISSING_LABELS: Array<[RegExp, string]> = [
  [/\bphones?\b/i, "Phone"],
  [/\baddress\b/i, "Address"],
  [/\bsalary\b/i, "Salary"],
  [/\bnotice period\b/i, "Notice period"],
  [/\b(cv|resume)\b/i, "CV"],
];

/** Labels a filler said it could not answer. Empty when the text is not about missing fields. */
export function missingAnswerLabels(text: string): string[] {
  const internal = INTERNAL_REASONING.test(text);
  if (!internal && !/\b(missing|still need|cannot be answered|isn't in the profile|is not in the profile)\b/i.test(text)) return [];
  const labels: string[] = [];
  for (const [pattern, label] of MISSING_LABELS) {
    if (pattern.test(text)) labels.push(label);
  }
  for (const match of text.matchAll(/\b(?:asked for|requires|required)\s+([A-Za-z][^,.;\n]{1,40})/gi)) {
    const label = (match[1] ?? "").replace(/^(?:a|an|the)\s+/i, "").replace(/\b(field|question|input)\b/gi, "").trim();
    if (label.length < 2 || label.length > 40) continue;
    if (labels.some((item) => item.toLowerCase() === label.toLowerCase())) continue;
    if (MISSING_LABELS.some(([pattern]) => pattern.test(label))) continue;
    labels.push(label);
  }
  return labels;
}

/** Student-facing stop text. Internal filler reasoning becomes a short field list. */
export function studentStopText(text: string): string {
  const labels = missingAnswerLabels(text);
  if (labels.length > 0) return missingFieldsLine(labels);
  if (INTERNAL_REASONING.test(text)) return "I still need a few answers before I can fill this form.";
  return text.trim();
}

export function missingFieldsLine(labels: readonly string[]): string {
  return [`I still need answers for:`, ...labels.map((label) => `- ${label}`)].join("\n");
}

export function blockerSentence(kind: "login" | "captcha" | "account"): string {
  switch (kind) {
    case "login":
      return "The site asked for a login.";
    case "captcha":
      return "The site asked for a captcha.";
    case "account":
      return "The site asked to create an account.";
    default:
      return assertNever(kind);
  }
}

export function readApplicationResult(result: unknown): ApplicationResult {
  if (typeof result === "string") return { confirmation: result, notes: "", screenshot: "" };
  const record = asRecord(result);
  if (!record) return { confirmation: "", notes: "", screenshot: "" };
  if (typeof record.result === "string") return { confirmation: record.result, notes: "", screenshot: "" };
  const source = asRecord(record.result) ?? record;
  const confirmation = typeof source.confirmation === "string" ? source.confirmation : "";
  const notes = typeof source.notes === "string" ? source.notes : "";
  const screenshot =
    typeof source.screenshot === "string"
      ? source.screenshot
      : typeof source.screenshot_url === "string"
        ? source.screenshot_url
        : "";
  const submitted = typeof source.submitted === "boolean" ? source.submitted : undefined;
  const blocker = readBlocker(source.blocker);
  const ready = source.ready === true ? true : undefined;
  const step = typeof source.step === "string" && source.step.trim() ? source.step.trim() : undefined;
  const asks = readAsks(source.asks);
  const fields = readFilled(source.fields);
  const base: ApplicationResult = {
    confirmation,
    notes,
    screenshot,
    ...(blocker ? { blocker } : {}),
    ...(ready ? { ready } : {}),
    ...(step ? { step } : {}),
    ...(asks.length > 0 ? { asks } : {}),
    ...(fields.length > 0 ? { fields } : {}),
  };
  return submitted === undefined ? base : { submitted, ...base };
}

function readFilled(value: unknown): Array<{ label: string; value: string }> {
  if (!Array.isArray(value)) return [];
  const fields: Array<{ label: string; value: string }> = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record || typeof record.label !== "string" || typeof record.value !== "string") continue;
    const label = record.label.trim();
    const filled = record.value.trim();
    if (!label || !filled) continue;
    fields.push({ label, value: filled });
  }
  return fields;
}

function readAsks(value: unknown): ScreeningAsk[] {
  if (!Array.isArray(value)) return [];
  const asks: ScreeningAsk[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record || typeof record.label !== "string" || !record.label.trim()) continue;
    const options = Array.isArray(record.options)
      ? record.options.filter((option): option is string => typeof option === "string" && option.trim().length > 0).map((option) => option.trim()).slice(0, 400)
      : [];
    asks.push({ label: record.label.trim(), options });
  }
  return asks;
}

function readBlocker(value: unknown): ApplicationResult["blocker"] {
  switch (value) {
    case "none":
    case "login":
    case "captcha":
    case "account":
    case "closed":
      return value;
    default:
      return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}
