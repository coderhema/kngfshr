import type { EducationLevel, WorkAuth } from "./opportunities/types.js";

export interface Profile {
  userJid: string;
  name: string;
  email: string;
  phone: string;
  cvUrl: string;
  skills: string;
  education: EducationLevel;
  studyYear: number | null;
  field: string;
  basedCountry: string;
  nationality: string;
  workAuth: WorkAuth;
  wantsRemote: boolean | null;
  experience: string;
  cvToken: string;
  cvFileName: string;
  cvMime: string;
  /** University or school. Empty until the student gives it. */
  school?: string;
  /** Calendar year they expect to graduate, such as 2026. */
  graduationYear?: number | null;
  /** City or area they are based in. */
  city?: string;
  /** LinkedIn, GitHub, and portfolio URLs read from the CV. */
  links?: string;
  /** Roles the student is aiming for, comma separated. */
  targetRoles?: string;
  /** "intern", "entry", or "graduate". Empty until they say. */
  careerLevel?: string;
  linkedin?: string;
  github?: string;
  portfolio?: string;
  payExpectation?: string;
  /** Start date or notice period, as the student said it. */
  availability?: string;
  languages?: string;
  updatedAt: number;
}

export interface ProfileDraft {
  name?: string;
  email?: string;
  phone?: string;
  cvUrl?: string;
  skills?: string;
  education?: string;
  studyYear?: string;
  field?: string;
  basedCountry?: string;
  nationality?: string;
  workAuth?: string;
  wantsRemote?: string;
  school?: string;
  graduationYear?: string;
  city?: string;
}

export interface SearchHit {
  title: string;
  siteName: string;
  url: string;
  snippet: string;
  /** Posted date text from the search hit, when the API sent one. */
  posted?: string;
  /** True when an ATS board API listed this role as open. */
  atsOpen?: boolean;
  /** ISO date the ATS last updated the role. */
  atsUpdated?: string;
  /** Pay the source listed, such as "$25/hr". */
  pay?: string;
}

export interface ListingDraft {
  title: string;
  siteName: string;
  url: string;
  snippet: string;
  /** City and country, or Remote. Empty when the posting does not say. */
  place?: string;
  /** Deadline text. Empty when the posting does not say. */
  deadline?: string;
  /** Epoch ms when the company posted it. Null when the source did not say. */
  postedAt?: number | null;
  /** internship, full-time, job, or empty. */
  commitment?: string;
  /** remote, hybrid, on-site, or empty when the posting does not say. */
  workplace?: string;
  /** One line from the description. Empty when there isn't one. */
  summary?: string;
  /** Listed pay, such as "$25/hr". Empty when the posting lists none. */
  pay?: string;
  /** Raw posted-date text from a search hit, before it is parsed. */
  posted?: string;
  /** True when an ATS board API listed this role as open. */
  atsOpen?: boolean;
  /** ISO date the ATS last updated the role. */
  atsUpdated?: string;
}

export interface Listing {
  id: string;
  searchId: string;
  rank: number;
  title: string;
  siteName: string;
  url: string;
  snippet: string;
  place: string;
  deadline: string;
  postedAt: number | null;
  commitment: string;
  workplace: string;
  summary: string;
  /** Listed pay. Empty when the posting lists none; older saved rows have none. */
  pay?: string;
}

export interface SavedSearch {
  id: string;
  userJid: string;
  role: string;
  location: string;
  query: string;
  createdAt: number;
  listings: Listing[];
}

export type ApplicationStatus =
  | "awaiting_confirm"
  | "running"
  | "submitted"
  | "failed"
  | "cancelled";

export interface ApplicationRecord {
  id: string;
  userJid: string;
  listingId: string;
  status: ApplicationStatus;
  runId: string | null;
  summary: string | null;
  createdAt: number;
  updatedAt: number;
  attempts: number;
  title: string;
  url: string;
  siteName: string;
  rank: number;
  sourceMessageId: string;
  sourceChatJid: string;
  /** Local path of the confirmation screenshot. Empty until one is saved. */
  proofPath: string;
}

export type RunStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";

export type RunErrorCategory = "SYSTEM_FAILURE" | "AGENT_FAILURE" | "BILLING_FAILURE" | "UNKNOWN";

export interface RunSnapshot {
  runId: string;
  status: RunStatus;
  result?: unknown;
  errorMessage?: string;
  /** Run-level code such as SITE_BLOCKED, TASK_FAILED, or TIMEOUT. */
  errorCode?: string;
  errorCategory?: RunErrorCategory;
  retryAfterSeconds?: number;
}

export interface InboundDocument {
  fileName: string;
  mimetype: string;
}

export interface InboundAudio {
  mimetype: string;
  seconds: number;
}

export interface InboundMessage {
  id: string;
  chatJid: string;
  senderJid: string;
  text: string;
  mentionedJids: string[];
  isGroup: boolean;
  fromMe: boolean;
  timestamp: number;
  document: InboundDocument | null;
  /** WhatsApp voice note or audio clip. Null for text and documents. */
  audio: InboundAudio | null;
  forwarded: boolean;
  /** The message this one quotes, when WhatsApp sent a reply context. */
  replyTo: QuotedMessage | null;
  /** The other phone or LID jid on this stanza, when WhatsApp sent both. */
  aliasJid?: string | null;
  /** Original message id when this stanza is an edit of a message already handled. */
  editedFromId?: string | null;
}

/** A WhatsApp quote. `text` is the quoted body, caption, or document name. */
export interface QuotedMessage {
  id: string;
  senderJid: string;
  text: string;
}

/** Ties a sent results list or confirmation to the search or application it came from. */
export interface ReplyBind {
  kind: "results" | "summary";
  searchId: string;
  applicationId: string;
}

export interface ReplyQuote {
  id: string;
  chatJid: string;
  senderJid: string;
  fromMe: boolean;
  preview: string;
}

export interface Choice {
  /** Command text the existing handlers already understand, such as `confirm` or `apply 1`. */
  id: string;
  label: string;
  description?: string;
}

export interface PromptSection {
  title: string;
  choices: Choice[];
}

/**
 * A choice menu drawn over a reply. `text` on the reply is always the bullet
 * fallback, with the index inside each item. The sender decides whether to try buttons, a list, or a poll.
 */
export interface ReplyPrompt {
  /** buttons: at most 3 quick-reply chips. list: a menu. allowPoll also sends a native poll beside the numbered text. */
  kind: "buttons" | "list";
  title: string;
  buttonText: string;
  footer?: string;
  /** Results, confirm, and short menus send a one-choice poll. The numbered text is still sent. */
  allowPoll: boolean;
  /** Multi-select poll (checkbox groups). A vote comes back as the chosen ids joined by ", ". */
  multi?: boolean;
  sections: PromptSection[];
}

export interface ReplyReaction {
  emoji: string;
  messageId: string;
  /** Chat the original message belongs to. Defaults to the reply jid. */
  chatJid?: string;
  participant?: string;
}

export interface Reply {
  jid: string;
  text: string;
  mentions?: string[];
  quote?: ReplyQuote;
  prompt?: ReplyPrompt;
  /** At most one emoji on the student's message. */
  reaction?: ReplyReaction;
  /** When set, this message should show a WhatsApp preview for that job URL. */
  previewUrl?: string;
  /** A webp sticker sent before the text. Absent on serious replies. */
  stickerPath?: string;
  /** Confirmation screenshot sent with imageCaption. */
  imagePath?: string;
  imageCaption?: string;
  /** CV file sent with a guided handoff. */
  documentPath?: string;
  documentName?: string;
  documentMime?: string;
  /** Stored when this send is a results list or a confirmation summary. */
  bind?: ReplyBind;
  /** WhatsApp calendar card. The text is still sent, so a missed card is not silent. */
  event?: {
    name: string;
    description: string;
    startMs: number;
    endMs: number;
  };
  /** Office pin for an on-site or hybrid job. Degrees, not a map link. */
  location?: {
    latitude: number;
    longitude: number;
    name: string;
    address: string;
  };
}

export interface Clock {
  now(): number;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export const silentLogger: Logger = {
  info() {},
  warn() {},
  error() {},
};
