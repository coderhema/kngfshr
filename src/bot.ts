import { readFileSync } from "node:fs";

import { assertNever } from "./assert-never.js";
import { announcementAudience, announcementBody, announceGapMs, latestAnnouncement } from "./announce/changelog.js";
import { draftIsEmpty, mergeProfile, rememberFields } from "./commands/profile.js";
import { activatedText, commandFingerprint, decideInbound, parseCommand, parseProfileFields, type Command, type JobsCommand } from "./commands/parse.js";
import type { ChatReply, ChatTurn } from "./chat/converse.js";
import { hasSearchIntent, isGreeting, isSensitiveIntent, isVagueOpportunityAsk, routeWithRules, type IntentRoute } from "./chat/intent.js";
import { detectLanguage } from "./chat/language.js";
import { cvDelivery, publicCvUrl, type CvKind, type CvVault } from "./cv/files.js";
import {
  cleanCvText,
  cvFieldStatus,
  cvKind,
  emptyCvFields,
  extractCvFields,
  kindFromMagic,
  mimeIsOpaque,
  nameFromCaption,
  textIsReadable,
  type CvFields,
} from "./cv/extract.js";
import { buildProfileFromCv } from "./cv/profile.js";
import type { BrowserApplyClient } from "./steel/client.js";
import type { AppConfig } from "./config.js";
import { GroupQueue } from "./group-queue.js";
import { isBotMentioned, isBroadcastJid, jidUser, phoneDigits, redactJid, sameUser } from "./jid.js";
import { classificationReply, type SubmissionLabel } from "./decision/classify.js";
import { isDecisionAuthError } from "./decision/parse.js";
import type { SteerDecision } from "./decision/steer.js";
import { applicationGoal, applyBlocker, blockerSentence, formatRunOutcome, interpretRun, readApplicationResult, type RunOutcome } from "./jobs/apply.js";
import { proofCaption, startOfLagosDay, triesLeftLine, unconfirmedText } from "./jobs/apply-queue.js";
import { beginQueuedApplication, pumpApplyQueue, switchApplyProvider, type ApplySessionSettings } from "./jobs/apply-session.js";
import { imageFromSource, isImage, saveProof } from "./jobs/proof.js";
import { browserFallbackMessage, browserRunId, isBrowserRun } from "./jobs/browser-apply.js";
import { findRankedListings } from "./jobs/find.js";
import { isApplyUrl } from "./jobs/search.js";
import {
  acceptsCvReview,
  askForFields,
  answersFrom,
  applyPreview,
  blockerText,
  declinesCv,
  enteredLines,
  missingFields,
  remainingFields,
  wantsToApply,
} from "./jobs/form.js";
import { checkJobLink, jobLinkNextStep, jobLinkRequest, needLinkReport, pageCatalog, saveJobPage, stillReadingText, verdictFor } from "./jobs/link.js";
import { applicationFromFast, applicationFromPage, jobPageFromContent, pageFromPartial, readJobPageFast } from "./jobs/page.js";
import {
  APPLY_COOLDOWN,
  CATALOG_EMPTY,
  CATALOG_MISS,
  RANKING_HINT,
  SEARCH_COOLDOWN,
  SLOW_DOWN,
  clip,
  APPLY_BY_NUMBER,
  formatListingMessages,
  previewCards,
  listingFacts,
  formatStatus,
  filtersText,
  helpText,
  jobsUsage,
  CV_DOWNLOAD_FAILED,
  CV_GROUP,
  CV_TOO_LARGE,
  CV_WRONG_TYPE,
  askForCv,
  CHECK_DM,
  CHECK_GROUP,
  chatUnavailable,
  clarifyOpportunity,
  greetingText,
  hiredNote,
  interviewNote,
  checkNeedsText,
  DATA_DELETED,
  DELETE_GROUP,
  checkUnavailable,
  cvInstructions,
  cvSavedMessage,
  cvUnreadable,
  deleteWarning,
  handoffMessage,
  retryMessage,
  profileInstructions,
  profileSaved,
  profileSummary,
} from "./messages.js";
import { signalsFromProfile } from "./opportunities/student.js";
import type { OpportunityRanker } from "./opportunities/types.js";
import { confirmPrompt, deletePrompt, filterPrompt, helpPrompt, resultsPrompt } from "./prompts.js";
import { PresenceController } from "./presence.js";
import { profileSecrets, textIfSafe } from "./privacy.js";
import { DuplicateFilter, RateLimiter } from "./rate-limit.js";
import type { ApplyIntake, Store } from "./store.js";
import { TinyFishError, explainTinyFish, type ApplicationForm, type TinyFish } from "./tinyfish/client.js";
import type { Clock, InboundMessage, Logger, Profile, ProfileDraft, Reply, ReplyPrompt, RunSnapshot } from "./types.js";
import { toWhatsAppMarkdown } from "./whatsapp/format.js";
import { ChoiceBook, flattenChoices, isUnsupportedNotice, withNumbers, type RenderBook } from "./whatsapp/interactive.js";
import { reactionFor } from "./whatsapp/react.js";
import { momentMood } from "./stickers/moments.js";
import { pickSticker, stickerDue, type Sticker, type StickerMood } from "./stickers/pack.js";
import { heardEcho, type Transcript } from "./voice/deepgram.js";
import { extractInviteCode } from "./whatsapp/invites.js";

export interface BotDeps {
  store: Store;
  tinyfish: TinyFish;
  ranker: OpportunityRanker;
  limiter: RateLimiter;
  clock: Clock;
  config: AppConfig;
  log: Logger;
  acceptInvite: (code: string) => Promise<void>;
  downloadDocument: (messageId: string) => Promise<Uint8Array>;
  /** Steel cloud browser. Absent when STEEL_API_KEY is empty. */
  browser?: BrowserApplyClient | null;
  /** Deepgram. Absent when DEEPGRAM_API_KEY is empty. The bytes stay on this process. */
  transcribeVoice?: ((bytes: Uint8Array, mime: string) => Promise<Transcript | null>) | null;
  stickers?: readonly Sticker[];
  /** Unit interval. Tests pin it. Announcements and stickers use it. */
  random?: () => number;
  readCvText: (bytes: Uint8Array, kind: CvKind) => Promise<string>;
  /** Chat-model CV read. Absent when no chat key is configured; the local regex read is used instead. */
  extractCv?: (text: string) => Promise<CvFields>;
  vault: CvVault;
  decisions?: {
    classifyText(text: string): Promise<SubmissionLabel>;
    steerRun(input: { runId: string; status: string; result: unknown; errorMessage: string; attempts: number }): Promise<SteerDecision>;
  };
  router?: {
    route(text: string): Promise<IntentRoute>;
  };
  chat?: {
    reply(userJid: string, text: string, turn: ChatTurn): Promise<ChatReply>;
  };
  deliverNow?: (replies: Reply[]) => void | Promise<void>;
  /** Plain HTTP for job pages. Defaults to global fetch. Tests pass a stub so they never touch the network. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Chats that could not render a button, list, or poll. Shared with the sender. */
  interactive?: RenderBook;
  presence?: PresenceController;
}

interface RunHold {
  release: () => void;
}

export class KngfshrBot {
  private readonly duplicates = new DuplicateFilter();
  private readonly groups: GroupQueue;
  private readonly choices = new ChoiceBook();
  private botJids: readonly string[] = [];
  private readonly sentIds = new Set<string>();
  private readonly sentOrder: string[] = [];
  private readonly runHolds = new Map<string, RunHold>();
  private pendingVoice: Reply[] = [];
  private readonly stickerAt = new Map<string, number>();
  private deployAnnounced = false;

  constructor(private readonly deps: BotDeps) {
    this.groups = new GroupQueue({
      ackAfterMs: deps.config.groupAckAfterMs,
      sleep: deps.sleep ?? delay,
      onAck: (message, position) => {
        const replies = this.guard(message, this.say(message.chatJid, `got you, you're #${position} in line`));
        void this.deps.deliverNow?.(replies);
      },
    });
  }

  async handle(message: InboundMessage, botJids: readonly string[]): Promise<Reply[]> {
    this.botJids = botJids;
    this.pendingVoice = [];
    try {
      const body = await this.dispatch(message, botJids);
      const replies = this.guard(message, [...this.pendingVoice, ...body]);
      this.pendingVoice = [];
      this.notePrompts(message.senderJid, replies);
      return this.withReaction(message, replies);
    } catch (error) {
      this.deps.log.error(`Handler error for ${redactJid(message.senderJid)}: ${error instanceof Error ? error.name : "error"}`);
      return this.guard(message, [{ jid: message.chatJid, text: "I hit an error handling that. Try again in a moment." }]);
    }
  }

  /** Records an outbound or fromMe id so a later quote of that stanza counts as a reply. */
  rememberSent(id: string): void {
    const trimmed = id.trim();
    if (!trimmed || this.sentIds.has(trimmed)) return;
    this.sentIds.add(trimmed);
    this.sentOrder.push(trimmed);
    while (this.sentOrder.length > 400) {
      const oldest = this.sentOrder.shift();
      if (oldest) this.sentIds.delete(oldest);
    }
  }

  async refreshApplications(): Promise<Reply[]> {
    const now = this.now();
    const replies: Reply[] = [];
    for (const expired of this.deps.store.expirePending(now)) {
      replies.push({
        jid: expired.userJid,
        text: `That application preview expired. Nothing was submitted. Send ${this.prefix}apply again if you still want it.`,
      });
    }
    const pumped = await pumpApplyQueue(this.queueInput(now));
    for (const started of pumped) {
      const running = this.deps.store.getApplication(started.applicationId);
      if (running?.runId) this.holdRun(running);
      replies.push(
        ...this.withSticker(started.userJid, "progress", [
          { jid: started.userJid, text: this.withTries(started.userJid, started.text, now) },
        ]),
      );
    }
    const sessionMs = this.deps.config.applySessionMinutes * 60_000;
    for (const application of this.deps.store.listByStatus("running", 20)) {
      const ticket = this.deps.store.applyTicket(application.id);
      if (!application.runId) {
        if (ticket && ticket.startedAt === null) continue;
        this.deps.store.finishApply(application.id);
        this.deps.store.forgetApplyUse(application.id);
        this.deps.store.markApplication(application.id, "failed", "The submission never started.", now);
        replies.push({
          jid: application.userJid,
          text: this.withTries(
            application.userJid,
            `I couldn't start the application for ${application.title}. Apply again when you're ready.`,
            now,
          ),
        });
        continue;
      }
      const update = isBrowserRun(application.runId)
        ? await this.pollBrowser(application, now, sessionMs)
        : await this.pollTinyFish(application, now, sessionMs);
      if (update) replies.push(update);
    }
    replies.push(...(await this.maybeAnnounceOnDeploy()));
    return replies.map((reply) => ({ ...reply, text: clip(toWhatsAppMarkdown(reply.text)), stickerPath: reply.stickerPath }));
  }

  private async dispatch(message: InboundMessage, botJids: readonly string[]): Promise<Reply[]> {
    if (message.fromMe || isBroadcastJid(message.chatJid) || !message.senderJid) return [];
    if (isUnsupportedNotice(message.text)) {
      this.deps.interactive?.block(message.chatJid);
      return [];
    }
    if (!this.duplicates.rememberId(message.id, this.now())) return [];
    if (message.timestamp > 0 && this.now() - message.timestamp > this.deps.config.maxMessageAgeMs) return [];
    this.noteSeen(message);
    if (message.document) {
      if (!this.isAddressed(message, botJids)) return this.guardedCv(message);
      await this.markRead(message);
      return this.inChat(message.chatJid, () => this.guardedCv(message));
    }
    if (message.audio && this.voiceOnly(message, botJids)) {
      const heard = await this.hearVoice(message, botJids);
      if (!heard) return [];
      if ("replies" in heard) {
        const limit = this.deps.limiter.check(
          `cmd:${message.senderJid}`,
          this.deps.config.commandsPerWindow,
          this.deps.config.commandWindowMs,
          this.now(),
        );
        if (limit === "silent") return [];
        if (limit === "warn") return this.say(message.chatJid, SLOW_DOWN);
        return heard.replies;
      }
      message = heard.message;
    }

    const choice = this.choiceFor(message, botJids);
    const decision = decideInbound({
      text: choice ?? message.text,
      isGroup: message.isGroup,
      mentioned: isBotMentioned(message.text, message.mentionedJids, botJids),
      replyToBot: this.repliesToBot(message, botJids),
      choiceHit: Boolean(choice),
      prefix: this.prefix,
      botDigits: botJids.map(jidUser),
    });
    if (decision.action === "ignore") return [];

    const fingerprint = `${message.senderJid}|${commandFingerprint(decision.command)}`;
    if (!this.duplicates.rememberText(fingerprint, this.now(), this.deps.config.duplicateWindowMs)) return [];

    const limit = this.deps.limiter.check(
      `cmd:${message.senderJid}`,
      this.deps.config.commandsPerWindow,
      this.deps.config.commandWindowMs,
      this.now(),
    );
    if (limit === "silent") return [];
    await this.markRead(message);
    const work = (): Promise<Reply[]> =>
      this.inChat(message.chatJid, () => {
        if (limit === "warn") return Promise.resolve(this.say(message.chatJid, SLOW_DOWN));
        this.deps.log.info(`${decision.command.type} from ${redactJid(message.senderJid)}`);
        return this.run(message, decision.command);
      });
    if (!message.isGroup) return work();
    return this.groups.enqueue({
      groupJid: message.chatJid,
      dedupeKey: fingerprint,
      message,
      run: work,
    });
  }

  private async run(message: InboundMessage, command: Command): Promise<Reply[]> {
    switch (command.type) {
      case "help":
        return this.menu(message);
      case "jobs":
        return this.jobs(message, command);
      case "filters":
        return this.filters(message, command);
      case "results":
        return this.results(message);
      case "profile_show":
        return this.showProfile(message);
      case "profile_set":
        return this.setProfile(message, command.fields);
      case "apply":
        return this.apply(message, command.rank);
      case "confirm":
        return this.confirm(message);
      case "cancel":
        return this.cancel(message);
      case "status":
        return this.status(message, command.applicationId);
      case "join":
        return this.join(message, command.invite);
      case "cv":
        return this.cvHelp(message);
      case "delete":
        return this.erase(message, command.confirm);
      case "check": {
        const asked = `check ${command.text}`.trim();
        if (this.opensJobLink(message, asked)) return this.openJobLink(message, asked);
        return this.checkPost(message, command.text);
      }
      case "announce":
        return this.announce(message, command.send);
      case "updates":
        return this.updates(message, command.enabled);
      case "unknown":
        if (command.raw.toLowerCase() === "keep") return this.say(message.chatJid, "Nothing was deleted.");
        if (this.collecting(message) && !this.bareJobLink(command.raw)) return this.acceptIntake(message, command.raw);
        if (this.opensJobLink(message, command.raw)) return this.openJobLink(message, command.raw);
        if (!message.isGroup && message.forwarded && command.raw.length >= 40) return this.checkPost(message, command.raw);
        if (!command.raw.trim()) return this.say(message.chatJid, `I didn't catch that. Send ${this.prefix}help.`);
        return this.converse(message, command.raw);
      default:
        return assertNever(command);
    }
  }

  private async converse(message: InboundMessage, text: string): Promise<Reply[]> {
    if (this.opensJobLink(message, text)) return this.openJobLink(message, text);
    if (isGreeting(text)) return this.greet(message, text);
    if (!this.collecting(message)) {
      const moment = momentMood(text);
      if (moment === "celebration" || (moment === "interview" && !hasSearchIntent(text))) {
        return this.momentReply(message, text, moment);
      }
    }
    if (isVagueOpportunityAsk(text)) return this.clarify(message, text);
    const route = await this.route(text);
    if (message.isGroup && isSensitiveIntent(route.intent)) return this.runIntent(message, text, route);
    // Local rules leave a greeting as "chat". A decision label such as help or search
    // must not skip the model for that unmatched text.
    const unmatched = routeWithRules(text, this.deps.config.decision.recommendAt).intent === "chat";
    if (this.deps.chat && (route.needsLlm || route.intent === "chat" || unmatched)) {
      const spoken = unmatched ? { ...route, intent: "chat" as const, needsLlm: true } : route;
      return this.chat(message, text, spoken);
    }
    if (route.intent !== "chat" && (route.confidence >= this.deps.config.decision.askAt || !route.needsLlm)) {
      return this.runIntent(message, text, route);
    }
    return this.say(message.chatJid, `I didn't catch that. Send ${this.prefix}help.`);
  }

  private momentReply(message: InboundMessage, text: string, mood: "interview" | "celebration"): Reply[] {
    const language = detectLanguage(text);
    let note: string;
    switch (mood) {
      case "interview":
        note = interviewNote(language);
        break;
      case "celebration":
        note = hiredNote(language);
        break;
      default:
        return assertNever(mood);
    }
    return this.withSticker(message.chatJid, mood, this.spoken(message, text, note));
  }

  private greet(message: InboundMessage, text: string): Reply[] {
    return this.withSticker(
      message.chatJid,
      "greeting",
      this.spoken(message, text, greetingText(detectLanguage(text), this.firstMeeting(message.senderJid))),
    );
  }

  private clarify(message: InboundMessage, text: string): Reply[] {
    return this.spoken(message, text, clarifyOpportunity(detectLanguage(text)));
  }

  private spoken(message: InboundMessage, text: string, reply: string): Reply[] {
    this.deps.store.appendChat(message.senderJid, text.trim(), reply, this.now());
    return this.say(message.chatJid, reply);
  }

  private firstMeeting(userJid: string): boolean {
    if (this.deps.store.getProfile(userJid)) return false;
    if (this.deps.store.latestSearch(userJid, this.now())) return false;
    return this.deps.store.recentChat(userJid, 1).length === 0;
  }

  private async route(text: string): Promise<IntentRoute> {
    const rules = routeWithRules(text, this.deps.config.decision.recommendAt);
    if (isGreeting(text) || isVagueOpportunityAsk(text)) return rules;
    try {
      if (this.deps.router) {
        const routed = await this.deps.router.route(text);
        if (routed.intent === "search" && !hasSearchIntent(text)) return rules;
        return routed;
      }
    } catch {
      this.deps.log.warn("Intent routing used the local rules.");
    }
    return rules;
  }

  private async runIntent(message: InboundMessage, text: string, route: IntentRoute): Promise<Reply[]> {
    switch (route.intent) {
      case "help":
        return this.menu(message);
      case "search":
        if (!hasSearchIntent(text)) return this.clarify(message, text);
        return this.jobs(message, jobsFromUtterance(text));
      case "profile": {
        const fields = parseProfileFields(text);
        return draftIsEmpty(fields) ? this.showProfile(message) : this.setProfile(message, fields);
      }
      case "cv":
        return this.cvHelp(message);
      case "apply":
        if (!route.applyRank) {
          return this.say(message.chatJid, `Which result? Example: ${this.prefix}apply 1. Nothing is submitted until you reply confirm.`);
        }
        return this.apply(message, route.applyRank);
      case "confirm":
        if (!route.submitConfirmed) {
          return this.say(message.chatJid, "Reply confirm in this private chat and I'll submit. Nothing has been sent.");
        }
        return this.confirm(message);
      case "cancel":
        return this.cancel(message);
      case "status":
        return this.status(message);
      case "check":
        return this.checkPost(message, text);
      case "delete":
        return this.erase(message, route.deleteConfirmed);
      case "chat":
        return this.say(message.chatJid, `I didn't catch that. Send ${this.prefix}help.`);
      default:
        return assertNever(route.intent);
    }
  }

  private async chat(message: InboundMessage, text: string, route: IntentRoute): Promise<Reply[]> {
    const guide = this.deps.chat;
    if (!guide) return this.say(message.chatJid, `I didn't catch that. Send ${this.prefix}help.`);
    const turn: ChatTurn = {
      audience: message.isGroup ? "group" : "dm",
      allowSubmit: route.submitConfirmed && !message.isGroup,
      allowDelete: route.deleteConfirmed && !message.isGroup,
      language: route.language,
      intent: route.intent,
      privateNotes: [],
      allowLinkCheck: this.linkAllowed(message),
      linkReport: await this.prepareLink(message, text),
      utterance: text,
    };
    try {
      const result = await this.withTyping(message.chatJid, () => guide.reply(message.senderJid, text, turn));
      if (result.messages && result.messages.length > 0) {
        return this.withSticker(message.chatJid, "search", this.listingPages(message, result.messages));
      }
      if (route.intent === "search" && !result.searched) return this.runIntent(message, text, route);
      if (result.searched) return this.say(message.chatJid, result.text.trim() || CATALOG_MISS);
      return this.chatReplies(message, result, route);
    } catch (error) {
      const name = error instanceof Error ? error.name : "error";
      const detail = error instanceof Error ? error.message : "The chat model did not answer.";
      this.deps.log.warn(`Chat reply failed (${name}): ${detail}`);
      if (route.intent !== "chat") return this.runIntent(message, text, route);
      return this.say(message.chatJid, chatUnavailable(this.prefix));
    }
  }

  private chatReplies(message: InboundMessage, result: ChatReply, route: IntentRoute): Reply[] {
    const notes = result.privateNotes.filter((note) => note.trim());
    const spoken = result.text.trim();
    const awaiting = this.deps.store.latestByStatus(message.senderJid, "awaiting_confirm");
    if (message.isGroup && (notes.length > 0 || isSensitiveIntent(route.intent))) {
      const dm = [...notes, spoken].filter(Boolean).join("\n\n");
      if (!dm) return this.say(message.chatJid, "Send me that in a private chat.");
      const prompt = awaiting && notes.some((note) => note.includes("Reply confirm")) ? confirmPrompt() : undefined;
      return this.privateRoute(message, dm, prompt);
    }
    const replies: Reply[] = notes.map((note) => {
      const reply = { jid: message.senderJid, text: note };
      if (awaiting && note.includes("Reply confirm")) return this.withPrompt(reply, confirmPrompt());
      return reply;
    });
    if (spoken) replies.push({ jid: message.chatJid, text: spoken });
    if (replies.length === 0) {
      return this.say(message.chatJid, route.intent === "chat" ? chatUnavailable(this.prefix) : `I didn't catch that. Send ${this.prefix}help.`);
    }
    return this.attachMoment(message, replies);
  }

  private linkAllowed(message: InboundMessage): boolean {
    if (!message.isGroup) return true;
    return this.isAddressed(message, this.botJids);
  }

  /** A job URL, "check this job", or "apply to this" opens the form. It is not the scam classifier. */
  private opensJobLink(message: InboundMessage, text: string): boolean {
    return this.linkAllowed(message) && (jobLinkRequest(text) !== null || wantsToApply(text));
  }

  private async openJobLink(message: InboundMessage, text: string): Promise<Reply[]> {
    const request = jobLinkRequest(text);
    const url = request?.url || (wantsToApply(text) ? this.deps.store.latestSearch(message.senderJid, this.now())?.listings[0]?.url : "") || "";
    if (!url) return this.say(message.chatJid, "Paste the job link and I'll open the form.");
    return this.beginApplication(message, url);
  }

  private async beginApplication(
    message: InboundMessage,
    url: string,
    listingId = "",
    hint: { title: string; company: string } = { title: "", company: "" },
  ): Promise<Reply[]> {
    if (!isApplyUrl(url)) {
      return this.deliverApply(
        message,
        "That link isn't one job posting, so I didn't open it. Paste the posting's own URL, or reply with a number from a list of openings.",
      );
    }
    const limited = this.deps.limiter.check(
      `apply:${message.senderJid}`,
      this.deps.config.appliesPerWindow,
      this.deps.config.applyWindowMs,
      this.now(),
    );
    if (limited === "silent") return [];
    if (limited === "warn") return this.say(message.chatJid, APPLY_COOLDOWN);
    const profile = this.deps.store.getProfile(message.senderJid);
    const prior = this.deps.store.getIntake(message.senderJid);
    if (hasCvOnFile(profile)) {
      return this.openForm(message, url, listingId || prior?.listingId || "", false);
    }
    const prompt = this.deps.store.cvPrompt(message.senderJid);
    if (prompt.declined || prompt.prompted) {
      return this.openForm(message, url, listingId || prior?.listingId || "", true);
    }
    this.deps.store.markCvPrompt(message.senderJid, { prompted: true });
    this.deps.store.saveIntake({
      userJid: message.senderJid,
      url,
      title: hint.title,
      company: hint.company,
      location: "",
      fields: [],
      extras: {},
      eligibilityNote: "",
      createdAt: this.now(),
      stage: "need_cv",
      cvDeclined: false,
      listingId,
    });
    return this.deliverApply(message, askForCv({ title: hint.title, company: hint.company }));
  }

  private async openForm(message: InboundMessage, url: string, listingId: string, cvDeclined: boolean): Promise<Reply[]> {
    return this.withTyping(message.chatJid, () => this.readAndOpenForm(message, url, listingId, cvDeclined));
  }

  private async readAndOpenForm(
    message: InboundMessage,
    url: string,
    listingId: string,
    cvDeclined: boolean,
  ): Promise<Reply[]> {
    const fast = await readJobPageFast(url, this.pageFetch());
    if (fast) return this.finishOpenedForm(message, applicationFromFast(fast), listingId, cvDeclined, url);
    this.deps.log.info(`Job link fast path missed host=${hostOf(url)}`);
    let form: ApplicationForm;
    try {
      form = await this.deps.tinyfish.inspectApplication(url, {
        onStillReading: (update) => this.noteStillReading(message, url, update.partial),
      });
    } catch (error) {
      this.logTinyFish("TinyFish inspect failed", error);
      const backup = await this.readWithSteel(url);
      if (backup) return this.finishOpenedForm(message, backup, listingId, cvDeclined, url);
      if (error instanceof TinyFishError && error.code === "TIMEOUT") {
        const partial = pageFromPartial(error.partial, url);
        if (partial) saveJobPage(this.deps.store, message.senderJid, partial, this.now());
        return this.deliverApply(message, jobLinkNextStep(url, partial));
      }
      return this.deliverApply(message, explainTinyFish(error));
    }
    return this.finishOpenedForm(message, form, listingId, cvDeclined, url);
  }

  /** Steel is the backup when a posting is too slow for the fast read and for TinyFish. */
  private async readWithSteel(url: string): Promise<ApplicationForm | null> {
    try {
      const html = await this.deps.browser?.readPage?.(url);
      if (!html) return null;
      const page = jobPageFromContent(html, url);
      return page ? applicationFromPage(page) : null;
    } catch {
      this.deps.log.warn("Steel page read failed.");
      return null;
    }
  }

  private async noteStillReading(message: InboundMessage, url: string, partial: unknown): Promise<void> {
    const page = pageFromPartial(partial, url);
    if (page) saveJobPage(this.deps.store, message.senderJid, page, this.now());
    await this.deps.deliverNow?.(this.deliverApply(message, stillReadingText(url, page)));
  }

  private finishOpenedForm(
    message: InboundMessage,
    form: ApplicationForm,
    listingId: string,
    cvDeclined: boolean,
    url: string,
  ): Reply[] {
    const catalog = pageCatalog(form, this.now());
    const savedId = listingId || saveJobPage(this.deps.store, message.senderJid, form, this.now()).listingId;
    const profile = this.deps.store.getProfile(message.senderJid);
    const verdict = verdictFor(catalog, message.isGroup ? null : profile);
    const eligibilityNote = verdict.verdict === "no" ? verdict.reason : "";
    if (form.blocker !== "none") {
      this.deps.store.clearIntake(message.senderJid);
      return this.deliverApply(
        message,
        blockerText({
          title: form.title,
          blocker: form.blocker,
          blockerNote: form.blockerNote,
          applyUrl: form.applyUrl || url,
          eligibilityNote,
        }),
      );
    }
    const fields = form.fields.length > 0 ? form.fields : [{ key: "name" as const, label: "name" }, { key: "email" as const, label: "email" }, { key: "cv" as const, label: "CV" }];
    const intake: ApplyIntake = {
      userJid: message.senderJid,
      url: form.applyUrl || url,
      title: form.title,
      company: form.company,
      location: form.location,
      fields,
      extras: {},
      eligibilityNote,
      createdAt: this.now(),
      stage: "fields",
      cvDeclined,
      listingId: savedId,
    };
    return this.advanceIntake(message, intake, savedId);
  }

  /** A message that is only a job URL should start over. A CV link inside an answer should not. */
  private bareJobLink(text: string): boolean {
    const request = jobLinkRequest(text);
    if (!request?.url) return wantsToApply(text) && !text.includes(":");
    const leftover = text
      .replace(request.url, "")
      .replace(/\bcheck (?:this|that|the) job\b/gi, "")
      .replace(/\bapply(?:\s+to|\s+for)?\s+(?:this|that|it|here)\b/gi, "")
      .trim();
    return leftover.length < 8 && !text.includes(":");
  }

  private collecting(message: InboundMessage): boolean {
    return !message.isGroup && this.deps.store.getIntake(message.senderJid) !== null;
  }

  private async acceptIntake(message: InboundMessage, text: string): Promise<Reply[]> {
    const intake = this.deps.store.getIntake(message.senderJid);
    if (!intake) return this.say(message.chatJid, "Paste the job link and I'll open the form.");
    if (intake.stage === "need_cv") {
      if (declinesCv(text)) {
        this.deps.store.markCvPrompt(message.senderJid, { prompted: true, declined: true });
        return this.openForm(message, intake.url, intake.listingId, true);
      }
      return this.say(message.chatJid, "Reply *skip* to continue without a CV, or send the file in this chat.");
    }
    if (intake.stage === "cv_review") {
      if (acceptsCvReview(text)) return this.openForm(message, intake.url, intake.listingId, intake.cvDeclined);
      const draft = parseProfileFields(text);
      if (!draftIsEmpty(draft)) return this.setProfile(message, draft);
      return this.deliverApply(
        message,
        `Reply ok when that summary looks right, or correct a field. Example: ${this.prefix}profile phone: +2348012345678`,
      );
    }
    const profile = this.deps.store.getProfile(message.senderJid);
    const asked = fieldsForIntake(intake);
    const missing = missingFields(profile, asked, intake.extras);
    const answered = answersFrom(text, missing);
    const remembered = rememberFields(profile, answered.draft);
    const extras = { ...intake.extras, ...answered.extras };
    this.deps.store.saveProfile({
      userJid: message.senderJid,
      ...remembered.value,
      experience: profile?.experience ?? "",
      cvToken: profile?.cvToken ?? "",
      cvFileName: profile?.cvFileName ?? "",
      cvMime: profile?.cvMime ?? "",
      links: profile?.links ?? "",
      updatedAt: this.now(),
    });
    const nextIntake = { ...intake, extras };
    this.deps.store.saveIntake(nextIntake);
    const still = remainingFields(
      missing,
      this.deps.store.getProfile(message.senderJid),
      answered.draft,
      extras,
      remembered.problems,
    );
    if (still.length > 0) {
      const problem = remembered.problems[0] ? `${remembered.problems[0]}\n\n` : "";
      return this.deliverApply(message, `${problem}${askForFields({ title: intake.title, company: intake.company }, still, intake.eligibilityNote)}`);
    }
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    const listingId = intake.listingId || search?.listings[0]?.id || "";
    return this.advanceIntake(message, nextIntake, listingId);
  }

  private continueIntake(message: InboundMessage): Reply[] | null {
    const intake = this.deps.store.getIntake(message.senderJid);
    if (!intake || intake.stage !== "fields") return null;
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    return this.advanceIntake(message, intake, intake.listingId || search?.listings[0]?.id || "");
  }

  private advanceIntake(message: InboundMessage, intake: ApplyIntake, listingId: string): Reply[] {
    const profile = this.deps.store.getProfile(message.senderJid);
    const asked = fieldsForIntake(intake);
    const missing = missingFields(profile, asked, intake.extras);
    if (missing.length > 0 || !profile) {
      this.deps.store.saveIntake(intake);
      return this.deliverApply(
        message,
        askForFields(
          { title: intake.title, company: intake.company },
          missing.length > 0 ? missing : asked,
          intake.eligibilityNote,
        ),
      );
    }
    if (!listingId) return this.deliverApply(message, "I couldn't save that job. Send the link again.");
    this.deps.store.saveIntake(intake);
    const application = this.deps.store.createPendingApplication({
      userJid: message.senderJid,
      listingId,
      now: this.now(),
      expiresAt: this.now() + this.deps.config.confirmTtlMs,
    });
    const preview = applyPreview({
      title: intake.title || application.title,
      company: intake.company || application.siteName,
      url: intake.url || application.url,
      eligibilityNote: intake.eligibilityNote,
      lines: enteredLines(profile, asked, intake.extras),
    });
    return this.deliverApply(message, `${preview}\n\nReference: ${application.id.slice(0, 8)}`, confirmPrompt());
  }

  private deliverApply(message: InboundMessage, text: string, prompt?: ReplyPrompt): Reply[] {
    return this.privateRoute(message, text, prompt);
  }

  private async prepareLink(message: InboundMessage, text: string): Promise<string | undefined> {
    if (!this.linkAllowed(message)) return undefined;
    const request = jobLinkRequest(text);
    if (!request) return undefined;
    if (!request.url) return needLinkReport();
    return this.withTyping(message.chatJid, () =>
      checkJobLink({
        tinyfish: this.deps.tinyfish,
        store: this.deps.store,
        userJid: message.senderJid,
        url: request.url,
        now: this.now(),
        audience: message.isGroup ? "group" : "dm",
        profile: this.deps.store.getProfile(message.senderJid),
        fetchImpl: this.pageFetch(),
        pageBackup: this.deps.browser ?? null,
        onStillReading: async (text) => {
          await this.deps.deliverNow?.(this.say(message.chatJid, text));
        },
      }),
    );
  }

  private pageFetch(): typeof fetch {
    return this.deps.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private logTinyFish(where: string, error: unknown): void {
    if (!(error instanceof TinyFishError)) {
      this.deps.log.warn(`${where}.`);
      return;
    }
    const run = error.runId ? ` run=${error.runId}` : "";
    const detail = error.body || error.message;
    this.deps.log.warn(`${where} (${error.status} ${error.code})${run}: ${detail}`);
  }

  private menu(message: InboundMessage): Reply[] {
    const audience = message.isGroup ? "group" : "dm";
    return this.say(message.chatJid, helpText(audience, this.prefix), helpPrompt(audience));
  }

  private async jobs(message: InboundMessage, command: JobsCommand): Promise<Reply[]> {
    const savedFilters = this.deps.store.getChatFilters(message.senderJid, this.now());
    const query = {
      role: command.role,
      location: command.location || savedFilters?.location || "",
      type: command.opportunityType ?? savedFilters?.type ?? null,
      country: command.country ?? (savedFilters?.country || null),
      level: command.level ?? savedFilters?.level ?? null,
      remoteOnly: command.remoteOnly || (!command.location && Boolean(savedFilters?.remote)),
      company: command.company,
      programme: command.programme,
    };
    if (!query.role && !query.location && !query.type && !query.country && !query.level && !query.remoteOnly && !query.company && !query.programme) {
      return this.say(message.chatJid, jobsUsage(this.prefix), filterPrompt());
    }
    if (query.role.length > 120 || query.location.length > 80) {
      return this.say(message.chatJid, "Keep the role under 120 characters and the location under 80.");
    }
    const limited = this.deps.limiter.check(
      `search:${message.senderJid}`,
      this.deps.config.searchesPerWindow,
      this.deps.config.searchWindowMs,
      this.now(),
    );
    if (limited === "silent") return [];
    if (limited === "warn") return this.say(message.chatJid, SEARCH_COOLDOWN);

    const profile = this.deps.store.getProfile(message.senderJid);
    const found = await this.withTyping(message.chatJid, () =>
      findRankedListings({
        store: this.deps.store,
        ranker: this.deps.ranker,
        tinyfish: this.deps.tinyfish,
        query,
        student: signalsFromProfile(profile),
        now: this.now(),
      }),
    );
    if (found.ranked.length === 0) return this.say(message.chatJid, found.miss ?? (found.catalogEmpty ? CATALOG_EMPTY : CATALOG_MISS));
    const ranked = found.ranked;
    const saved = this.deps.store.saveSearch({
      userJid: message.senderJid,
      role: command.role,
      location: command.location,
      query: [command.role, command.location, command.opportunityType ?? "", command.country ?? "", command.level ?? ""]
        .filter(Boolean)
        .join(" "),
      createdAt: this.now(),
      listings: ranked.map((hit) => ({
        title: hit.listing.title,
        siteName: hit.listing.organisation,
        url: hit.listing.url,
        ...listingFacts(hit.listing),
        snippet: [hit.listing.snippet, hit.reasons.join(" · ")].filter(Boolean).join(" — ").slice(0, 240),
      })),
    });
    return this.withSticker(
      message.chatJid,
      "search",
      this.listingPages(message, formatListingMessages(saved.listings), !profile?.field),
    );
  }

  private results(message: InboundMessage): Reply[] {
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    if (!search || search.listings.length === 0) return this.say(message.chatJid, jobsUsage(this.prefix), filterPrompt());
    return this.listingPages(message, formatListingMessages(search.listings), false);
  }

  /** Sends the code-rendered list. The last page carries every apply number. */
  private listingPages(message: InboundMessage, pages: readonly string[], hint = false): Reply[] {
    const ready = pages.map((page) => page);
    if (ready.length === 0) return this.say(message.chatJid, CATALOG_MISS);
    if (hint) {
      const last = ready.length - 1;
      const page = ready[last];
      if (page?.endsWith(APPLY_BY_NUMBER)) {
        ready[last] = `${page.slice(0, -APPLY_BY_NUMBER.length).trimEnd()}\n\n${RANKING_HINT}\n\n${APPLY_BY_NUMBER}`;
      }
    }
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    const prompt = search && search.listings.length > 0 ? resultsPrompt(search.listings) : undefined;
    const listed = ready.map((text, index) => {
      if (index === ready.length - 1 && prompt) return this.say(message.chatJid, text, prompt)[0] ?? { jid: message.chatJid, text };
      return { jid: message.chatJid, text };
    });
    const cards = previewCards(search?.listings ?? []).map((card) => ({
      jid: message.chatJid,
      text: card.text,
      previewUrl: card.url,
    }));
    return [...listed, ...cards];
  }

  private showProfile(message: InboundMessage): Reply[] {
    const profile = this.deps.store.getProfile(message.senderJid);
    if (!profile) {
      return this.privateRoute(
        message,
        profileInstructions(this.prefix),
      );
    }
    return this.privateRoute(message, profileSummary(profile));
  }

  private setProfile(message: InboundMessage, fields: ProfileDraft): Reply[] {
    if (message.isGroup) {
      return this.privateRoute(
        message,
        `I didn't save that here. Delete this message if it has your email, phone, or CV, then send ${this.prefix}profile to me privately.`,
      );
    }
    if (draftIsEmpty(fields)) return this.say(message.chatJid, profileInstructions(this.prefix));
    const existing = this.deps.store.getProfile(message.senderJid);
    const merged = mergeProfile(existing, fields);
    if (!merged.ok) return this.say(message.chatJid, `${merged.message}\n\n${profileInstructions(this.prefix)}`);
    const profile = {
      userJid: message.senderJid,
      ...merged.value,
      experience: existing?.experience ?? "",
      cvToken: existing?.cvToken ?? "",
      cvFileName: existing?.cvFileName ?? "",
      cvMime: existing?.cvMime ?? "",
      links: existing?.links ?? "",
      updatedAt: this.now(),
    };
    this.deps.store.saveProfile(profile);
    const intake = this.deps.store.getIntake(message.senderJid);
    if (intake?.stage === "cv_review") {
      return this.say(message.chatJid, `${profileSaved(profile, this.prefix)}\n\nReply ok to continue this application.`);
    }
    const next = this.continueIntake(message);
    if (next) return next;
    const saved = this.say(message.chatJid, profileSaved(profile, this.prefix));
    return existing ? saved : this.withSticker(message.chatJid, "greeting", saved);
  }

  private async apply(message: InboundMessage, rank: number): Promise<Reply[]> {
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    if (!search) return this.say(message.chatJid, `Search first. Example: ${this.prefix}jobs nurse in Accra`);
    const listing = search.listings.find((item) => item.rank === rank);
    if (!listing) {
      return this.say(
        message.chatJid,
        `I don't have a result numbered ${rank}. Send ${this.prefix}results to see the latest list.`,
      );
    }
    return this.beginApplication(message, listing.url, listing.id, { title: listing.title, company: listing.siteName });
  }

  private filters(message: InboundMessage, command: Extract<Command, { type: "filters" }>): Reply[] {
    const current = this.deps.store.getChatFilters(message.senderJid, this.now());
    if (command.show) return this.say(message.chatJid, filtersText(current, this.prefix));
    const next = {
      type: command.opportunityType ?? current?.type ?? null,
      country: command.country ?? current?.country ?? "",
      level: command.level ?? current?.level ?? null,
      location: command.location ?? current?.location ?? "",
      remote: command.remote ?? current?.remote ?? false,
    };
    this.deps.store.saveChatFilters(message.senderJid, next, this.now());
    return this.say(message.chatJid, filtersText(next, this.prefix));
  }

  private async confirm(message: InboundMessage): Promise<Reply[]> {
    if (message.isGroup) {
      return this.privateRoute(message, "Reply confirm in this private chat. I won't submit from the group, and nothing was sent.");
    }
    const pending = this.deps.store.takePending(message.senderJid, this.now());
    if (pending.kind === "none") {
      return this.say(message.chatJid, `Nothing is waiting for confirm. Use ${this.prefix}apply <number> first.`);
    }
    if (pending.kind === "expired") return this.say(message.chatJid, "That preview expired. Nothing was submitted.");
    const profile = this.deps.store.getProfile(message.senderJid);
    if (!profile) {
      this.deps.store.markApplication(pending.application.id, "failed", "Profile was missing.", this.now());
      return this.say(message.chatJid, profileInstructions(this.prefix));
    }
    const application = pending.application;
    const intake = this.deps.store.getIntake(message.senderJid);
    this.deps.store.setApplicationSource(application.id, message.id, message.chatJid);
    const result = await beginQueuedApplication({
      store: this.deps.store,
      now: this.now(),
      settings: this.applySettings(),
      application,
      profile,
      extras: intake?.extras ?? {},
      uploadField: Boolean(intake?.fields.some((field) => field.key === "cv")),
      vault: this.deps.vault,
      tinyfish: this.deps.tinyfish,
      browser: this.deps.browser ?? null,
    });
    if (result.kind === "started" || result.kind === "queued") {
      if (result.kind === "started") {
        const running = this.deps.store.getApplication(application.id);
        if (running?.runId) this.holdRun(running);
      }
      return this.withSticker(
        message.chatJid,
        "progress",
        this.say(message.chatJid, this.withTries(message.senderJid, result.text)),
      );
    }
    if (result.kind === "failed") {
      return this.say(message.chatJid, this.withTries(message.senderJid, result.text));
    }
    if (result.kind === "busy" || result.kind === "quota") {
      return this.say(message.chatJid, result.text);
    }
    return assertNever(result);
  }

  private async cancel(message: InboundMessage): Promise<Reply[]> {
    const pending = this.deps.store.takePending(message.senderJid, this.now());
    if (pending.kind === "ready") {
      this.deps.store.markApplication(pending.application.id, "cancelled", "Cancelled before submit.", this.now());
      this.deps.store.clearIntake(message.senderJid);
      return this.say(message.chatJid, this.withTries(message.senderJid, "Cancelled. Nothing was submitted."));
    }
    if (pending.kind === "expired") return this.say(message.chatJid, "That preview expired. Nothing was submitted.");
    const running = this.deps.store.latestByStatus(message.senderJid, "running");
    const ticket = running ? this.deps.store.applyTicket(running.id) : null;
    if (running && ticket && ticket.startedAt === null) {
      this.deps.store.finishApply(running.id);
      this.deps.store.forgetApplyUse(running.id);
      this.deps.store.markApplication(running.id, "cancelled", "Cancelled before submit.", this.now());
      this.deps.store.clearIntake(message.senderJid);
      return this.say(message.chatJid, this.withTries(message.senderJid, "Cancelled. Nothing was submitted."));
    }
    if (running?.runId) {
      if (isBrowserRun(running.runId)) {
        try {
          await this.deps.browser?.cancelApplication(browserRunId(running.runId));
        } catch (error) {
          this.deps.log.warn(`Browser cancel failed (${error instanceof Error ? error.name : "error"}).`);
        }
        this.releaseRun(running.id);
        this.deps.store.finishApply(running.id);
        this.deps.store.markApplication(running.id, "cancelled", "Cancelled while submitting.", this.now());
        const text = this.withTries(message.senderJid, "I stopped that submission.");
        return message.isGroup ? this.privateRoute(message, text) : this.say(message.chatJid, text);
      }
      try {
        await this.deps.tinyfish.cancelRun(running.runId);
      } catch (error) {
        const code = error instanceof TinyFishError ? error.code : "error";
        this.deps.log.warn(`Cancel failed (${code}).`);
        return this.say(message.chatJid, "I couldn't reach TinyFish to stop that submission. I'll message you when it finishes.");
      }
      this.releaseRun(running.id);
      this.deps.store.finishApply(running.id);
      this.deps.store.markApplication(running.id, "cancelled", "Cancelled while submitting.", this.now());
      const text = this.withTries(message.senderJid, "I asked TinyFish to stop that submission.");
      return message.isGroup
        ? this.privateRoute(message, text)
        : this.say(message.chatJid, text);
    }
    const intake = this.deps.store.getIntake(message.senderJid);
    if (intake && (intake.stage === "need_cv" || intake.stage === "cv_review")) {
      this.deps.store.clearIntake(message.senderJid);
      return this.say(message.chatJid, "Cancelled. Nothing was submitted.");
    }
    return this.say(message.chatJid, "Nothing is waiting to be cancelled.");
  }

  private status(message: InboundMessage, applicationId?: string): Reply[] {
    let text: string;
    if (applicationId) {
      const matches = this.deps.store.findByPrefix(message.senderJid, applicationId);
      if (matches.length > 1) text = "That matches more than one application. Send a longer id.";
      else if (matches.length === 0) text = "I couldn't find that application.";
      else text = formatStatus(matches, this.prefix);
    } else {
      text = formatStatus(this.deps.store.listApplications(message.senderJid, 8), this.prefix);
    }
    return this.privateRoute(message, text);
  }

  private async join(message: InboundMessage, invite: string): Promise<Reply[]> {
    if (message.isGroup) return this.privateRoute(message, "Send the group invite in a private chat.");
    const senderDigits = phoneDigits(jidUser(message.senderJid));
    if (this.deps.config.ownerPhone && senderDigits !== this.deps.config.ownerPhone) {
      return this.say(message.chatJid, "Only the owner of this bot can add it to groups.");
    }
    const code = extractInviteCode(invite);
    if (!code) return this.say(message.chatJid, "That doesn't look like a WhatsApp invite link.");
    try {
      await this.deps.acceptInvite(code);
      return this.say(message.chatJid, "Joined. Mention me or use !jobs in that group.");
    } catch (error) {
      this.deps.log.warn(`Join failed for ${redactJid(message.senderJid)}: ${error instanceof Error ? error.name : "error"}`);
      return this.say(message.chatJid, "I couldn't join that group. Ask an admin for a fresh invite link.");
    }
  }

  private guardedCv(message: InboundMessage): Promise<Reply[]> | Reply[] {
    const limit = this.deps.limiter.check(
      `cmd:${message.senderJid}`,
      this.deps.config.commandsPerWindow,
      this.deps.config.commandWindowMs,
      this.now(),
    );
    if (limit === "silent") return [];
    if (limit === "warn") return this.say(message.chatJid, SLOW_DOWN);
    this.deps.log.info(`cv from ${redactJid(message.senderJid)}`);
    return this.receiveCv(message);
  }

  private async receiveCv(message: InboundMessage): Promise<Reply[]> {
    const document = message.document;
    if (!document) return [];
    if (message.isGroup) return this.privateRoute(message, CV_GROUP);
    const named = cvKind(document.fileName, document.mimetype);
    if (!named && !mimeIsOpaque(document.mimetype)) return this.say(message.chatJid, CV_WRONG_TYPE);
    let bytes: Uint8Array;
    try {
      bytes = await this.deps.downloadDocument(message.id);
    } catch {
      this.deps.log.warn(`CV download failed for ${redactJid(message.senderJid)}`);
      return this.say(message.chatJid, CV_DOWNLOAD_FAILED);
    }
    const kind = named ?? kindFromMagic(bytes);
    if (!kind) return this.say(message.chatJid, CV_WRONG_TYPE);
    this.deps.log.info(`CV download bytes=${bytes.byteLength} kind=${kind}`);
    if (bytes.byteLength === 0 || bytes.byteLength > this.deps.config.maxCvBytes) {
      return this.say(message.chatJid, CV_TOO_LARGE);
    }
    const existing = this.deps.store.getProfile(message.senderJid);
    let stored;
    try {
      stored = this.deps.vault.save({
        previousToken: existing?.cvToken ?? "",
        bytes,
        fileName: document.fileName,
        kind,
      });
    } catch {
      this.deps.log.warn(`CV store failed for ${redactJid(message.senderJid)}`);
      return this.say(message.chatJid, "I couldn't store that CV. Try again in a moment.");
    }
    const read = await this.withTyping(message.chatJid, () => this.readStoredCv(bytes, kind));
    const fields = cvFieldStatus(read.fields);
    this.deps.log.info(`CV fields found=${fields.found.join(",") || "none"} missing=${fields.missing.join(",") || "none"}`);
    const captionName = nameFromCaption(message.text, this.prefix);
    const replaced = Boolean(existing?.cvToken);
    const readable = textIsReadable(read.text) || fields.found.length > 0;
    const value = buildProfileFromCv({
      existing,
      fields: readable ? read.fields : emptyCvFields(),
      captionName,
      stored,
    });
    this.deps.store.markCvPrompt(message.senderJid, { declined: false });
    this.deps.store.saveProfile({ userJid: message.senderJid, ...value, updatedAt: this.now() });
    const saved = this.deps.store.getProfile(message.senderJid);
    if (!saved) return this.say(message.chatJid, "I couldn't store that CV. Try again in a moment.");
    return this.cvStoredReply(message, saved, read.fields, readable, replaced);
  }

  private async readStoredCv(bytes: Uint8Array, kind: CvKind): Promise<{ text: string; fields: CvFields }> {
    const text = cleanCvText(await this.deps.readCvText(bytes, kind));
    if (text.length < 12) return { text, fields: emptyCvFields() };
    return { text, fields: await this.cvFields(text) };
  }

  private async cvFields(text: string): Promise<CvFields> {
    if (!this.deps.extractCv) return extractCvFields(text);
    try {
      return await this.deps.extractCv(text);
    } catch {
      return extractCvFields(text);
    }
  }

  private cvStoredReply(message: InboundMessage, profile: Profile, extracted: CvFields, readable: boolean, replaced: boolean): Reply[] {
    const intake = this.deps.store.getIntake(message.senderJid);
    const summary = readable ? cvSavedMessage(profile, this.prefix, replaced, extracted) : cvUnreadable(this.prefix, replaced);
    if (intake && (intake.stage === "need_cv" || intake.stage === "cv_review")) {
      this.deps.store.saveIntake({ ...intake, stage: "cv_review" });
      return this.say(message.chatJid, `${summary}\n\nReply ok to continue this application.`);
    }
    const next = this.continueIntake(message);
    if (next) return next;
    return this.say(message.chatJid, summary);
  }

  private cvHelp(message: InboundMessage): Reply[] {
    if (message.isGroup) return this.privateRoute(message, CV_GROUP);
    const profile = this.deps.store.getProfile(message.senderJid);
    const held = profile?.cvFileName ? `Current file: ${profile.cvFileName}. A new PDF or DOCX replaces it.` : "I don't have a CV file yet.";
    return this.say(message.chatJid, `${held}\n${cvInstructions(this.prefix)}`);
  }

  private async checkPost(message: InboundMessage, text: string): Promise<Reply[]> {
    if (message.isGroup) return this.privateRoute(message, CHECK_GROUP);
    const body = text.trim();
    if (body.length < 20) return this.say(message.chatJid, checkNeedsText(this.prefix));
    if (!this.deps.decisions) return this.say(message.chatJid, checkUnavailable(this.prefix));
    try {
      const label = await this.deps.decisions.classifyText(body);
      return this.say(message.chatJid, classificationReply(label, this.prefix, this.deps.config.decision));
    } catch (error) {
      if (!isDecisionAuthError(error)) {
        this.deps.log.warn(`Decision classify failed for ${redactJid(message.senderJid)}.`);
      }
      return this.say(message.chatJid, `I couldn't classify that post. Search the catalog with ${this.prefix}jobs.`);
    }
  }

  private async pollTinyFish(
    application: { id: string; userJid: string; title: string; url: string; runId: string | null; sourceMessageId: string; sourceChatJid: string; attempts: number },
    now: number,
    sessionMs: number,
  ): Promise<Reply | null> {
    if (!application.runId) return null;
    try {
      const snapshot = await this.deps.tinyfish.getRun(application.runId);
      return this.settleRun(application, snapshot, now, sessionMs, "tinyfish");
    } catch (error) {
      const code = error instanceof TinyFishError ? error.code : "error";
      this.deps.log.warn(`Run poll failed (${code}).`);
      return null;
    }
  }

  private async pollBrowser(
    application: { id: string; userJid: string; title: string; url: string; runId: string | null; sourceMessageId: string; sourceChatJid: string; attempts: number },
    now: number,
    sessionMs: number,
  ): Promise<Reply | null> {
    const runId = application.runId;
    const browser = this.deps.browser;
    if (!runId || !browser) {
      this.holdRun(application);
      return null;
    }
    try {
      const snapshot = await browser.applicationRun(browserRunId(runId));
      if (!snapshot) {
        this.holdRun(application);
        return null;
      }
      return this.settleRun(application, snapshot, now, sessionMs, "browser");
    } catch (error) {
      this.deps.log.warn(`Browser run poll failed (${error instanceof Error ? error.name : "error"}).`);
      this.holdRun(application);
      return null;
    }
  }

  private async settleRun(
    application: { id: string; userJid: string; title: string; url: string; runId: string | null; sourceMessageId: string; sourceChatJid: string; attempts: number },
    snapshot: RunSnapshot,
    now: number,
    sessionMs: number,
    provider: "tinyfish" | "browser",
  ): Promise<Reply | null> {
    const outcome = interpretRun(snapshot);
    if (outcome.kind === "pending") {
      const ticket = this.deps.store.applyTicket(application.id);
      const startedAt = ticket?.startedAt ?? 0;
      if (startedAt > 0 && now - startedAt >= sessionMs) {
        const switched = await this.offerFallback(application, now);
        if (switched) {
          this.deps.store.recordApplyOutcome(provider, false, now);
          return switched;
        }
        this.releaseRun(application.id);
        this.deps.store.finishApply(application.id);
        const summary = `The form took too long. ${application.url}`;
        this.deps.store.markApplication(application.id, "failed", summary, now);
        this.deps.store.recordApplyOutcome(provider, false, now);
        return {
          jid: application.userJid,
          text: this.withTries(application.userJid, handoffMessage(application.title, application.url, "The form took too long."), now),
        };
      }
      this.holdRun(application);
      return null;
    }
    this.releaseRun(application.id);
    const blocked = this.blockerReply(application, snapshot, now);
    if (blocked) {
      this.deps.store.finishApply(application.id);
      return blocked;
    }
    if (outcome.status === "failed") {
      const ticket = this.deps.store.applyTicket(application.id);
      if (!ticket?.fallbackUsed) {
        const switched = await this.offerFallback(application, now);
        if (switched) {
          this.deps.store.recordApplyOutcome(provider, false, now);
          return switched;
        }
      }
      if (provider === "tinyfish" && this.deps.decisions) {
        const steered = await this.steerFailure(application, snapshot, outcome.summary, now);
        if (steered) return steered;
      }
    }
    if (outcome.status === "submitted") return this.finishConfirmed(application, snapshot, now, provider);
    this.deps.store.finishApply(application.id);
    if (outcome.status === "failed") this.deps.store.recordApplyOutcome(provider, false, now);
    const reply = this.recordOutcome(application, outcome, now);
    return { ...reply, text: this.withTries(application.userJid, reply.text, now) };
  }

  private async finishConfirmed(
    application: { id: string; userJid: string; title: string; siteName?: string; sourceMessageId: string; sourceChatJid: string },
    snapshot: RunSnapshot,
    now: number,
    provider: "tinyfish" | "browser",
  ): Promise<Reply> {
    const parsed = readApplicationResult(snapshot.result);
    const bytes = await this.loadConfirmationImage(provider, snapshot.runId, parsed.screenshot);
    const textOk = parsed.submitted === true && parsed.confirmation.trim().length > 0;
    const imageOk = Boolean(bytes && isImage(bytes));
    this.deps.store.finishApply(application.id);
    if (!textOk && !imageOk) {
      this.deps.store.markApplication(application.id, "failed", "No confirmation page was detected.", now);
      this.deps.store.recordApplyOutcome(provider, false, now);
      return { jid: application.userJid, text: this.withTries(application.userJid, unconfirmedText(application.title), now) };
    }
    let proofPath = "";
    if (bytes && imageOk) {
      const saved = saveProof(this.deps.config.proofDir, application.id, bytes);
      if (saved) {
        proofPath = saved;
        this.deps.store.saveProof(application.id, saved);
      }
    }
    this.deps.store.noteApplyUse(application.userJid, application.id, now);
    this.deps.store.recordApplyOutcome(provider, true, now);
    const reply = this.recordOutcome(
      application,
      { kind: "done", status: "submitted", summary: parsed.confirmation.trim() || "Submitted." },
      now,
    );
    return {
      ...reply,
      text: this.withTries(application.userJid, reply.text, now),
      ...(proofPath
        ? { imagePath: proofPath, imageCaption: proofCaption({ title: application.title, company: application.siteName ?? "", now }) }
        : {}),
    };
  }

  private async loadConfirmationImage(provider: "tinyfish" | "browser", runId: string, screenshot: string): Promise<Uint8Array | null> {
    try {
      if (provider === "browser" && isBrowserRun(runId)) {
        const bytes = await this.deps.browser?.confirmationImage?.(browserRunId(runId));
        if (bytes && isImage(bytes)) return bytes;
      }
      if (provider === "tinyfish" && runId) {
        const bytes = await this.deps.tinyfish.confirmationImage?.(runId);
        if (bytes && isImage(bytes)) return bytes;
      }
    } catch {
      this.deps.log.warn("Confirmation image failed.");
    }
    return imageFromSource(screenshot, this.deps.fetchImpl ?? fetch);
  }

  private async offerFallback(
    application: { id: string; userJid: string; title: string; url: string },
    now: number,
  ): Promise<Reply | null> {
    const switched = await switchApplyProvider({
      store: this.deps.store,
      now,
      settings: this.applySettings(),
      application,
      vault: this.deps.vault,
      tinyfish: this.deps.tinyfish,
      browser: this.deps.browser ?? null,
    });
    if (!switched) return null;
    const running = this.deps.store.getApplication(application.id);
    if (running) this.holdRun(running);
    return { jid: application.userJid, text: this.withTries(application.userJid, browserFallbackMessage(application.title), now) };
  }

  private blockerReply(
    application: { id: string; userJid: string; title: string; url: string },
    snapshot: RunSnapshot,
    now: number,
  ): Reply | null {
    const kind = submissionBlocker(snapshot);
    if (!kind) return null;
    const summary = `${blockerSentence(kind)} ${application.url}`;
    this.deps.store.markApplication(application.id, "failed", summary, now);
    return {
      jid: application.userJid,
      text: this.withTries(application.userJid, handoffMessage(application.title, application.url, summary), now),
    };
  }

  private recordOutcome(
    application: { id: string; userJid: string; title: string; sourceMessageId: string; sourceChatJid: string },
    outcome: Extract<RunOutcome, { kind: "done" }>,
    now: number,
  ): Reply {
    this.deps.store.markApplication(application.id, outcome.status, outcome.summary, now);
    const sticker = outcome.status === "submitted" ? this.maybeSticker(application.userJid, "submitted") : null;
    return {
      jid: application.userJid,
      text: formatRunOutcome(application, outcome),
      ...(sticker ? { stickerPath: sticker } : {}),
      ...(outcome.status === "submitted" && application.sourceMessageId
        ? {
            reaction: {
              emoji: "✅",
              messageId: application.sourceMessageId,
              chatJid: application.sourceChatJid || application.userJid,
            },
          }
        : {}),
    };
  }

  private async steerFailure(
    application: { id: string; userJid: string; title: string; url: string; attempts: number },
    snapshot: { runId: string; status: string; result?: unknown; errorMessage?: string },
    summary: string,
    now: number,
  ): Promise<Reply | null> {
    const decisions = this.deps.decisions;
    if (!decisions) return null;
    let steer: SteerDecision;
    try {
      steer = await decisions.steerRun({
        runId: snapshot.runId,
        status: snapshot.status,
        result: snapshot.result,
        errorMessage: snapshot.errorMessage ?? summary,
        attempts: application.attempts,
      });
    } catch (error) {
      if (!isDecisionAuthError(error)) this.deps.log.warn("Decision steer used the local application result.");
      return null;
    }
    if (steer.action === "proceed") return null;
    if (steer.action === "retry") {
      const profile = this.deps.store.getProfile(application.userJid);
      if (!profile) {
        this.deps.store.markApplication(application.id, "failed", summary, now);
        return {
          jid: application.userJid,
          text: this.withTries(application.userJid, handoffMessage(application.title, application.url, summary), now),
        };
      }
      this.deps.store.bumpAttempts(application.id);
      try {
        const started = await this.deps.tinyfish.startApplication({
          url: application.url,
          goal: applicationGoal(profile, application, cvDelivery(profile, this.deps.config.cvPublicBase)),
          proxyCountry: this.deps.config.proxyCountry,
        });
        this.deps.store.markApplication(application.id, "running", "Trying the form once more.", now, started.runId);
        const retrying = this.deps.store.getApplication(application.id);
        if (retrying) this.holdRun(retrying);
        return { jid: application.userJid, text: retryMessage(application.title) };
      } catch (error) {
        this.logTinyFish("TinyFish retry failed", error);
        this.deps.store.markApplication(application.id, "failed", summary, now);
        return {
          jid: application.userJid,
          text: this.withTries(application.userJid, handoffMessage(application.title, application.url, summary), now),
        };
      }
    }
    if (steer.action === "handoff") {
      this.deps.store.markApplication(application.id, "failed", summary, now);
      return {
        jid: application.userJid,
        text: this.withTries(application.userJid, handoffMessage(application.title, application.url, summary), now),
      };
    }
    return assertNever(steer.action);
  }

  private async erase(message: InboundMessage, confirm: boolean): Promise<Reply[]> {
    if (message.isGroup) return this.privateRoute(message, DELETE_GROUP);
    if (!confirm) return this.say(message.chatJid, deleteWarning(this.prefix), deletePrompt());
    const existing = this.deps.store.getProfile(message.senderJid);
    const running = this.deps.store.latestByStatus(message.senderJid, "running");
    if (running?.runId) {
      try {
        if (isBrowserRun(running.runId)) await this.deps.browser?.cancelApplication(browserRunId(running.runId));
        else await this.deps.tinyfish.cancelRun(running.runId);
      } catch {
        this.deps.log.warn(`Could not cancel a run before deleting data for ${redactJid(message.senderJid)}`);
      }
      this.deps.store.finishApply(running.id);
    }
    if (existing?.cvToken) this.deps.vault.removeToken(existing.cvToken);
    this.deps.store.deleteStudent(message.senderJid);
    return this.say(message.chatJid, DATA_DELETED);
  }

  private privateRoute(message: InboundMessage, privateText: string, prompt?: ReplyPrompt): Reply[] {
    if (!message.isGroup) return this.say(message.chatJid, privateText, prompt);
    return [
      ...this.say(message.senderJid, privateText, prompt),
      { jid: message.chatJid, text: CHECK_DM },
    ];
  }

  private guard(message: InboundMessage, replies: Reply[]): Reply[] {
    const profile = message.isGroup ? this.deps.store.getProfile(message.senderJid) : null;
    const hosted = profile ? publicCvUrl(this.deps.config.cvPublicBase, profile.cvToken) : null;
    const secrets = profileSecrets(profile, hosted ? [hosted] : []);
    return replies.map((reply) => {
      const text = clip(toWhatsAppMarkdown(reply.text));
      if (!message.isGroup || reply.jid !== message.chatJid) return { ...reply, text };
      const safe = textIfSafe(text, secrets);
      const body = safe === null ? "I kept the details in our private chat." : safe;
      if (safe === null) {
        this.deps.log.error(`Blocked a group reply that included profile data for ${redactJid(message.senderJid)}`);
        return addressGroup(message, { jid: reply.jid, text: body });
      }
      return addressGroup(message, { ...reply, text: body });
    });
  }

  private choiceFor(message: InboundMessage, botJids: readonly string[]): string | null {
    if (isGreeting(message.text)) return null;
    const bare = activatedText(message.text, this.prefix, botJids.map(jidUser));
    return (
      this.choices.resolve(message.chatJid, message.senderJid, bare, this.now()) ??
      this.choices.resolve(message.chatJid, message.senderJid, message.text, this.now())
    );
  }

  private withReaction(message: InboundMessage, replies: Reply[]): Reply[] {
    const emoji = reactionFor(message.text);
    const first = replies[0];
    if (!emoji || !first || first.reaction) return replies;
    return [
      {
        ...first,
        reaction: {
          emoji,
          messageId: message.id,
          ...(message.isGroup ? { participant: message.senderJid } : {}),
        },
      },
      ...replies.slice(1),
    ];
  }

  private repliesToBot(message: InboundMessage, botJids: readonly string[]): boolean {
    const reply = message.replyTo;
    if (!reply) return false;
    if (reply.id && this.sentIds.has(reply.id)) return true;
    if (!reply.senderJid) return false;
    return botJids.some((bot) => sameUser(bot, reply.senderJid));
  }

  private voiceOnly(message: InboundMessage, botJids: readonly string[]): boolean {
    const text = message.text.replace(/\s+/g, " ").trim();
    if (!text) return true;
    let rest = text;
    for (const digits of botJids.map(jidUser)) {
      if (digits) rest = rest.replaceAll(`@${digits}`, " ");
    }
    return rest.trim().length === 0;
  }

  private async hearVoice(
    message: InboundMessage,
    botJids: readonly string[],
  ): Promise<{ message: InboundMessage } | { replies: Reply[] } | null> {
    const addressed = !message.isGroup || isBotMentioned(message.text, message.mentionedJids, botJids) || this.repliesToBot(message, botJids);
    if (!addressed) return null;
    await this.markRead(message);
    const transcribe = this.deps.transcribeVoice;
    if (!transcribe) {
      return { replies: this.say(message.chatJid, "I can't listen to voice notes yet. Type it and I'll take it from there.") };
    }
    try {
      const bytes = await this.deps.downloadDocument(message.id);
      const transcript = await this.withTyping(message.chatJid, () => transcribe(bytes, message.audio?.mimetype || "audio/ogg"));
      if (!transcript?.text) {
        return { replies: this.say(message.chatJid, "I couldn't catch that voice note. Type it and I'll take it from there.") };
      }
      const echo = heardEcho(transcript);
      if (echo) this.pendingVoice = this.say(message.chatJid, echo);
      return { message: { ...message, text: transcript.text, audio: null } };
    } catch {
      return { replies: this.say(message.chatJid, "I couldn't catch that voice note. Type it and I'll take it from there.") };
    }
  }

  private isAddressed(message: InboundMessage, botJids: readonly string[]): boolean {
    if (!message.isGroup) return true;
    const choice = this.choiceFor(message, botJids);
    const decision = decideInbound({
      text: choice ?? message.text,
      isGroup: true,
      mentioned: isBotMentioned(message.text, message.mentionedJids, botJids),
      replyToBot: this.repliesToBot(message, botJids),
      choiceHit: Boolean(choice),
      prefix: this.prefix,
      botDigits: botJids.map(jidUser),
    });
    return decision.action !== "ignore";
  }

  private markRead(message: InboundMessage): Promise<void> {
    return this.deps.presence?.markRead(message) ?? Promise.resolve();
  }

  private withTyping<T>(jid: string, run: () => Promise<T>): Promise<T> {
    const presence = this.deps.presence;
    if (!presence) return run();
    return presence.withTyping(jid, run);
  }

  /** Types for the whole answer, and keeps typing if that answer started a TinyFish run. */
  private inChat<T>(jid: string, run: () => T | Promise<T>): Promise<T> {
    return this.withTyping(jid, async () => {
      try {
        return await run();
      } finally {
        this.ensureRunHolds();
      }
    });
  }

  private ensureRunHolds(): void {
    for (const application of this.deps.store.listByStatus("running", 20)) {
      if (application.runId) this.holdRun(application);
    }
  }

  private holdRun(application: { id: string; userJid: string; sourceChatJid: string }): void {
    if (this.runHolds.has(application.id)) return;
    const jid = application.sourceChatJid || application.userJid;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.runHolds.set(application.id, { release });
    void this.withTyping(jid, () => held);
  }

  private releaseRun(id: string): void {
    const hold = this.runHolds.get(id);
    if (!hold) return;
    this.runHolds.delete(id);
    hold.release();
  }

  private say(jid: string, text: string, prompt?: ReplyPrompt): Reply[] {
    if (!prompt || flattenChoices(prompt).length === 0) return [{ jid, text }];
    return [{ jid, text: withNumbers(text, flattenChoices(prompt)), prompt }];
  }

  private withPrompt(reply: Reply, prompt: ReplyPrompt): Reply {
    if (reply.jid.endsWith("@g.us")) return reply;
    return this.say(reply.jid, reply.text, prompt)[0] ?? reply;
  }

  private notePrompts(senderJid: string, replies: readonly Reply[]): void {
    for (const reply of replies) {
      if (!reply.prompt) continue;
      this.choices.remember(reply.jid, senderJid, flattenChoices(reply.prompt), this.now());
    }
  }

  private withTries(userJid: string, text: string, now = this.now()): string {
    const used = this.deps.store.applyUsesSince(userJid, startOfLagosDay(now));
    return `${text}\n${triesLeftLine(used, this.deps.config.applyDailyPerUser)}`;
  }

  private applySettings(): ApplySessionSettings {
    return {
      sessionMinutes: this.deps.config.applySessionMinutes,
      dailyPerUser: this.deps.config.applyDailyPerUser,
      concurrency: this.deps.config.applyConcurrency,
      proxyCountry: this.deps.config.proxyCountry,
      publicBase: this.deps.config.cvPublicBase,
    };
  }

  private queueInput(now: number) {
    return {
      store: this.deps.store,
      now,
      settings: this.applySettings(),
      vault: this.deps.vault,
      tinyfish: this.deps.tinyfish,
      browser: this.deps.browser ?? null,
    };
  }

  private noteSeen(message: InboundMessage): void {
    this.deps.store.touchChat(message.senderJid, "dm", this.now());
    if (message.isGroup) this.deps.store.touchChat(message.chatJid, "group", this.now());
  }

  private async announce(message: InboundMessage, send: boolean): Promise<Reply[]> {
    if (!this.isOwner(message)) return this.say(message.chatJid, "Only the owner can send announcements.");
    const latest = this.changelogEntry();
    if (!latest) return this.say(message.chatJid, "There's no announcement in the changelog.");
    const body = announcementBody(latest);
    if (!send) return this.say(message.chatJid, `Preview:\n${body}\n\nReply ${this.prefix}announce send to deliver this once.`);
    return this.deliverAnnouncement(latest.version, body, message.chatJid);
  }

  private updates(message: InboundMessage, enabled: boolean): Reply[] {
    this.deps.store.setUpdates(message.senderJid, enabled, this.now());
    const text = enabled
      ? "You'll get a short note when there's something new."
      : "I won't send you update notes. Reply !updates on if you want them again.";
    return this.say(message.chatJid, text);
  }

  private async maybeAnnounceOnDeploy(): Promise<Reply[]> {
    if (!this.deps.config.announceOnDeploy || this.deployAnnounced) return [];
    const latest = this.changelogEntry();
    if (!latest) return [];
    if (this.deps.store.announcementSent(latest.version)) {
      this.deployAnnounced = true;
      return [];
    }
    this.deployAnnounced = true;
    const sent = await this.deliverAnnouncement(latest.version, announcementBody(latest), "");
    return sent.filter((reply) => reply.jid);
  }

  private async deliverAnnouncement(version: string, body: string, ownerJid: string): Promise<Reply[]> {
    if (this.deps.store.announcementSent(version)) {
      return ownerJid ? this.say(ownerJid, `Already sent ${version}.`) : [];
    }
    const { send, skipped } = announcementAudience(this.deps.store.seenChats(), this.now());
    let delivered = 0;
    const replies: Reply[] = [];
    for (const chat of send) {
      const gap = announceGapMs(this.unitRandom());
      await (this.deps.sleep ?? delay)(gap);
      const reply = { jid: chat.jid, text: body };
      if (this.deps.deliverNow) await this.deps.deliverNow([reply]);
      else replies.push(reply);
      delivered += 1;
    }
    this.deps.store.saveAnnouncement(version, this.now(), delivered, skipped);
    this.deps.log.info(`Announcement ${version} delivered=${delivered} skipped=${skipped}`);
    if (ownerJid) replies.push(...this.say(ownerJid, `Sent ${version} to ${delivered} chats. Skipped ${skipped}.`));
    return replies;
  }

  private changelogEntry() {
    try {
      return latestAnnouncement(readFileSync(this.deps.config.changelogPath, "utf8"));
    } catch {
      return null;
    }
  }

  private isOwner(message: InboundMessage): boolean {
    if (this.deps.config.ownerJid && sameUser(message.senderJid, this.deps.config.ownerJid)) return true;
    const digits = phoneDigits(jidUser(message.senderJid));
    return Boolean(this.deps.config.ownerPhone && digits === this.deps.config.ownerPhone);
  }

  private attachMoment(message: InboundMessage, replies: Reply[]): Reply[] {
    if (this.collecting(message) || replies.some((reply) => reply.stickerPath)) return replies;
    const mood = momentMood(message.text);
    if (!mood) return replies;
    const text = replies.map((reply) => reply.text).join("\n");
    if (/didn't catch|hit an error|unavailable/i.test(text)) return replies;
    return this.withSticker(message.chatJid, mood, replies);
  }

  private withSticker(jid: string, mood: StickerMood, replies: Reply[]): Reply[] {
    const sticker = this.maybeSticker(jid, mood);
    const first = replies[0];
    if (!sticker || !first) return replies;
    return [{ ...first, stickerPath: sticker }, ...replies.slice(1)];
  }

  private maybeSticker(jid: string, mood: StickerMood): string | null {
    const pack = this.deps.stickers ?? [];
    if (pack.length === 0) return null;
    const last = this.stickerAt.get(`${jid}:${mood}`) ?? 0;
    if (!stickerDue(last, this.now(), this.unitRandom())) return null;
    const sticker = pickSticker(pack, mood, this.unitRandom());
    if (!sticker) return null;
    this.stickerAt.set(`${jid}:${mood}`, this.now());
    return sticker.path;
  }

  private unitRandom(): number {
    return this.deps.random?.() ?? Math.random();
  }

  private get prefix(): string {
    return this.deps.config.prefix;
  }

  private now(): number {
    return this.deps.clock.now();
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "unknown";
  }
}

function hasCvOnFile(profile: { cvToken: string; cvUrl: string } | null): boolean {
  return Boolean(profile && (profile.cvToken || profile.cvUrl));
}

function submissionBlocker(snapshot: RunSnapshot): "login" | "captcha" | "account" | null {
  const parsed = readApplicationResult(snapshot.result);
  if (parsed.submitted === true) return null;
  return applyBlocker(parsed) ?? applyBlocker({ confirmation: snapshot.errorMessage ?? "", notes: "", screenshot: "" });
}

function fieldsForIntake(intake: ApplyIntake): ApplyIntake["fields"] {
  if (!intake.cvDeclined) return intake.fields;
  return intake.fields.filter((field) => field.key !== "cv");
}

function addressGroup(message: InboundMessage, reply: Reply): Reply {
  const digits = phoneDigits(jidUser(message.senderJid));
  const token = digits ? `@${digits}` : "";
  let text = reply.text;
  if (token && !text.includes(token)) {
    if (reply.previewUrl && text.startsWith(reply.previewUrl)) {
      const body = text.slice(reply.previewUrl.length).replace(/^\n/, "");
      text = `${reply.previewUrl}\n${token}${body ? `\n${body}` : ""}`;
    } else {
      text = `${token} ${text}`;
    }
  }
  const mentions = reply.mentions?.includes(message.senderJid) ? reply.mentions : [message.senderJid, ...(reply.mentions ?? [])];
  return {
    ...reply,
    text,
    mentions,
    quote: reply.quote ?? {
      id: message.id,
      chatJid: message.chatJid,
      senderJid: message.senderJid,
      fromMe: message.fromMe,
      preview: message.text.slice(0, 180),
    },
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function jobsFromUtterance(text: string): JobsCommand {
  const command = parseCommand(`jobs ${text}`);
  if (command.type === "jobs") return command;
  return {
    type: "jobs",
    role: text.slice(0, 120),
    location: "",
    opportunityType: null,
    country: null,
    level: null,
    remoteOnly: false,
    company: "",
    programme: null,
  };
}
