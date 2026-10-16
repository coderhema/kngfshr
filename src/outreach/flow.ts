import { assertNever } from "../assert-never.js";
import type { Profile } from "../types.js";
import type { ReplyPrompt } from "../types.js";
import { confidenceLine, contactForCompany, loadPrivateContacts, type FounderContact } from "./contacts.js";
import { draftFounderEmail, shortenEmail } from "./draft.js";
import { canSendNew, lagosDayStart } from "./policy.js";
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
}

export function prepareFounderDraft(input: {
  repo: OutreachRepo;
  contactsPath: string;
  userJid: string;
  now: number;
  profile: Profile | null;
  listing: OutreachListing;
}): { text: string; prompt: ReplyPrompt } {
  const contact = contactForCompany(input.listing.siteName, loadPrivateContacts(input.contactsPath));
  const drafted = draftFounderEmail({
    studentName: input.profile?.name ?? "",
    school: input.profile?.school ?? "",
    field: input.profile?.field ?? "",
    skills: input.profile?.skills ?? "",
    graduationYear: input.profile?.graduationYear ?? null,
    company: input.listing.siteName,
    role: input.listing.title,
    founder: contact?.founder ?? "",
    news: input.listing.snippet,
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
  return showDraft(draft, contact);
}

export async function actOnOutreach(input: {
  repo: OutreachRepo;
  mailer: OutreachMailer;
  userJid: string;
  now: number;
  action: "summary" | "send" | "edit" | "shorter" | "cancel";
}): Promise<{ text: string; prompt?: ReplyPrompt; sent: boolean }> {
  switch (input.action) {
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
  return [
    "*Founder emails*",
    `- emails out: ${counts.sent}`,
    `- replies: ${counts.replies}`,
    `- interviews: ${counts.interviews}`,
    `- new emails today: ${counts.today} of 5`,
  ].join("\n");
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
  if (!canSendNew(sentToday)) {
    return { text: "You've sent 5 new founder emails today. I'll send more tomorrow. Nothing was sent.", sent: false };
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
  return {
    text: `Sent from your Gmail to ${draft.company}. I'll follow up in about 4 days unless they reply. Reply outreach cancel to stop.`,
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
