import type { OutreachAction } from "../outreach/flow.js";
import { assertNever } from "../assert-never.js";
import { parseSearchText } from "../jobs/constraints.js";
import { countryCodeFor } from "../opportunities/places.js";
import { parseEducation } from "../opportunities/student.js";
import type { EducationLevel, OpportunityType, TrainingProgramme } from "../opportunities/types.js";
import { parseNoteAsk, parsePeopleAsk } from "../people/intent.js";
import type { ProfileDraft } from "../types.js";

export interface JobsCommand {
  type: "jobs";
  role: string;
  location: string;
  opportunityType: OpportunityType | null;
  country: string | null;
  level: EducationLevel | null;
  remoteOnly: boolean;
  company: string;
  programme: TrainingProgramme | null;
  roleWaived: boolean;
  locationWaived: boolean;
}

export type Command =
  | { type: "help" }
  | { type: "login" }
  | JobsCommand
  | { type: "results" }
  | { type: "profile_show" }
  | { type: "profile_set"; fields: ProfileDraft }
  | { type: "apply"; rank: number; searchId?: string }
  | { type: "details"; rank: number; searchId: string }
  | { type: "confirm"; applicationId?: string }
  | { type: "done" }
  | { type: "cancel" }
  | { type: "status"; applicationId?: string }
  | { type: "join"; invite: string }
  | { type: "cv" }
  | { type: "delete"; confirm: boolean }
  | { type: "check"; text: string }
  | { type: "announce"; send: boolean }
  | { type: "updates"; enabled: boolean }
  | { type: "morning_picks"; enabled: boolean }
  | { type: "polls"; enabled: boolean }
  | { type: "reminders"; action: "list" | "off" | "done" | "later" }
  | { type: "founder"; rank: number; company?: string }
  | { type: "people"; rank: number | null; company: string; place: string }
  | { type: "people_note"; index: number }
  | { type: "profile_update"; text: string }
  | { type: "profile_forget"; field: string }
  | { type: "outreach"; action: OutreachAction }
  | {
      type: "filters";
      show: boolean;
      opportunityType: OpportunityType | null;
      country: string | null;
      level: EducationLevel | null;
      location: string | null;
      remote: boolean | null;
    }
  | { type: "unknown"; raw: string };

export type InboundDecision = { action: "ignore" } | { action: "run"; command: Command };

export function decideInbound(input: {
  text: string;
  isGroup: boolean;
  mentioned: boolean;
  replyToBot?: boolean;
  /** A numbered or keyword reply to a menu this person was just shown. */
  choiceHit?: boolean;
  prefix: string;
  botDigits: readonly string[];
}): InboundDecision {
  const collapsed = input.text.replace(/\s+/g, " ").trim();
  let withoutMention = collapsed;
  for (const digits of input.botDigits) {
    if (digits) withoutMention = withoutMention.replaceAll(`@${digits}`, " ");
  }
  withoutMention = withoutMention.replace(/\s+/g, " ").trim();
  const prefixed =
    collapsed.toLowerCase().startsWith(input.prefix.toLowerCase()) ||
    withoutMention.toLowerCase().startsWith(input.prefix.toLowerCase());
  if (input.isGroup && !prefixed && !input.mentioned && !input.replyToBot && !input.choiceHit) return { action: "ignore" };
  const rest = activatedText(input.text, input.prefix, input.botDigits);
  if (!rest) {
    if (input.isGroup) return { action: "run", command: { type: "help" } };
    return { action: "ignore" };
  }
  return { action: "run", command: parseCommand(rest) };
}

export function parseCommand(text: string): Command {
  const trimmed = text.replace(/\s+/g, " ").trim();
  const outreach = parseOutreachAsk(trimmed);
  if (outreach) return outreach;
  const people = parsePeopleAsk(trimmed);
  if (people) return { type: "people", rank: people.rank, company: people.company, place: people.place };
  const note = parseNoteAsk(trimmed);
  if (note !== null) return { type: "people_note", index: note };
  if (/^(?:show\s+|view\s+|see\s+)?my\s+profile[.!?]*$/i.test(trimmed)) return { type: "profile_show" };
  const change = trimmed.match(/^(?:change|set)\s+my\s+(.+?)\s+to\s+(.+)$/i);
  if (change) return { type: "profile_update", text: `${change[1]} ${change[2]}` };
  const match = trimmed.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const head = (match?.[1] ?? "").toLowerCase().replace(/^!+/, "").replace(/[.,:;!?]+$/g, "");
  const body = match?.[2]?.trim() ?? "";
  switch (head) {
    case "help":
    case "login":
    case "commands":
      return head === "login" ? { type: "login" } : { type: "help" };
    case "jobs":
    case "search":
      return parseJobs(body);
    case "filters":
    case "filter":
      return parseFilters(body);
    case "results":
    case "list":
      return { type: "results" };
    case "profile":
      return parseProfile(body);
    case "apply":
      return parseApply(body);
    case "confirm":
    case "yes":
    case "submit":
      return body ? { type: "unknown", raw: trimmed } : { type: "confirm" };
    case "done":
      return body ? { type: "unknown", raw: trimmed } : { type: "done" };
    case "cancel":
      return body ? { type: "unknown", raw: trimmed } : { type: "cancel" };
    case "stop":
      // "stop" alone is not a cancel: only "cancel" or "2" cancels an application.
      if (body.toLowerCase() === "updates") return { type: "updates", enabled: false };
      return { type: "unknown", raw: trimmed };
    case "updates":
      if (body.toLowerCase() === "off") return { type: "updates", enabled: false };
      if (body.toLowerCase() === "on") return { type: "updates", enabled: true };
      return { type: "unknown", raw: trimmed };
    case "morning":
    case "picks": {
      const words = body.toLowerCase().replace(/[.!?]+$/g, "").trim();
      const rest = head === "morning" ? words.replace(/^picks?\s*/, "") : words;
      if (head === "morning" && !/^picks?\b/.test(words)) return { type: "unknown", raw: trimmed };
      if (rest === "off" || rest === "stop") return { type: "morning_picks", enabled: false };
      if (rest === "on" || rest === "start") return { type: "morning_picks", enabled: true };
      return { type: "unknown", raw: trimmed };
    }
    case "polls":
      if (body.toLowerCase() === "off") return { type: "polls", enabled: false };
      if (body.toLowerCase() === "on") return { type: "polls", enabled: true };
      return { type: "unknown", raw: trimmed };
    case "founder": {
      const rank = Number(body);
      return Number.isInteger(rank) && rank > 0 ? { type: "founder", rank } : { type: "unknown", raw: trimmed };
    }
    case "outreach": {
      const action = body.toLowerCase();
      if (!action || action === "summary") return { type: "outreach", action: "summary" };
      if (action === "send" || action === "edit" || action === "shorter" || action === "cancel" || action === "disconnect") {
        return { type: "outreach", action };
      }
      if (/^follow[- ]?up (?:yes|no)$/.test(action)) return { type: "outreach", action: action.endsWith("yes") ? "followup_yes" : "followup_no" };
      return { type: "unknown", raw: trimmed };
    }
    case "update":
    case "edit":
      return { type: "profile_update", text: body.replace(/^(?:my\s+)?profile\s*/i, "") };
    case "reminders":
      if (!body || body.toLowerCase() === "list") return { type: "reminders", action: "list" };
      if (body.toLowerCase() === "off") return { type: "reminders", action: "off" };
      return { type: "unknown", raw: trimmed };
    case "reminder":
      if (body.toLowerCase() === "done") return { type: "reminders", action: "done" };
      return { type: "unknown", raw: trimmed };
    case "remind":
      if (body.toLowerCase() === "me later") return { type: "reminders", action: "later" };
      return { type: "unknown", raw: trimmed };
    case "announce":
      if (!body) return { type: "announce", send: false };
      if (body.toLowerCase() === "send") return { type: "announce", send: true };
      return { type: "unknown", raw: trimmed };
    case "status":
    case "applications": {
      const applicationId = body.split(/\s+/)[0];
      return applicationId ? { type: "status", applicationId } : { type: "status" };
    }
    case "join":
      return body ? { type: "join", invite: body } : { type: "unknown", raw: trimmed };
    case "cv":
    case "resume":
      return body ? { type: "unknown", raw: trimmed } : { type: "cv" };
    case "forget":
      // "forget pay" drops one field; bare "forget" / "forget me" still means delete everything.
      if (body && !/^(?:confirm|me|everything|all|my\s+data|my\s+profile)$/i.test(body)) return { type: "profile_forget", field: body };
      if (/^(?:me|everything|all|my\s+data|my\s+profile)$/i.test(body)) return { type: "delete", confirm: false };
      return body.toLowerCase() === "confirm"
        ? { type: "delete", confirm: true }
        : { type: "delete", confirm: false };
    case "delete":
      return body.toLowerCase() === "confirm"
        ? { type: "delete", confirm: true }
        : body
          ? { type: "unknown", raw: trimmed }
          : { type: "delete", confirm: false };
    case "check":
      return { type: "check", text: body };
    default:
      return { type: "unknown", raw: trimmed };
  }
}

export function commandFingerprint(command: Command): string {
  switch (command.type) {
    case "help":
    case "login":
      return command.type;
    case "jobs":
      return `jobs:${command.role}:${command.location}:${command.opportunityType ?? ""}:${command.country ?? ""}:${command.level ?? ""}:${command.remoteOnly ? "remote" : ""}:${command.company}:${command.programme ?? ""}:${command.roleWaived ? "any-role" : ""}:${command.locationWaived ? "any-place" : ""}`;
    case "results":
      return "results";
    case "filters":
      return `filters:${command.show ? "show" : "set"}:${command.opportunityType ?? ""}:${command.country ?? ""}:${command.level ?? ""}:${command.location ?? ""}:${command.remote === null ? "" : command.remote ? "1" : "0"}`;
    case "profile_show":
      return "profile_show";
    case "profile_set":
      return `profile_set:${command.fields.email ?? ""}:${command.fields.name ?? ""}`;
    case "apply":
      return `apply:${command.rank}:${command.searchId ?? ""}`;
    case "details":
      return `details:${command.searchId}:${command.rank}`;
    case "confirm":
      return `confirm:${command.applicationId ?? ""}`;
    case "done":
      return "done";
    case "cancel":
      return "cancel";
    case "status":
      return `status:${command.applicationId ?? ""}`;
    case "join":
      return `join:${command.invite}`;
    case "cv":
      return "cv";
    case "delete":
      return `delete:${command.confirm ? "confirm" : ""}`;
    case "check":
      return `check:${command.text.slice(0, 60)}`;
    case "announce":
      return command.send ? "announce:send" : "announce";
    case "updates":
      return command.enabled ? "updates:on" : "updates:off";
    case "morning_picks":
      return command.enabled ? "morning_picks:on" : "morning_picks:off";
    case "polls":
      return command.enabled ? "polls:on" : "polls:off";
    case "reminders":
      return `reminders:${command.action}`;
    case "founder":
      return `founder:${command.rank || (command.company ?? "").toLowerCase()}`;
    case "people":
      return `people:${command.rank ?? command.company.toLowerCase()}`;
    case "people_note":
      return `people_note:${command.index}`;
    case "profile_update":
      return `profile_update:${command.text.slice(0, 60)}`;
    case "profile_forget":
      return `profile_forget:${command.field.slice(0, 60)}`;
    case "outreach":
      return `outreach:${command.action}`;
    case "unknown":
      return `unknown:${command.raw}`;
    default:
      return assertNever(command);
  }
}

function parseJobs(body: string): Command {
  let opportunityType: OpportunityType | null = null;
  let country: string | null = null;
  let level: EducationLevel | null = null;
  const stripped = body.replace(/\b(type|country|level)\s*:\s*(\S+)/gi, (_full, key: string, raw: string) => {
    const name = key.toLowerCase();
    const value = raw.replace(/[.,]$/, "");
    if (name === "type") {
      const parsed = parseOpportunityWord(value);
      if (parsed) opportunityType = parsed;
    } else if (name === "country") {
      const code = countryCodeFor(value);
      if (code) country = code;
    } else if (name === "level") {
      const parsed = parseEducation(value);
      if (parsed) level = parsed;
    }
    return " ";
  });
  const parsed = parseSearchText(stripped);
  return {
    type: "jobs",
    role: parsed.role,
    location: parsed.location,
    opportunityType: opportunityType ?? parsed.type,
    country: country ?? parsed.country,
    level: level ?? parsed.level,
    remoteOnly: parsed.remoteOnly,
    company: parsed.company,
    programme: parsed.programme,
    roleWaived: parsed.roleWaived,
    locationWaived: parsed.locationWaived,
  };
}

function parseOpportunityWord(value: string): OpportunityType | null {
  const key = value.trim().toLowerCase();
  switch (key) {
    case "job":
    case "jobs":
      return "job";
    case "intern":
    case "internship":
    case "internships":
      return "internship";
    case "opportunity":
    case "opportunities":
    case "fellowship":
    case "fellowships":
    case "scholarship":
    case "scholarships":
      return "opportunity";
    case "graduate":
      return "opportunity";
    default:
      if (/^graduate[-\s]program(?:me|mes)?$/.test(key) || /^graduate[-\s]programs$/.test(key)) return "opportunity";
      return null;
  }
}

function parseProfile(body: string): Command {
  const trimmed = body.trim();
  if (!trimmed || trimmed.toLowerCase() === "show") return { type: "profile_show" };
  return { type: "profile_set", fields: parseProfileFields(trimmed) };
}

/** Labels a profile answer may start with. Longer labels come first so "full name" is not split at "name". */
const PROFILE_LABEL =
  "full\\s*name|e-?mail|graduation(?:\\s*year)?|grad(?:\\s*year)?|based(?:\\s*country)?|work\\s*auth|whatsapp|university|qualification|education|nationality|location|college|school|course|skills?|resume|mobile|email|phone|field|major|where|level|name|mail|city|year|yr|visa|auth|remote|cv|uni";

const PROFILE_LABEL_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${PROFILE_LABEL})\\s*[:：]`, "giu");

export function parseProfileFields(body: string): ProfileDraft {
  const text = body.replace(/\\n/g, "\n").replace(/\r\n?/g, "\n").replace(/[\u2028\u2029]/g, "\n");
  const found = [...text.matchAll(PROFILE_LABEL_RE)];
  const fields: ProfileDraft = {};
  for (let index = 0; index < found.length; index += 1) {
    const match = found[index];
    if (!match || match.index === undefined) continue;
    const key = match[0].replace(/[:：]\s*$/, "").trim().toLowerCase().replace(/\s+/g, "");
    const start = match.index + match[0].length;
    const end = found[index + 1]?.index ?? text.length;
    const value = text
      .slice(start, end)
      .replace(/[\n|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!value) continue;
    if (key === "year" || key === "yr") {
      fields[/^\d{4}$/.test(value) ? "graduationYear" : "studyYear"] = value;
      continue;
    }
    const mapped = mapProfileKey(key);
    if (!mapped) continue;
    fields[mapped] = value;
  }
  const first = found[0];
  if (first && first.index !== undefined && first.index > 0 && !fields.name) {
    const lead = text.slice(0, first.index).replace(/[\n|]+/g, " ").replace(/\s+/g, " ").trim();
    if (lead.length >= 2 && lead.length <= 80 && !lead.includes("@") && !/[:：]/.test(lead)) fields.name = lead;
  }
  return fields;
}

function parseApply(body: string): Command {
  const rankText = body
    .trim()
    .replace(/^#/, "")
    .replace(/^(?:to|for|number)\s+/i, "");
  if (!/^[1-9]\d*$/.test(rankText)) return { type: "unknown", raw: `apply ${body}`.trim() };
  return { type: "apply", rank: Number(rankText) };
}

function mapProfileKey(key: string): keyof ProfileDraft | null {
  switch (key) {
    case "name":
    case "fullname":
      return "name";
    case "email":
    case "mail":
      return "email";
    case "phone":
    case "mobile":
    case "whatsapp":
      return "phone";
    case "cv":
    case "cvlink":
    case "cvurl":
    case "resume":
      return "cvUrl";
    case "skill":
    case "skills":
      return "skills";
    case "level":
    case "education":
    case "qualification":
      return "education";
    case "year":
    case "studyyear":
      return "studyYear";
    case "field":
    case "course":
    case "major":
      return "field";
    case "country":
    case "based":
    case "basedcountry":
      return "basedCountry";
    case "nationality":
      return "nationality";
    case "auth":
    case "workauth":
    case "visa":
      return "workAuth";
    case "remote":
      return "wantsRemote";
    case "school":
    case "university":
    case "uni":
    case "college":
      return "school";
    case "graduation":
    case "graduationyear":
    case "gradyear":
    case "grad":
      return "graduationYear";
    case "city":
    case "location":
    case "where":
      return "city";
    default:
      return null;
  }
}

export function activatedText(text: string, prefix: string, botDigits: readonly string[]): string {
  let rest = text.replace(/\s+/g, " ").trim();
  for (const digits of botDigits) {
    if (!digits) continue;
    rest = rest.replaceAll(`@${digits}`, " ");
  }
  rest = rest.replace(/\s+/g, " ").trim();
  if (prefix && rest.toLowerCase().startsWith(prefix.toLowerCase())) rest = rest.slice(prefix.length).trim();
  return rest;
}

function parseFilters(body: string): Command {
  const empty = {
    type: "filters" as const,
    show: true,
    opportunityType: null,
    country: null,
    level: null,
    location: null,
    remote: null,
  };
  if (!body || /^(show|list)$/i.test(body)) return empty;
  let opportunityType: OpportunityType | null = null;
  let country: string | null = null;
  let level: EducationLevel | null = null;
  let location: string | null = null;
  let remote: boolean | null = null;
  const stripped = body.replace(/\b(type|country|level|location|remote)\s*:\s*([^\s|]+)/gi, (_full, key: string, raw: string) => {
    const name = key.toLowerCase();
    const value = raw.replace(/[.,]$/, "");
    if (name === "type") opportunityType = parseOpportunityWord(value);
    else if (name === "country") country = countryCodeFor(value) ?? null;
    else if (name === "level") level = parseEducation(value);
    else if (name === "location") location = value.slice(0, 80);
    else if (name === "remote") remote = !/^(0|no|false|off)$/i.test(value);
    return " ";
  });
  if (remote === null && /\bremote\b/i.test(stripped)) remote = true;
  if (!opportunityType && !country && !level && !location && remote === null) {
    return { type: "unknown", raw: `filters ${body}`.trim() };
  }
  return { type: "filters", show: false, opportunityType, country, level, location, remote };
}


/** The word cancel, with or without "it" / "the application". French "annuler" is the same word. */
const CANCEL_WORD = /^(?:[!/.]?\s*)?(?:no,?\s+)?(?:cancel|annuler)(?: (?:it|that|this|the application|application))?[.!\s]*$/i;
/** At a confirm or approval step "2" (the Cancel choice) also cancels. "no" and "stop" never do. */
const CANCEL_TEXT = /^(?:[!/.]?\s*)?2\.?[.!\s]*$/;
const CONFIRM_TEXT =
  /^(?:[!/.]?\s*)?(?:1|1\.|yes|yeah|yep|yup|ok|okay|confirm|submit|send it|go ahead|apply|oui|sure|yes,? (?:submit|send|confirm|go ahead|apply)(?: it)?)[.!\s]*$/i;

/** Only "cancel" or "2" may cancel a waiting application. "no", "stop", and "Good morning" never do. */
export function isExplicitCancel(text: string): boolean {
  const trimmed = text.trim();
  return CANCEL_WORD.test(trimmed) || CANCEL_TEXT.test(trimmed);
}

/** While a form question is open only the word cancel cancels; "2" and "no" are answers. */
export function isCancelWord(text: string): boolean {
  return CANCEL_WORD.test(text.trim());
}

/** Only a clear yes ("confirm", "yes", "1") may submit a waiting application. */
export function isExplicitConfirm(text: string): boolean {
  return CONFIRM_TEXT.test(text.trim());
}

const APPROVAL_TEXT =
  /^(?:[!/.]?\s*)?(?:good|looks good|looks fine|looks right|looks great|all good|perfect|correct|that'?s (?:right|fine|good)|fine|go|go on|lgtm|approved?|accept(?:ed)?|i accept|agree|i agree|ok,? submit|okay,? submit|✅|☑️?|👍)[.!\s]*$/i;

/** The student's ok on a filled form: yes/confirm/1 plus "good", "looks good", "ok". Never a greeting. */
export function isApproval(text: string): boolean {
  return isExplicitConfirm(text) || APPROVAL_TEXT.test(text.trim());
}

/** "change Phone to +234 801 234 5678" / "set city to Lagos" / "Phone should be X". */
export function parseFieldEdit(text: string): { label: string; value: string } | null {
  const trimmed = text.trim();
  const direct = trimmed.match(/^(?:please\s+)?(?:change|set|update|make|edit)\s+(?:the\s+|my\s+)?(.+?)\s+(?:to|=|as)\s+(.+)$/i);
  const should = trimmed.match(/^(?:the\s+|my\s+)?(.+?)\s+should be\s+(.+)$/i);
  const match = direct ?? should;
  if (!match) return null;
  const label = (match[1] ?? "").trim().replace(/^["']|["']$/g, "");
  const value = (match[2] ?? "").trim().replace(/^["']|["']$/g, "");
  if (!label || !value || label.length > 120) return null;
  return { label, value: value.slice(0, 500) };
}

/**
 * Plain-language outreach asks: "reach out to 2", "email the founder of Paystack",
 * "how's it going", "disconnect gmail", "follow up yes/no".
 */
export function parseOutreachAsk(text: string): Command | null {
  const t = text.trim().replace(/[.!?]+$/, "");
  if (/^(?:how'?s it going|how is it going|how far with (?:my )?(?:emails|outreach))$/i.test(t)) return { type: "outreach", action: "summary" };
  if (/^disconnect (?:my )?gmail$/i.test(t)) return { type: "outreach", action: "disconnect" };
  const follow = t.match(/^follow[- ]?up\??\s+(yes|no)$/i);
  if (follow) return { type: "outreach", action: follow[1]!.toLowerCase() === "yes" ? "followup_yes" : "followup_no" };
  const numbered = t.match(/^(?:reach out (?:to )?|email (?:the )?(?:founder|recruiter|hiring manager) (?:of |for |at )?(?:#|number |no\.? ?)?)(\d{1,2})$/i);
  if (numbered) return { type: "founder", rank: Number(numbered[1]) };
  const named = t.match(/^(?:email|reach out to|contact) (?:the )?(?:founder|recruiter|hiring manager|ceo) (?:of|at|for) (.{2,60})$/i);
  if (named) return { type: "founder", rank: 0, company: named[1]!.trim() };
  return null;
}
