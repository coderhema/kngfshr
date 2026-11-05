import { assertNever } from "../assert-never.js";
import type { Profile } from "../types.js";
import type { ReplyPrompt } from "../types.js";
import { confidenceLine, contactForCompany, loadPrivateContacts, type FounderContact } from "./contacts.js";
import { draftFounderEmail, shortenEmail } from "./draft.js";
import { canSendNew, lagosDayStart, NEW_EMAILS_PER_DAY, NEW_EMAILS_PER_WEEK } from "./policy.js";
import type { OutreachDraft, OutreachRepo } from "./repo.js";

export interface OutreachListing {
  title: string;
  siteName: string;
  url: string;
  snippet: string;
}

export interface OutreachMailer {
  connected(userJid: string): boolean;
  connectUrl(userJid: string): string;
  send(input: {
    userJid: string;
    to: string;
    subject: string;
    body: string;
    threadId?: string;
    inReplyTo?: string;
  }): Promise<{ threadId: string; messageId: string } | null>;
  threadMessages(userJid: string, threadId: string): Promise<{ from: string; snippet: string }[]>;
  ownEmail(userJid: string): string;
  /** Revoke at Google and delete the stored tokens. True when an account was there. */
  disconnect?(userJid: string): Promise<boolean>;
}

/** Who to write to and what's new at the company. Both optional; neither ever invents an email. */
export interface OutreachLookups {
  /** Context.dev people search (Exa as fallback): founder, recruiter or hiring manager. */
  person?(company: string, role: string): Promise<{ name: string; title: string } | null>;
  /** A real recent headline about the company (Exa), or "". */
  news?(company: string): Promise<string>;
}

export type OutreachAction = "summary" | "send" | "edit" | "shorter" | "cancel" | "followup_yes" | "followup_no" | "disconnect";

export async function prepareFounderDraft(input: {
  repo: OutreachRepo;
  contactsPath: string;
  userJid: string;
  now: number;
  profile: Profile | null;
  listing: OutreachListing;
  lookups?: OutreachLookups;
}): Promise<{ text: string; prompt: ReplyPrompt }> {
  const company = input.listing.siteName;
  const [person, companyNews] = await Promise.all([
    input.lookups?.person?.(company, input.listing.title).catch(() => null) ?? Promise.resolve(null),
    input.lookups?.news?.(company).catch(() => "") ?? Promise.resolve(""),
  ]);
  const sourced = contactForCompany(company, loadPrivateContacts(input.contactsPath));
  const contact: FounderContact | null = sourced ? { ...sourced, founder: sourced.founder || person?.name || "" } : null;
  const drafted = draftFounderEmail({
    studentName: input.profile?.name ?? "",
    school: input.profile?.school ?? "",
    field: input.profile?.field ?? "",
    skills: input.profile?.skills ?? "",
    graduationYear: input.profile?.graduationYear ?? null,
    company: input.listing.siteName,
    role: input.listing.title,
    founder: contact?.founder || person?.name || "",
    news: input.listing.snippet,
    companyNews,
  });
  const draft: OutreachDraft = {
    userJid: input.userJid,
    company: input.listing.siteName,
    role: input.listing.title,
    url: input.listing.url,
    email: contact?.email ?? "",
    confidence: contact?.confidence ?? "none",
    provenance: contact?.provenance ?? "",
    subject: drafted.subject,
    body: drafted.body,
    stage: "draft",
    updatedAt: input.now,
  };
  input.repo.saveDraft(draft);
  input.repo.logEvent("drafted", input.userJid, input.now);
  const who = person ? `Found: ${person.name}${person.title ? `, ${person.title}` : ""} at ${company}.\n` : "";
  const shown = showDraft(draft, contact);
  return { ...shown, text: `${who}${shown.text}` };
}

export async function actOnOutreach(input: {
  repo: OutreachRepo;
  mailer: OutreachMailer;
  userJid: string;
  now: number;
  action: OutreachAction;
}): Promise<{ text: string; prompt?: ReplyPrompt; sent: boolean }> {
  switch (input.action) {
    case "followup_yes":
    case "followup_no":
      return followupChoice(input, input.action === "followup_yes");
    case "disconnect": {
      const had = (await input.mailer.disconnect?.(input.userJid)) ?? false;
      return { text: had ? "Gmail disconnected. I revoked access and deleted the saved login." : "Gmail isn't connected.", sent: false };
    }
    case "summary":
      return { text: summaryText(input.repo, input.userJid, input.now), sent: false };
    case "edit":
      return editDraft(input);
    case "shorter":
      return shorterDraft(input);
    case "cancel":
      return cancelDraft(input);
    case "send":
      return sendDraft(input);
    default:
      return assertNever(input.action);
  }
}

export function replaceDraftBody(input: {
  repo: OutreachRepo;
  userJid: string;
  now: number;
  body: string;
}): { text: string; prompt: ReplyPrompt } | null {
  const draft = input.repo.getDraft(input.userJid);
  if (!draft || draft.stage !== "edit") return null;
  const body = input.body.trim().slice(0, 2000);
  if (!body) return { text: "Send the new email text. I won't send it until you tap Send.", prompt: outreachPrompt(Boolean(draft.email)) };
  const next = { ...draft, body, stage: "draft" as const, updatedAt: input.now };
  input.repo.saveDraft(next);
  return showDraft(next, contactFromDraft(next));
}

export function summaryText(repo: OutreachRepo, userJid: string, now: number): string {
  const counts = repo.summary(userJid, now);
  const draft = repo.getDraft(userJid);
  const leads = repo.threadsFor(userJid).slice(0, 8).map((thread) => {
    const state = thread.status === "interview" ? "replied (interview)" : thread.status === "replied" ? "replied" : thread.status === "cancelled" ? "stopped" : thread.followupsSent > 0 ? "followed up" : "sent";
    return `- ${thread.company}${thread.role ? ` (${thread.role})` : ""}: ${state}`;
  });
  return [
    "*How it's going*",
    `- emails out: ${counts.sent}`,
    `- replies: ${counts.replies}`,
    `- interviews: ${counts.interviews}`,
    `- new emails today: ${counts.today} of ${NEW_EMAILS_PER_DAY}`,
    ...(draft ? [`- draft waiting: ${draft.company}`] : []),
    ...(leads.length > 0 ? ["", "*Leads*", ...leads] : []),
  ].join("\n");
}

function followupChoice(input: { repo: OutreachRepo; userJid: string; now: number }, yes: boolean): { text: string; sent: boolean } {
  const thread = input.repo.awaitingFollowupChoice(input.userJid);
  if (!thread) return { text: "There's no email waiting on a follow-up choice.", sent: false };
  input.repo.setFollowup(thread.id, yes, input.now);
  return {
    text: yes
      ? `Okay. If ${thread.company} hasn't replied in 4 days, I'll send one short follow-up in the same thread. I'll stop if they reply.`
      : `Okay, no follow-up for ${thread.company}. I'll still tell you if they reply.`,
    sent: false,
  };
}

function editDraft(input: { repo: OutreachRepo; userJid: string; now: number }): { text: string; prompt?: ReplyPrompt; sent: boolean } {
  const draft = input.repo.getDraft(input.userJid);
  if (!draft) return { text: "There's no founder email waiting. Open a startup result and choose Email the founder.", sent: false };
  input.repo.saveDraft({ ...draft, stage: "edit", updatedAt: input.now });
  return { text: "Send the new email text. I won't send it until you tap Send.", sent: false };
}

function shorterDraft(input: { repo: OutreachRepo; userJid: string; now: number }): { text: string; prompt?: ReplyPrompt; sent: boolean } {
  const draft = input.repo.getDraft(input.userJid);
  if (!draft) return { text: "There's no founder email waiting.", sent: false };
  const next = { ...draft, body: shortenEmail(draft.body), stage: "draft" as const, updatedAt: input.now };
  input.repo.saveDraft(next);
  const shown = showDraft(next, contactFromDraft(next));
  return { ...shown, sent: false };
}

function cancelDraft(input: { repo: OutreachRepo; userJid: string; now: number }): { text: string; sent: boolean } {
  const draft = input.repo.getDraft(input.userJid);
  input.repo.clearDraft(input.userJid);
  const stopped = input.repo.cancelOpen(input.userJid, input.now);
  if (!draft && stopped === 0) return { text: "There's no founder email to cancel.", sent: false };
  return { text: "Cancelled. Nothing was sent, and I won't follow up.", sent: false };
}

async function sendDraft(input: {
  repo: OutreachRepo;
  mailer: OutreachMailer;
  userJid: string;
  now: number;
}): Promise<{ text: string; prompt?: ReplyPrompt; sent: boolean }> {
  const draft = input.repo.getDraft(input.userJid);
  if (!draft) return { text: "There's no founder email waiting.", sent: false };
  if (input.now - draft.updatedAt > 24 * 3_600_000) {
    const shown = showDraft(draft, contactFromDraft(draft));
    input.repo.saveDraft({ ...draft, updatedAt: input.now });
    return { text: `This draft is over a day old. Check it again before it goes:\n\n${shown.text}`, prompt: shown.prompt, sent: false };
  }
  if (!draft.email) {
    return {
      text: `${confidenceLine(draft.company, null)}\n\n${draftText(draft)}\n\nNothing was sent.`,
      prompt: outreachPrompt(false),
      sent: false,
    };
  }
  if (!input.mailer.connected(input.userJid)) {
    const link = input.mailer.connectUrl(input.userJid);
    const connect = link
      ? `Connect Gmail, then tap Send again:\n${link}`
      : "Gmail isn't connected on this server. Copy the draft or use the mailto link.";
    return {
      text: `${showDraft(draft, contactFromDraft(draft)).text}\n\n${connect}\n${mailto(draft)}\n\nNothing was sent.`,
      prompt: outreachPrompt(true),
      sent: false,
    };
  }
  const sentToday = input.repo.countSentSince(input.userJid, lagosDayStart(input.now));
  const sentWeek = input.repo.countSentSince(input.userJid, input.now - 7 * 86_400_000);
  if (!canSendNew(sentToday, sentWeek)) {
    const text =
      sentToday >= NEW_EMAILS_PER_DAY
        ? `You've sent ${NEW_EMAILS_PER_DAY} new emails today. Try again tomorrow. Nothing was sent.`
        : `You've sent ${NEW_EMAILS_PER_WEEK} new emails this week. Try again in a few days. Nothing was sent.`;
    return { text, sent: false };
  }
  const result = await input.mailer.send({
    userJid: input.userJid,
    to: draft.email,
    subject: draft.subject,
    body: draft.body,
  });
  if (!result) return { text: "Gmail didn't accept that message. Nothing was sent.", prompt: outreachPrompt(true), sent: false };
  input.repo.insertThread({
    userJid: input.userJid,
    company: draft.company,
    role: draft.role,
    email: draft.email,
    subject: draft.subject,
    body: draft.body,
    gmailThreadId: result.threadId,
    gmailMessageId: result.messageId,
    sentAt: input.now,
    followupsSent: 0,
    status: "open",
    updatedAt: input.now,
  });
  input.repo.clearDraft(input.userJid);
  input.repo.logEvent("sent", input.userJid, input.now);
  return {
    text: `Sent from your Gmail to ${draft.company}. I'll tell you when they reply.\n\nFollow up once in 4 days if they don't reply? Reply *follow up yes* or *follow up no*.`,
    prompt: followupPrompt(),
    sent: true,
  };
}

function showDraft(draft: OutreachDraft, contact: FounderContact | null): { text: string; prompt: ReplyPrompt } {
  return {
    text: `${confidenceLine(draft.company, contact)}\n\n*${draft.subject}*\n${draft.body}\n\nNothing is sent until you tap Send.`,
    prompt: outreachPrompt(Boolean(draft.email)),
  };
}

function contactFromDraft(draft: OutreachDraft): FounderContact | null {
  if (!draft.email || draft.confidence === "none") return null;
  return { email: draft.email, provenance: draft.provenance, confidence: draft.confidence, founder: "" };
}

function draftText(draft: OutreachDraft): string {
  return `*${draft.subject}*\n${draft.body}`;
}

function mailto(draft: OutreachDraft): string {
  return `mailto:${draft.email}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`;
}

export function followupPrompt(): ReplyPrompt {
  return {
    kind: "buttons",
    allowPoll: true,
    title: "Follow up?",
    buttonText: "Follow up",
    footer: "One follow-up at most. It stops if they reply.",
    sections: [
      {
        title: "Follow up",
        choices: [
          { id: "outreach followup yes", label: "Yes, follow up" },
          { id: "outreach followup no", label: "No follow-up" },
        ],
      },
    ],
  };
}

export function outreachPrompt(canSend: boolean): ReplyPrompt {
  const choices = [
    ...(canSend ? [{ id: "outreach send", label: "Send" }] : []),
    { id: "outreach edit", label: "Edit" },
    { id: "outreach shorter", label: "Shorter" },
    { id: "outreach cancel", label: "Cancel" },
  ];
  return {
    kind: choices.length <= 3 ? "buttons" : "list",
    allowPoll: true,
    title: "Email the founder",
    buttonText: "Email",
    footer: "Nothing is sent until you tap Send.",
    sections: [{ title: "Email", choices }],
  };
}
