import { assertNever } from "../assert-never.js";
import { fitAnswer } from "../jobs/missing-answers.js";
import { LONG_OPTION_LIST, matchOptions, profileOption } from "../jobs/option-match.js";
import { skipsSignIn } from "../jobs/apply.js";
import { smartRecruitersApplyUrl } from "./smartrecruiters.js";

export type FieldKind = "text" | "email" | "tel" | "url" | "number" | "date" | "file" | "select" | "radio" | "checkbox" | "password" | "hidden";

export interface PageField {
  id: string;
  kind: FieldKind;
  label: string;
  required: boolean;
  /** Input name, used to find the control again when a generated id goes stale. */
  name?: string;
  /** Visible choices for a select or a radio group. */
  options?: readonly string[];
  /** Radio option label to the input id that selects it. */
  optionIds?: Readonly<Record<string, string>>;
  /** File input accept attribute. */
  accept?: string;
}

/** A required question the profile cannot answer. Options make a WhatsApp poll. */
export interface FieldAsk {
  label: string;
  options: string[];
  /** Input kind, so a stand-in or parsed answer can match the field (number, date, text...). */
  kind?: FieldKind;
  /** Checkbox group: the student may pick several. */
  multi?: boolean;
}

/** One field the filler wrote, for the proof the student sees. */
export interface FilledValue {
  label: string;
  value: string;
}

/** The slice of a Playwright page the filler needs. Tests supply a fake. */
export interface BrowserPage {
  goto(url: string): Promise<void>;
  url(): string;
  text(): Promise<string>;
  fields(): Promise<PageField[]>;
  /** False when a dropdown opened and no choice matched the value. */
  fill(id: string, value: string): Promise<boolean | void>;
  select(id: string, value: string): Promise<void>;
  /** Options of a custom dropdown (react-select). Null when the control is not one. */
  comboOptions?(id: string): Promise<string[] | null>;
  /** True when the page carries an invisible reCAPTCHA v3 (hidden response field or badge). */
  hasInvisibleCaptcha?(): Promise<boolean>;
  upload(id: string, filePath: string): Promise<void>;
  check(id: string): Promise<void>;
  /** Click the first control whose visible name matches and is not a login or signup. */
  click(pattern: RegExp): Promise<boolean>;
  /** Find a visible button by name without clicking it. For dry runs. */
  findButton?(pattern: RegExp): Promise<"enabled" | "disabled" | null>;
  /** src of an iframe holding a known applicant form, or "". */
  embeddedFormUrl?(): Promise<string>;
  /** Open collapsed accordions that look like role lists. Returns how many were opened. */
  openAccordions?(): Promise<number>;
  /** Expand a role in a listing and click that role's Apply control. */
  openRole?(title: string): Promise<boolean>;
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
  /** Path of the CV inside the browser session. Empty when there is no file. */
  cvPath: string;
  captchaWaitMs: number;
  /** When false, write the form and stop before the submit click. Defaults to submitting. */
  submit?: boolean;
  /** Stay on the current page. Used after the student signs in on this same session. */
  stay?: boolean;
  /** Poll the captcha solver. Absent waits captchaWaitMs and re-reads the page. */
  onCaptcha?: () => Promise<"clear" | "blocked">;
  /** Rewrites a job page to its application form (SmartRecruiters). Defaults to the public API lookup. */
  resolveUrl?: (url: string) => Promise<string>;
  /** Job title from the application goal, used to pick a role from a listing. */
  roleTitle?: string;
}

export interface FillResult {
  submitted: boolean;
  confirmation: string;
  notes: string;
  image: Uint8Array | null;
  /** Fields are written and the submit click is waiting for a yes. */
  readyToSubmit: boolean;
  /** Which step stopped or paused. Empty when the submit itself succeeded. */
  step: string;
  /** Required questions still unanswered. The first one is asked on WhatsApp. */
  asks: FieldAsk[];
  wall: "login" | "account" | "captcha" | null;
  /** Labels and values written before this result. */
  filled: FilledValue[];
}

const SUBMIT = /^(apply|apply now|submit|submit application|submit my application|send|send application|send my application|finish|complete application|verify|verify code|verify and submit|confirm and submit)$/i;
/** Steps before the last page of a multi-step form (SmartRecruiters, Workable, Teamtailor). */
const NEXT_STEP = /^(next|continue|next step|save and continue|save & continue|review|review application)$/i;
const MAX_FORM_STEPS = 5;
/** "Apply", "Apply for this job", "I'm interested", and the same in French, German, Spanish, Portuguese, Dutch, Italian. */
export const OPEN_FORM =
  /\b(?:apply|postuler|je postule|candidater|bewerben|jetzt bewerben|candidatar(?:-se|se)?|candidatura|postular(?:me|se)?|postula(?:ci[oó]n)?|aplicar|solliciteer|solliciteren|candidati|candidatati|i'?m interested|start (?:your |my )?application|begin (?:your )?application|submit (?:your |my )?(?:cv|resume|r[eé]sum[eé]))\b/i;
const APPLY_NOW = /^apply now$/i;
const APPLY_MANUAL = /\b(?:apply manually|autofill with resume|apply without (?:an )?account|continue as guest|apply as guest)\b/i;
const COOKIE = /^(accept all|accept all cookies|accept cookies|allow all|allow all cookies|i agree|got it)$/i;

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const EMAIL_APPLY =
  /\b(?:send|email|e-mail|mail|forward|submit|drop)\b[\s\S]{0,120}?\b(?:cv|resume|résumé|application|cover letter)\b|\b(?:cv|resume|résumé|application)\b[\s\S]{0,120}?\b(?:to|via|at)\b[\s\S]{0,60}?@/i;

/** The address to write to when the page asks for an email application instead of a form. */
export function emailApplicationAddress(text: string): string {
  if (!EMAIL_APPLY.test(text)) return "";
  return text.match(EMAIL)?.[0] ?? "";
}

/** Read the "Use only these details" lines from an application goal. */
const PHOTO_INPUT = /\b(photo|photograph|avatar|picture|headshot|selfie|portrait|profile (image|pic)|image)\b/i;
const CV_INPUT = /\b(resume|r[eé]sum[eé]|cv|curriculum vitae)\b/i;

/** True when a file input only takes images, or is labelled as a photo or avatar. */
export function isPhotoInput(field: Pick<PageField, "label" | "name" | "accept">): boolean {
  const text = `${field.label} ${field.name ?? ""}`;
  if (PHOTO_INPUT.test(text) && !CV_INPUT.test(text)) return true;
  const accept = (field.accept ?? "").toLowerCase().split(",").map((part) => part.trim()).filter(Boolean);
  return accept.length > 0 && accept.every((part) => part.startsWith("image/") || /^\.(jpe?g|png|gif|webp|heic|bmp|svg)$/.test(part));
}

/**
 * The file input that should get the CV. A resume/CV label or a document accept wins;
 * otherwise the first file input that isn't a photo. Never a photo or avatar input.
 */
export function cvFileField(fields: readonly PageField[]): PageField | undefined {
  const files = fields.filter((field) => field.kind === "file" && !isPhotoInput(field));
  const byLabel = files.find((field) => CV_INPUT.test(`${field.label} ${field.name ?? ""}`));
  if (byLabel) return byLabel;
  const byAccept = files.find((field) => /(\.pdf|\.docx?|application\/pdf|msword|officedocument)/i.test(field.accept ?? ""));
  if (byAccept) return byAccept;
  return files.find((field) => !/\b(cover letter|transcript|portfolio)\b/i.test(field.label)) ?? undefined;
}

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
 * Login, a new account, and a captcha the browser could not clear stop without submitting.
 */
export async function fillConfirmedApplication(page: BrowserPage, input: FillInput): Promise<FillResult> {
  const first = await fillOnce(page, input);
  // A page still showing a spinner gets one fresh load before the student hears it failed.
  if (first.step !== "page_load" || input.stay) return first;
  return fillOnce(page, input);
}

/** Little or no text and no controls: the page is still loading (a spinner), not a page without an Apply button. */
export function pageStillLoading(text: string, fields: readonly PageField[]): boolean {
  if (fields.some((field) => field.kind !== "hidden")) return false;
  const words = text.replace(/\s+/g, " ").trim();
  return words.length < 80 || /^(loading|please wait)\b/i.test(words);
}

async function fillOnce(page: BrowserPage, input: FillInput): Promise<FillResult> {
  if (!input.stay) {
    const resolve = input.resolveUrl ?? ((url: string) => smartRecruitersApplyUrl(url));
    const start = await resolve(input.startUrl).catch(() => input.startUrl);
    await page.goto(start);
  }
  await page.click(COOKIE);
  let fields = await page.fields();
  const early = blockerFrom(await page.text(), page.url(), fields);
  if (early) return halted(page, early.step, early.notes, early.wall, []);
  if (!applicationReached(fields)) {
    const opened = await page.click(APPLY_NOW);
    if (opened) {
      await page.wait(300);
      fields = await page.fields();
    }
  }
  if (!formFields(fields)) {
    const opened = await page.click(OPEN_FORM);
    if (opened) {
      await page.wait(300);
      fields = await page.fields();
    }
  }
  if (!formFields(fields)) {
    const manual = await page.click(APPLY_MANUAL);
    if (manual) {
      await page.wait(300);
      fields = await page.fields();
    }
  }
  if (!formFields(fields) && page.embeddedFormUrl) {
    // Career pages often embed the ATS form in an iframe; open it directly so its fields are readable.
    const embedded = await page.embeddedFormUrl().catch(() => "");
    if (embedded && embedded !== page.url()) {
      await page.goto(embedded);
      await page.click(COOKIE);
      fields = await page.fields();
      if (!formFields(fields) && (await page.click(OPEN_FORM))) {
        await page.wait(300);
        fields = await page.fields();
      }
    }
  }
  if (!formFields(fields) && page.openAccordions) {
    // Role lists often hide the Apply button inside a collapsed accordion.
    for (let pass = 0; pass < 6 && !formFields(fields); pass += 1) {
      await page.openAccordions().catch(() => 0);
      await page.wait(1_500);
      fields = await page.fields();
    }
    // A role is often plain text; opening it reveals its own Apply Now button.
    const role = input.roleTitle?.trim() ?? "";
    if (!formFields(fields) && role && page.openRole) {
      const opened = await page.openRole(role).catch(() => false);
      if (opened) {
        await page.wait(800);
        fields = await page.fields();
      }
    }
  }
  fields = await page.fields();
  if (!formFields(fields) && (await captchaStillBlocking(page, input, "wall"))) {
    return halted(page, "captcha", "The site asked for a captcha.", "captcha", []);
  }
  fields = await page.fields();
  const blocked = blockerFrom(await page.text(), page.url(), fields);
  if (blocked) return halted(page, blocked.step, blocked.notes, blocked.wall, []);
  if (!formFields(fields)) {
    const ats = boardSignIn(await page.text(), page.url());
    if (ats) return halted(page, "sign_in", ats === "account" ? "The site asked to create an account." : "The site asked for a login.", ats, []);
    // Slow single-page apps render the button late: one more look before giving up.
    await page.wait(2_000);
    if (await page.click(OPEN_FORM)) await page.wait(1_000);
    fields = await page.fields();
  }
  if (!formFields(fields)) {
    const text = await page.text();
    if (captchaChallenge(text)) return halted(page, "captcha", "The site asked for a captcha.", "captcha", []);
    const address = emailApplicationAddress(text);
    if (address) {
      return halted(page, "email_apply", `This one applies by email: ${address}. Send your CV and a short note there.`, null, []);
    }
    if (pageStillLoading(text, fields)) {
      return halted(page, "page_load", "The application page didn't finish loading, so nothing was filled or submitted.", null, []);
    }
    return halted(page, "click_apply", "I could not find an Apply button, so nothing was filled or submitted.", null, []);
  }

  const written = await writeFields(page, fields, input.profile);
  const filled = written.filled;
  const file = cvFileField(fields);
  if (file?.required && !input.cvPath) return halted(page, "upload_cv", "The form requires a CV file, so nothing was submitted.", null, filled);
  if (file && input.cvPath) {
    await page.upload(file.id, input.cvPath);
    filled.push({ label: file.label || "CV", value: "attached" });
  }
  if (written.asks.length > 0) {
    const first = written.asks[0];
    return {
      submitted: false,
      confirmation: "",
      notes: first ? `The form asked for ${first.label}, and that isn't in the profile.` : "The form asked for something that isn't in the profile.",
      image: await shot(page),
      readyToSubmit: false,
      step: "screening",
      asks: written.asks,
      wall: null,
      filled,
    };
  }

  if (await captchaStillBlocking(page, input, "confirm")) {
    return halted(page, "captcha", "The site asked for a captcha.", "captcha", filled);
  }

  if (input.submit === false) {
    if (filled.length === 0) {
      return halted(page, "click_apply", "I could not find an Apply button, so nothing was submitted.", null, filled);
    }
    return {
      submitted: false,
      confirmation: "Filled. Waiting for confirm.",
      notes: "",
      image: await shot(page),
      readyToSubmit: true,
      step: "confirm",
      asks: [],
      wall: null,
      filled,
    };
  }

  return clickSubmitAndRead(page, input, filled, fields);
}

/**
 * Click Submit and read what the site did: a thank-you page, a captcha, a login wall, an emailed code,
 * a validation error, or a second page of questions (filled from the profile, else asked).
 */
async function clickSubmitAndRead(page: BrowserPage, input: FillInput, filled: FilledValue[], before: readonly PageField[]): Promise<FillResult> {
  let known = new Set(before.map((field) => field.id));
  for (let round = 0; round < 3; round += 1) {
    const startUrl = page.url();
    const clicked = await page.click(SUBMIT);
    if (!clicked) {
      return round === 0
        ? halted(page, "submit", "I could not find a submit button, so nothing was submitted.", null, filled)
        : halted(page, "submit_unclear", "I answered the extra questions but could not find the final submit button. It may not have gone through.", null, filled);
    }
    await page.wait(300);
    if (await captchaStillBlocking(page, input, "confirm")) {
      return halted(page, "captcha", "After Submit the site showed a \"verify you're human\" check that I couldn't clear. Nothing was confirmed.", "captcha", filled);
    }
    const after = await settleAfterSubmit(page);
    const fields = await page.fields();
    const state = afterSubmitState(after, page.url(), fields, startUrl);
    switch (state.kind) {
      case "confirmed":
        return { submitted: true, confirmation: state.line, notes: "", image: await page.screenshot(), readyToSubmit: false, step: "", asks: [], wall: null, filled };
      case "wall":
        return halted(page, "sign_in", state.notes, state.wall, filled);
      case "email_code":
        return {
          ...(await halted(page, "email_code", state.notes, null, filled)),
          asks: [{ label: EMAIL_CODE_LABEL, options: [], kind: "text" }],
        };
      case "rejected":
        return halted(page, "submit", state.notes, null, filled);
      case "unclear": {
        // An invisible reCAPTCHA v3 makes Greenhouse (and others) silently drop the submit: no POST,
        // no navigation, no error. Report it as a captcha and hand off instead of "no confirmation".
        if (await page.hasInvisibleCaptcha?.()) {
          return halted(
            page,
            "captcha",
            "After Submit nothing happened because the form runs an invisible reCAPTCHA that blocked it. Nothing was submitted: open the form yourself at the link to finish.",
            "captcha",
            filled,
          );
        }
        // The submit did not take: the form is still here. Re-read and re-fill every required
        // control, because a field the first pass thought it filled (a react-select country, a lazy
        // list) can still be empty. A still-empty required field comes back as a question + screenshot.
        const required = fields.filter((field) => field.required && field.kind !== "hidden" && field.kind !== "password");
        const written = await writeFields(page, required, input.profile);
        filled.push(...written.filled);
        if (written.asks.length > 0) {
          const first = written.asks[0];
          return {
            ...(await halted(page, "screening", first ? `After Submit the site still needs: ${first.label}.` : "After Submit the site still needs more.", null, filled)),
            asks: written.asks,
          };
        }
        const fresh = required.filter((field) => !known.has(field.id));
        if (fresh.length === 0) return halted(page, "submit_unclear", state.notes, null, filled);
        known = new Set(fields.map((field) => field.id));
        continue;
      }
      default:
        return assertNever(state);
    }
  }
  return halted(page, "submit_unclear", "The site kept asking for more after Submit, so I stopped. It may not have gone through.", null, filled);
}

/** Label of the ask for a code the site emailed after Submit. valueFor writes the answer into a code box. */
export const EMAIL_CODE_LABEL = "Verification code (check your email)";

export type AfterSubmit =
  | { kind: "confirmed"; line: string }
  | { kind: "wall"; wall: "login" | "account"; notes: string }
  | { kind: "email_code"; notes: string }
  | { kind: "rejected"; notes: string }
  | { kind: "unclear"; notes: string };

const EMAIL_CODE =
  /\b(?:sent (?:you )?an? (?:authentication|verification|security|one[- ]time|6[- ]digit) code|(?:authentication|verification) code (?:to|on) your e-?mail|enter the (?:\d[- ]digit )?code (?:we|that we) (?:sent|e-?mailed)|check your e-?mail for (?:a|the) (?:code|verification)|verify your e-?mail(?: address)? to (?:submit|continue|complete))\b/i;
const SITE_REJECTED =
  /\b(?:cannot submit your application[^.\n]*|could not submit your application[^.\n]*|unable to submit your application[^.\n]*|there (?:was|were) (?:an )?(?:error|problems?)[^.\n]{0,60}(?:submit|application)[^.\n]*|please (?:correct|fix|review) the (?:errors?|highlighted fields?|fields? below)[^.\n]*|an error occurred, please try again[^.\n]*|something went wrong[^.\n]*)/i;
// A real validation error means a specific field failed. A line that is exactly the form's own
// legend — "* indicates a required field" — or a bare "X is required" with no field name is not one.
const FIELD_ERROR = /^(?=[^\n]*\b(?:is required|required field|this field is required|indicates a required field|please enter a valid [^\n]{0,40}|invalid (?:e-?mail|phone(?: number)?|value|format)|must be a valid [^\n]{0,40}|e-?mails? (?:do not|don't) match))\s*[^\n]*$/im;
const FIELD_LEGEND = /^\s*\*?\s*indicates a required field\s*$/im;
const WEAK_SUCCESS = /\b(?:thank you|thanks|success(?:fully)?|submitted|received|we'?ll be in touch|confirmation)\b/i;
/** Specific enough to trust without a URL change: Lever and others confirm in place. */
const STRONG_SUCCESS = /\b(?:thank(?:s| you)[^.]{0,40}(?:apply|application)|application (?:has been |was )?(?:received|submitted)|we(?:.ve| have)? received your application)\b/i;

/** What the page shows after a Submit click. Pure, so each site's wording can be tested. */
export function afterSubmitState(text: string, url: string, fields: readonly PageField[], beforeUrl = ""): AfterSubmit {
  if (confirmed(text, url)) return { kind: "confirmed", line: confirmationLine(text) };
  const wall = pageWall(text, url, fields);
  if (wall === "login" || wall === "account") {
    if (!skipsSignIn(url)) {
      return {
        kind: "wall",
        wall,
        notes:
          wall === "account"
            ? "After Submit the site asked you to create an account before it accepts the application. Nothing was confirmed."
            : "After Submit the site asked you to sign in before it accepts the application. Nothing was confirmed.",
      };
    }
  }
  if (EMAIL_CODE.test(text)) {
    return { kind: "email_code", notes: "After Submit the site emailed you a verification code and wants it before it accepts the application." };
  }
  const rejected = text.match(SITE_REJECTED)?.[0] ?? (FIELD_LEGEND.test(text) ? "" : text.match(FIELD_ERROR)?.[0] ?? "");
  if (rejected) {
    const said = rejected.replace(/\s+/g, " ").trim().slice(0, 160);
    return { kind: "rejected", notes: `The site didn't accept the form. It said: "${said}". Nothing was submitted.` };
  }
  // The form is gone and the page says it was received, even when the URL stayed: the site took it.
  if (!formFields(fields) && STRONG_SUCCESS.test(text) && !captchaMention(text)) {
    return { kind: "confirmed", line: confirmationLine(text) };
  }
  // The form is gone and the page moved on with a thank-you-ish word: the site took it.
  const moved = beforeUrl !== "" && pathOf(beforeUrl) !== pathOf(url);
  if (moved && !formFields(fields) && WEAK_SUCCESS.test(text) && !captchaMention(text)) {
    return { kind: "confirmed", line: confirmationLine(text) };
  }
  return {
    kind: "unclear",
    notes: "I clicked Submit, but the site showed no confirmation and no error. It may or may not have gone through, so check your email for a confirmation before you retry.",
  };
}

function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url;
  }
}

/** A login or create-account wall, or a captcha. Password values are never read. */
export function pageWall(text: string, url: string, fields: readonly PageField[]): "login" | "account" | "captcha" | null {
  if (captchaChallenge(text)) return "captcha";
  if (captchaMention(text) && !formFields(fields)) return "captcha";
  const password = fields.some((field) => field.kind === "password");
  const loginUrl = /\/(?:login|signin|sign-in|log-in)(?:\/|$|\?)/i.test(url);
  if (!password && !loginUrl) return null;
  if (/\b(create an account|create account|sign up|register an account)\b/i.test(text)) return "account";
  return "login";
}

/** Click submit on a form that was already filled. Does not read or write password fields. */
export async function submitFilledPage(
  page: BrowserPage,
  options: {
    captchaWaitMs?: number;
    onCaptcha?: () => Promise<"clear" | "blocked">;
    dryRun?: boolean;
    /** Answers for a second page of questions that opens after Submit. */
    profile?: FillProfile;
  } = {},
): Promise<FillResult> {
  const fields = await page.fields();
  const blocked = blockerFrom(await page.text(), page.url(), fields);
  if (blocked) return halted(page, blocked.step, blocked.notes, blocked.wall, []);
  const input: FillInput = {
    startUrl: page.url(),
    profile: options.profile ?? profileFromTask(""),
    cvPath: "",
    captchaWaitMs: options.captchaWaitMs ?? 0,
    ...(options.onCaptcha ? { onCaptcha: options.onCaptcha } : {}),
  };
  if (await captchaStillBlocking(page, input, "confirm")) {
    return halted(page, "captcha", "The site asked for a captcha.", "captcha", []);
  }
  // Multi-step forms: Next until a Submit shows. A step that adds required fields stops for the student.
  for (let step = 0; step < MAX_FORM_STEPS; step += 1) {
    if (options.dryRun) {
      if (await page.findButton?.(SUBMIT)) break;
    } else if (!page.findButton || (await page.findButton(SUBMIT))) break;
    if (!(await page.click(NEXT_STEP))) break;
    await page.wait(1_500);
  }
  if (options.dryRun) {
    const state = (await page.findButton?.(SUBMIT)) ?? null;
    const notes = state === "enabled" ? "Dry run: the submit button is ready. Not clicked." : state === "disabled" ? "Dry run: the submit button is disabled." : "Dry run: no submit button found.";
    return { ...(await halted(page, "submit", notes, null, [])), readyToSubmit: state === "enabled" };
  }
  return clickSubmitAndRead(page, input, [], await page.fields());
}

async function halted(
  page: BrowserPage,
  step: string,
  notes: string,
  wall: FillResult["wall"],
  filled: FilledValue[],
): Promise<FillResult> {
  return { submitted: false, confirmation: "", notes, image: await shot(page), readyToSubmit: false, step, asks: [], wall, filled };
}

async function shot(page: BrowserPage): Promise<Uint8Array | null> {
  try {
    return await page.screenshot();
  } catch {
    return null;
  }
}

function formFields(fields: readonly PageField[]): boolean {
  return fields.some((field) => field.kind !== "hidden" && field.kind !== "password");
}

/**
 * Workday, Avature, Taleo, iCIMS, SuccessFactors, and LinkedIn ask the student to sign in.
 * A header link on a job description is not enough. The apply path or a sign-in modal is.
 */
export function boardSignIn(text: string, url: string): "login" | "account" | null {
  const host = /(myworkday\.com|workdayjobs\.com|avature\.net|taleo\.net|icims\.com|successfactors\.com|linkedin\.com)/i.test(url);
  if (!host) return null;
  const account = /\b(create an account|create account|sign up|register an account)\b/i.test(text);
  const login = /\b(sign[\s-]?in|log[\s-]?in)\b/i.test(text);
  if (!account && !login) return null;
  const applyPath = /\/apply(?:\/|$|\?)|\/(?:login|signin|sign-in|log-in)(?:\/|$|\?)/i.test(url);
  const linkedInGate = /linkedin\.com/i.test(url) && /\b(join or sign in|sign in to)\b/i.test(text);
  const modal = /\b(sign[\s-]?in to (?:apply|continue)|create an account to apply)\b/i.test(text);
  if (!applyPath && !linkedInGate && !modal) return null;
  return account ? "account" : "login";
}

/** True when a captcha is still in the way after the solver has had its turn. */
async function captchaStillBlocking(page: BrowserPage, input: FillInput, mode: "wall" | "confirm"): Promise<boolean> {
  const blocking = async (): Promise<boolean> => {
    const text = await page.text();
    if (mode === "confirm") return captchaChallenge(text);
    if (formFields(await page.fields())) return false;
    return captchaChallenge(text) || captchaMention(text);
  };
  if (!(await blocking())) return false;
  if (input.onCaptcha) {
    const outcome = await input.onCaptcha();
    if (outcome === "clear" && !(await blocking())) return false;
    return true;
  }
  if (input.captchaWaitMs > 0) {
    await page.wait(input.captchaWaitMs);
    if (!(await blocking())) return false;
  }
  return true;
}

async function writeFields(
  page: BrowserPage,
  fields: readonly PageField[],
  profile: FillProfile,
): Promise<{ asks: FieldAsk[]; filled: FilledValue[] }> {
  const asks: FieldAsk[] = [];
  const filled: FilledValue[] = [];
  for (const field of fields) {
    try {
      await writeField(page, field, profile, asks, filled);
    } catch {
      if (field.required) asks.push(askFor(field));
    }
  }
  return { asks, filled };
}

/** One control. A throw is caught by the caller so the rest of the form still fills. */
async function writeField(
  page: BrowserPage,
  field: PageField,
  profile: FillProfile,
  asks: FieldAsk[],
  filled: FilledValue[],
): Promise<void> {
  if (isSearchField(field)) return;
  switch (field.kind) {
    case "hidden":
    case "file":
    case "password":
      return;
    case "checkbox":
      if ((field.options?.length ?? 0) > 1 && field.optionIds) {
        const wanted = valueFor(field, profile)
          .split(/\s*(?:,|;|\/|\band\b)\s*/i)
          .map((part) => pickListed(field.label, part, field.options ?? []))
          .filter(Boolean);
        if (wanted.length === 0) {
          if (field.required) asks.push({ ...askFor(field), multi: true });
          return;
        }
        for (const choice of new Set(wanted)) {
          const optionId = field.optionIds[choice];
          if (optionId) await page.check(optionId);
        }
        filled.push({ label: field.label, value: [...new Set(wanted)].join(", ") });
        return;
      }
      if (field.required && /\b(terms|privacy|consent|agree|personal data|data processing)\b/i.test(field.label)) {
        await page.check(field.id);
        filled.push({ label: field.label || "Confirmation", value: "yes" });
      } else if (field.required) asks.push({ label: field.label || "Confirmation", options: [] });
      return;
    case "radio": {
      const choice = selectValue(field, choiceValue(field, profile, field.options ?? []));
      const optionId = choice ? field.optionIds?.[choice] : "";
      if (!choice || !optionId) {
        if (field.required) asks.push(askFor(field));
        return;
      }
      await page.check(optionId);
      filled.push({ label: field.label || choice, value: choice });
      return;
    }
    case "select": {
      const value = selectValue(field, choiceValue(field, profile, field.options ?? []));
      if (!value) {
        if (field.required) asks.push(askFor(field));
        return;
      }
      await selectField(page, field.id, value);
      filled.push({ label: field.label || field.id, value });
      return;
    }
    case "number":
    case "date":
    case "url":
    case "text":
    case "email":
    case "tel": {
      const combo = field.kind === "text" && page.comboOptions ? await page.comboOptions(field.id) : null;
      if (combo && combo.length > 0) {
        // A dropdown takes one of its own options, never free text and never an invented choice.
        const wanted = choiceValue(field, profile, combo);
        const picked = pickListed(field.label, wanted, combo);
        // A long list is lazy-loaded (a virtual country dropdown shows its first ~60 of hundreds), so
        // the student's country may not be in the loaded slice. The fill itself type-searches the real list.
        if (!picked && wanted && combo.length >= LONG_OPTION_LIST) {
          const chosen = await page.fill(field.id, wanted);
          if (chosen === false) {
            if (field.required) asks.push(askFor(field));
            return;
          }
          filled.push({ label: field.label || field.id, value: wanted });
          return;
        }
        if (!picked) {
          // The loaded slice is short and the answer still does not fit: ask the student, but for a
          // long list do NOT hand back the truncated slice as if it were every option. A free-text
          // ask lets the student type the value and the fill type-searches the real dropdown.
          const ask =
            combo.length >= LONG_OPTION_LIST
              ? { label: field.label || field.id, options: [], kind: "text" as const }
              : { label: field.label || field.id, options: combo, kind: "select" as const };
          if (field.required) asks.push(ask);
          return;
        }
        const chosen = await page.fill(field.id, picked);
        if (chosen === false) {
          if (field.required) asks.push({ label: field.label || field.id, options: combo, kind: "select" });
          return;
        }
        filled.push({ label: field.label || field.id, value: picked });
        return;
      }
      const value = writableValue(field, valueFor(field, profile));
      if (!value) {
        if (field.required) asks.push(askFor(field));
        return;
      }
      const accepted = await page.fill(field.id, value);
      if (accepted === false) {
        if (field.required) asks.push(askFor(field));
        return;
      }
      filled.push({ label: field.label || field.id, value });
      return;
    }
    default:
      return assertNever(field.kind);
  }
}

/** A posting search box is not the application. Email, name, phone, or a CV field means the form is open. */
function applicationReached(fields: readonly PageField[]): boolean {
  return fields.some((field) => {
    if (field.kind === "hidden" || field.kind === "password" || isSearchField(field)) return false;
    if (field.kind === "email" || field.kind === "tel" || field.kind === "file") return true;
    return /\b(e-?mail|full name|first name|last name|resume|curriculum|phone|mobile)\b/i.test(field.label);
  });
}

/** Honeypots ("Please leave this field blank") and captcha token boxes must stay empty. */
const TRAP_FIELD = /\bleave (?:this )?(?:field )?(?:blank|empty)\b|\brecaptcha\b|\bh-?captcha\b|\bhoneypot\b|\bcf-turnstile\b/i;

function isSearchField(field: PageField): boolean {
  if (TRAP_FIELD.test(field.label) || TRAP_FIELD.test(field.name ?? "")) return true;
  if (field.kind !== "text") return false;
  const label = field.label.trim().toLowerCase();
  const name = (field.name ?? "").trim().toLowerCase();
  if (name === "search" || name === "q" || name === "query") return true;
  return label === "search" || label === "search jobs" || /^search\b/.test(label);
}

function valueFor(field: PageField, profile: FillProfile): string {
  const text = field.label.toLowerCase();
  const code = profile.extras[EMAIL_CODE_LABEL]?.trim() ?? "";
  if (code && isCodeBox(field)) return code.replace(/\s+/g, "");
  const extra = Object.entries(profile.extras)
    .filter(([key, value]) => key.length > 1 && value.trim() && text.includes(key.toLowerCase()))
    .sort((left, right) => right[0].length - left[0].length)[0];
  const saved = extra?.[1]?.trim() ?? "";
  // A country/dropdown control has its own answer: the student's typed country, wherever it was
  // asked (e.g. "current country of residence"), wins over the generic extras match above.
  if (/\b(country|nationality|citizenship)\b/.test(text) && field.kind !== "number" && field.kind !== "date" && field.kind !== "email") {
    const country = countryFromExtras(profile.extras);
    if (country) return country;
  }
  if (field.kind === "url" || isProfileUrlLabel(text)) {
    const site = text.match(/\b(linkedin|github|twitter|facebook|behance|dribbble)\b/)?.[1];
    if (site) return siteUrl(saved, site) || siteUrl(profile.links, site);
    return firstUrl(saved) || firstUrl(profile.links);
  }
  if (field.kind === "number") return numberValue(saved) || numberValue(profileNumber(text, profile));
  if (field.kind === "date") return dateValue(saved) || dateValue(/graduat/.test(text) ? profile.graduationYear : "");
  if (saved) return saved;
  if (field.kind === "email" || /\be-?mail\b/.test(text)) return profile.email;
  if (field.kind === "tel" || /\b(phone|mobile)\b/.test(text)) return profile.phone;
  if (/\bfirst name\b/.test(text)) return profile.name.split(/\s+/)[0] ?? "";
  if (/\b(last name|surname)\b/.test(text)) return profile.name.split(/\s+/).slice(1).join(" ");
  if (/\b(full name|your name)\b/.test(text) || text === "name") return profile.name;
  if (/^(school|university|college)\b/.test(text)) return profile.school;
  if (/^(course|major|field of study|programme|program)\b/.test(text)) return profile.field;
  if (/^graduat/.test(text) || /\bgraduation year\b/.test(text)) return profile.graduationYear;
  if (/^(city|location)\b/.test(text) || /\blocation \(city\)/.test(text)) return profile.city;
  if (/\bskills?\b/.test(text) && !/\b(rate|proficiency|level of skill|coding)\b/.test(text)) return profile.skills;
  if (/^(education|degree|level|qualification)\b/.test(text)) return degreeChoice(profile.level);
  return "";
}

/** The country the student typed, from any saved answer whose label is about a country or residence. */
function countryFromExtras(extras: Record<string, string>): string {
  for (const [label, value] of Object.entries(extras)) {
    const text = label.toLowerCase();
    if (!/\b(country|nationality|citizenship|residence|location)\b/.test(text)) continue;
    const answer = value.trim();
    if (!answer || /^(yes|no|other)$/i.test(answer)) continue;
    return answer;
  }
  return "";
}

/** A one-time code box: "Authentication code", "Enter code", an input named otp. Never a postal or promo code. */
export function isCodeBox(field: Pick<PageField, "label" | "name" | "kind">): boolean {
  if (field.kind !== "text" && field.kind !== "number" && field.kind !== "tel") return false;
  const text = `${field.label} ${field.name ?? ""}`.toLowerCase();
  if (/\b(zip|postal|post|promo|coupon|discount|referral|country|area|dial|sort)\b/.test(text)) return false;
  return /\b(otp|one[- ]time|passcode|verification|authentication|security code|enter (?:the )?code|code)\b/.test(text);
}

/** A URL, number, or date control only receives a value of that type. "Yes" is not one of those. */
function writableValue(field: PageField, raw: string): string {
  switch (field.kind) {
    case "number":
      return numberValue(raw);
    case "date":
      return dateValue(raw);
    case "url":
      return firstUrl(raw);
    case "text":
    case "email":
    case "tel":
      return raw.trim();
    case "file":
    case "select":
    case "radio":
    case "checkbox":
    case "password":
    case "hidden":
      return raw.trim();
    default:
      return assertNever(field.kind);
  }
}

function isProfileUrlLabel(text: string): boolean {
  if (/\b(how did you hear|where did you|hear about|referral)\b/.test(text)) return false;
  return /\b(linkedin|github|portfolio|website|profile url)\b/.test(text) || /\burl\b/.test(text);
}

function profileNumber(text: string, profile: FillProfile): string {
  if (/graduat/.test(text)) return profile.graduationYear;
  return "";
}

function numberValue(raw: string): string {
  const text = raw.trim().replace(/,/g, "");
  if (/^-?\d+(\.\d+)?$/.test(text)) return text;
  const years = text.match(/^(\d+)\s*years?$/i);
  return years?.[1] ?? "";
}

function dateValue(raw: string): string {
  const text = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  if (/^(19|20)\d{2}$/.test(text)) return `${text}-01-01`;
  return "";
}

/** A link on the named site only: a GitHub URL never goes into a LinkedIn box. */
function siteUrl(raw: string, site: string): string {
  for (const part of raw.split(/[\s,;]+/)) {
    const url = firstUrl(part);
    if (url && new RegExp(`(^|[./])${site}\\.com/`, "i").test(url)) return url;
  }
  return "";
}

function firstUrl(raw: string): string {
  const match = raw.match(/https?:\/\/\S+/i) ?? raw.match(/\b(?:www\.)?(?:linkedin|github)\.com\/\S+/i);
  if (!match?.[0]) return "";
  const url = match[0].replace(/[),.;]+$/, "");
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/** A select value that is one of the visible choices. A long list can still take a value the page has further down. */
/**
 * The answer for a choice control: what the student gave, else what their saved profile points to
 * (a "Country +234" list from their phone number). Empty when neither fits.
 */
function choiceValue(field: PageField, profile: FillProfile, options: readonly string[]): string {
  const given = valueFor(field, profile);
  if (given) return given;
  return profileOption(field.label, options, { phone: profile.phone });
}

function selectValue(field: PageField, value: string): string | null {
  const options = field.options ?? [];
  if (!value) return null;
  if (options.length === 0) return value;
  const hits = matchOptions(value, options);
  if (hits.length === 1) return hits[0] ?? null;
  if (hits.length > 1 && options.length > LONG_OPTION_LIST) return null;
  let best = "";
  let bestRank = 99;
  for (const option of options) {
    const rank = optionScore(option, value);
    if (rank < bestRank) {
      bestRank = rank;
      best = option;
    }
  }
  if (best && bestRank <= 2) return best;
  if (options.length >= 8) return value;
  return null;
}

function optionScore(option: string, value: string): number {
  const left = option.trim().toLowerCase();
  const right = value.trim().toLowerCase();
  if (!left || !right) return 99;
  if (left === right) return 0;
  if (left.startsWith(`${right},`) || left.startsWith(`${right} `)) return 1;
  const escaped = right.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\b${escaped}\\b`, "i").test(option)) return 2;
  return 99;
}

function askFor(field: PageField): FieldAsk {
  return {
    label: field.label || field.id,
    // Every real option; the poll trims to WhatsApp's 12 and adds Other when needed.
    options: [...(field.options ?? [])].filter((option) => option.trim()),
    kind: field.kind,
  };
}

/**
 * The listed option for a student's answer: the exact or closest fitting option, else "Other"
 * when the form has one. Empty when nothing fits, so the student is asked instead of guessed for.
 */
export function pickListed(label: string, value: string, options: readonly string[]): string {
  const answer = value.trim();
  if (!answer || options.length === 0) return "";
  // "Nigeria" -> "Nigeria +234", never "Niger +227"; "+234" -> the one option with that code.
  const hits = matchOptions(answer, options);
  if (hits.length === 1) return hits[0] ?? "";
  if (hits.length > 1 && options.length > LONG_OPTION_LIST) return "";
  const fitted = fitAnswer(label, answer, options);
  const exact = options.find((option) => option.trim().toLowerCase() === fitted.trim().toLowerCase());
  if (exact) return exact;
  return options.find((option) => /^other\b/i.test(option.trim())) ?? "";
}

async function selectField(page: BrowserPage, id: string, value: string): Promise<boolean> {
  await page.select(id, value);
  return true;
}

function degreeChoice(level: string): string {
  const text = level.toLowerCase();
  if (/\b(bsc|b\.sc|ba|bachelor|undergraduate)\b/.test(text)) return "Bachelor's Degree";
  if (/\b(msc|m\.sc|ma|mba|master)\b/.test(text)) return "Master's Degree";
  if (/\b(phd|ph\.d|dphil|doctorate)\b/.test(text)) return "Doctor of Philosophy";
  return level;
}

function blockerFrom(
  text: string,
  url: string,
  fields: readonly PageField[],
): { step: string; notes: string; wall: FillResult["wall"] } | null {
  const wall = pageWall(text, url, fields);
  if (wall === "login" || wall === "account") {
    if (skipsSignIn(url)) return null;
  }
  switch (wall) {
    case null:
    case "captcha":
      return null;
    case "account":
      return { step: "sign_in", notes: "The site asked to create an account.", wall };
    case "login":
      return { step: "sign_in", notes: "The site asked for a login.", wall };
    default:
      return assertNever(wall);
  }
}

/** A challenge the student or browser must solve. A footer badge is not one of these. */
export function captchaChallenge(text: string): boolean {
  return (
    /\b(not a robot|verify you are human|please (?:solve|complete) the captcha|i'?m not a robot|select all (?:images|squares))\b/i.test(text) ||
    // SmartRecruiters / DataDome bot check.
    /\bverification required\b[\s\S]{0,400}\b(?:unusual activity|audio verification|visual verification|slide right)\b/i.test(text)
  );
}

/** A captcha is mentioned. On a page that already has fields, this is not a reason to stop. */
function captchaMention(text: string): boolean {
  // reCAPTCHA v3 is on every Greenhouse/other page invisibly; the word "recaptcha" alone is not a
  // wall. Count a real mention only when a challenge is asked, or a visible captcha is named.
  return /\b(hcaptcha|turnstile|cloudflare)\b|\b(?:verify|prove) (?:you are|you'?re) (?:human|not a robot)\b/i.test(text);
}

/** Greenhouse and others navigate to a thank-you page a few seconds after submit; wait for it (bounded). */
async function settleAfterSubmit(page: BrowserPage, budgetMs = 15_000): Promise<string> {
  let text = await page.text();
  for (let waited = 0; waited < budgetMs && !confirmed(text, page.url()); waited += 1_000) {
    await page.wait(1_000);
    text = await page.text();
  }
  return text;
}

export function confirmed(text: string, url = ""): boolean {
  // SmartRecruiters oneclick-ui routes to .../publication/<uuid>/success; others use /confirmation or /thank-you.
  if (/\/(?:confirmation|success|thank-?you|thanks|application-submitted)(?:[/?#]|$)|[?&]submitted=true/i.test(url)) return true;
  return CONFIRMED_TEXT.test(text);
}

const CONFIRMED_PHRASES = [
  "thank you for applying",
  "thanks for applying",
  "application (?:has been |was )?received",
  "successfully submitted",
  "submitted successfully",
  "we have received your application",
  "your application has been submitted",
  "application has been submitted",
  "thanks? you for your application",
  "your application (?:has been |was )?sent",
  "application sent successfully",
  "we'?ve received your application",
  // SmartRecruiters: "Application submitted!" / "Your application for <job> at <brand> has been submitted successfully."
  "application submitted",
  "your application for [^\\n]{1,160}? (?:has been|was) (?:successfully )?(?:submitted|received|sent)",
  "you(?:'ve| have) successfully applied",
];
const CONFIRMED_TEXT = new RegExp(`\\b(?:${CONFIRMED_PHRASES.join("|")})\\b`, "i");

function confirmationLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const sentences = flat.split(/(?<=[.!?])\s+/).filter(Boolean);
  const start = sentences.findIndex((sentence) => confirmed(sentence));
  if (start < 0) return "Application received.";
  return sentences.slice(start, start + 2).join(" ").slice(0, 240);
}
