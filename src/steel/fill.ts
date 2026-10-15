import { assertNever } from "../assert-never.js";

export type FieldKind = "text" | "email" | "tel" | "file" | "select" | "checkbox" | "password" | "hidden";

export interface PageField {
  id: string;
  kind: FieldKind;
  label: string;
  required: boolean;
}

/** The slice of a Playwright page the filler needs. Tests supply a fake. */
export interface SteelPage {
  goto(url: string): Promise<void>;
  url(): string;
  text(): Promise<string>;
  fields(): Promise<PageField[]>;
  fill(id: string, value: string): Promise<void>;
  select(id: string, value: string): Promise<void>;
  upload(id: string, filePath: string): Promise<void>;
  check(id: string): Promise<void>;
  /** Click the first control whose visible name matches and is not a login or signup. */
  click(pattern: RegExp): Promise<boolean>;
  screenshot(): Promise<Uint8Array>;
  wait(ms: number): Promise<void>;
}

export interface FillProfile {
  name: string;
  email: string;
  phone: string;
  school: string;
  field: string;
  level: string;
  graduationYear: string;
  city: string;
  links: string;
  skills: string;
  extras: Record<string, string>;
}

export interface FillInput {
  startUrl: string;
  profile: FillProfile;
  /** Path of the CV inside the Steel session. Empty when there is no file. */
  cvPath: string;
  captchaWaitMs: number;
}

export interface FillResult {
  submitted: boolean;
  confirmation: string;
  notes: string;
  image: Uint8Array | null;
}

const SUBMIT = /^(apply|apply now|submit|submit application|send|send application)$/i;
const OPEN_FORM = /\bapply\b/i;

/** Read the "Use only these details" lines from an application goal. */
export function profileFromTask(task: string): FillProfile {
  const lines = new Map<string, string>();
  for (const match of task.matchAll(/^- ([^:\n]+): (.+)$/gm)) {
    const key = match[1]?.trim().toLowerCase() ?? "";
    const value = match[2]?.trim() ?? "";
    if (key && value) lines.set(key, value);
  }
  const take = (...keys: string[]) => keys.map((key) => lines.get(key) ?? "").find((value) => value.length > 0) ?? "";
  const known = new Set([
    "full name",
    "email",
    "phone",
    "school",
    "course",
    "level",
    "graduation year",
    "location",
    "links",
    "skills",
  ]);
  const extras: Record<string, string> = {};
  for (const [key, value] of lines) {
    if (!known.has(key)) extras[key] = value;
  }
  return {
    name: take("full name"),
    email: take("email"),
    phone: take("phone"),
    school: take("school"),
    field: take("course"),
    level: take("level"),
    graduationYear: take("graduation year"),
    city: take("location"),
    links: take("links"),
    skills: take("skills"),
    extras,
  };
}

/**
 * Fill and submit a form the student already confirmed.
 * Login, a new account, and a captcha Steel could not clear stop without submitting.
 */
export async function fillConfirmedApplication(page: SteelPage, input: FillInput): Promise<FillResult> {
  await page.goto(input.startUrl);
  let fields = await page.fields();
  const early = blockerFrom(await page.text(), page.url(), fields);
  if (early) return stopped(early);
  if (!fields.some((field) => field.kind !== "hidden" && field.kind !== "password")) {
    const opened = await page.click(OPEN_FORM);
    if (opened) {
      await page.wait(300);
      fields = await page.fields();
    }
  }
  const captcha = await clearCaptcha(page, input.captchaWaitMs);
  if (captcha) return stopped(captcha);
  fields = await page.fields();
  const blocked = blockerFrom(await page.text(), page.url(), fields);
  if (blocked) return stopped(blocked);

  const missing = await writeFields(page, fields, input.profile);
  if (missing) return stopped(missing);
  const file = fields.find((field) => field.kind === "file");
  if (file?.required && !input.cvPath) return stopped("The form requires a CV file, so nothing was submitted.");
  if (file && input.cvPath) await page.upload(file.id, input.cvPath);

  const clicked = await page.click(SUBMIT);
  if (!clicked) return stopped("I could not find a submit button, so nothing was submitted.");
  await page.wait(300);
  const after = await page.text();
  if (looksLikeCaptcha(after)) return stopped("The site asked for a captcha.");
  const again = blockerFrom(after, page.url(), await page.fields());
  if (again) return stopped(again);
  if (!confirmed(after)) return stopped("The run finished without a clear submission.");
  return {
    submitted: true,
    confirmation: confirmationLine(after),
    notes: "",
    image: await page.screenshot(),
  };
}

function stopped(notes: string): FillResult {
  return { submitted: false, confirmation: "", notes, image: null };
}

async function clearCaptcha(page: SteelPage, waitMs: number): Promise<string | null> {
  if (!looksLikeCaptcha(await page.text())) return null;
  if (waitMs > 0) await page.wait(waitMs);
  if (looksLikeCaptcha(await page.text())) return "The site asked for a captcha.";
  return null;
}

async function writeFields(page: SteelPage, fields: readonly PageField[], profile: FillProfile): Promise<string | null> {
  for (const field of fields) {
    switch (field.kind) {
      case "hidden":
      case "file":
      case "password":
        break;
      case "checkbox":
        if (field.required && /\b(terms|privacy|consent|agree)\b/i.test(field.label)) await page.check(field.id);
        else if (field.required) return "The form asked for something that isn't in the profile, so nothing was submitted.";
        break;
      case "select":
      case "text":
      case "email":
      case "tel": {
        const value = valueFor(field, profile);
        if (value) {
          if (field.kind === "select") await page.select(field.id, value);
          else await page.fill(field.id, value);
        } else if (field.required) {
          return "The form asked for something that isn't in the profile, so nothing was submitted.";
        }
        break;
      }
      default:
        return assertNever(field.kind);
    }
  }
  return null;
}

function valueFor(field: PageField, profile: FillProfile): string {
  const text = field.label.toLowerCase();
  if (field.kind === "email" || /\be-?mail\b/.test(text)) return profile.email;
  if (field.kind === "tel" || /\b(phone|mobile)\b/.test(text)) return profile.phone;
  if (/\bfirst name\b/.test(text)) return profile.name.split(/\s+/)[0] ?? "";
  if (/\b(last name|surname)\b/.test(text)) return profile.name.split(/\s+/).slice(1).join(" ");
  if (/\b(full name|your name)\b/.test(text) || text === "name") return profile.name;
  if (/\b(school|university|college)\b/.test(text)) return profile.school;
  if (/\b(course|major|field of study|programme|program)\b/.test(text)) return profile.field;
  if (/\bgraduat/.test(text)) return profile.graduationYear;
  if (/\b(city|location)\b/.test(text)) return profile.city;
  if (/\bskills?\b/.test(text)) return profile.skills;
  if (/\b(linkedin|portfolio|website|url)\b/.test(text)) return profile.links;
  if (/\b(education|degree|level|qualification)\b/.test(text)) return profile.level;
  const extra = Object.entries(profile.extras).find(([key]) => key.length > 1 && text.includes(key.toLowerCase()));
  return extra?.[1]?.trim() ?? "";
}

function blockerFrom(text: string, url: string, fields: readonly PageField[]): string | null {
  const password = fields.some((field) => field.kind === "password");
  const loginUrl = /\/(?:login|signin|sign-in|log-in)(?:\/|$|\?)/i.test(url);
  if (!password && !loginUrl) return null;
  if (/\b(create an account|sign up|register an account)\b/i.test(text)) return "The site asked to create an account.";
  return "The site asked for a login.";
}

function looksLikeCaptcha(text: string): boolean {
  return /\b(captcha|recaptcha|hcaptcha|turnstile|not a robot|verify you are human)\b/i.test(text);
}

function confirmed(text: string): boolean {
  return /\b(thank you for applying|thanks for applying|application (?:has been |was )?received|successfully submitted|we have received your application|your application has been submitted)\b/i.test(text);
}

function confirmationLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const sentences = flat.split(/(?<=[.!?])\s+/).filter(Boolean);
  const start = sentences.findIndex((sentence) => confirmed(sentence));
  if (start < 0) return "Application received.";
  return sentences.slice(start, start + 2).join(" ").slice(0, 240);
}
