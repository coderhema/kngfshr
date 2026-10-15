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
  /** Raw posted-date text from a search hit, before it is parsed. */
  posted?: string;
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

export interface RunSnapshot {
  runId: string;
  status: RunStatus;
  result?: unknown;
  errorMessage?: string;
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
  replyTo: { id: string; senderJid: string } | null;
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
  /** buttons: at most 3 quick-reply chips. list: a menu. The group sender may use a poll when allowPoll is set. */
  kind: "buttons" | "list";
  title: string;
  buttonText: string;
  footer?: string;
  /** Short menus can be a group poll. Previews and job results stay as text or a list because a poll cannot carry the body. */
  allowPoll: boolean;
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
