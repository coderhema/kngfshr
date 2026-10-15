import { assertNever } from "../assert-never.js";
import type { CvDelivery } from "../cv/files.js";
import { educationLabel } from "../opportunities/student.js";
import type { ApplicationRecord, ApplicationStatus, Profile, RunSnapshot } from "../types.js";

export interface ApplicationResult {
  submitted?: boolean;
  confirmation: string;
  notes: string;
  screenshot: string;
}

export type RunOutcome =
  | { kind: "pending" }
  | { kind: "done"; status: Extract<ApplicationStatus, "submitted" | "failed" | "cancelled">; summary: string };

export function applicationGoal(
  profile: Profile,
  job: { title: string; url: string },
  delivery: CvDelivery | null = profile.cvUrl ? { mode: "link", url: profile.cvUrl } : null,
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
    "1. If this is a listing, open the application form (Apply or the equivalent).",
    "2. Fill required fields from the details above.",
    "3. Do not invent a work history, a password, or a file. Do not create an account. If the form needs a login, a captcha, or a new account, stop and say so.",
    "4. Otherwise submit the form and read the confirmation on the next page. Include a screenshot URL when the run provides one.",
    "",
    "Return JSON with submitted (boolean), confirmation (string), notes (string), and screenshot (string, empty if none).",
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
        "The student has a CV saved on the bot, but it is not reachable from the internet.",
        "Do not invent a file or a URL.",
        "If the site requires a resume upload or a CV link, stop without submitting.",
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
  },
  required: ["submitted", "confirmation", "notes", "screenshot"],
} as const;

export function interpretRun(snapshot: RunSnapshot): RunOutcome {
  switch (snapshot.status) {
    case "PENDING":
    case "RUNNING":
      return { kind: "pending" };
    case "CANCELLED":
      return { kind: "done", status: "cancelled", summary: "Cancelled before it finished." };
    case "FAILED":
      return {
        kind: "done",
        status: "failed",
        summary: snapshot.errorMessage || "The application run failed.",
      };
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
  if (parsed.submitted === false) {
    return {
      kind: "done",
      status: "failed",
      summary: parsed.confirmation || parsed.notes || "The site did not accept the application.",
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
    summary: "The run finished without a clear submission. Check the job site before trying again.",
  };
}

/** A finished filler stopped because the site wants a login, a captcha, or a new account. */
export function applyBlocker(result: ApplicationResult): "login" | "captcha" | "account" | null {
  const text = `${result.confirmation}\n${result.notes}`.toLowerCase();
  if (/\bcaptcha\b/.test(text)) return "captcha";
  if (/\b(create an account|account creation|sign up|register an account)\b/.test(text)) return "account";
  if (/\b(log ?in|sign ?in)\b/.test(text)) return "login";
  return null;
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
  return submitted === undefined ? { confirmation, notes, screenshot } : { submitted, confirmation, notes, screenshot };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}
