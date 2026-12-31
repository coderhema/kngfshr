import { countryName } from "./opportunities/places.js";
import { readFileSync } from "node:fs";
import { isSkipAnswer, looksLikeAnswerList, type AnswerReader } from "./jobs/missing-answers.js";
import { isOtherOption, LONG_OPTION_LIST, matchOptions, profileOption } from "./jobs/option-match.js";

import { assertNever } from "./assert-never.js";
import type { MorningPicks } from "./picks/morning.js";
import { announcementAudience, announcementBody, announceGapMs, latestAnnouncement } from "./announce/changelog.js";
import { draftIsEmpty, mergeProfile, rememberFields } from "./commands/profile.js";
import { activatedText, commandFingerprint, decideInbound, isApproval, isCancelWord, isExplicitCancel, isExplicitConfirm, parseCommand, parseFieldEdit, parseProfileFields, type Command, type JobsCommand } from "./commands/parse.js";
import type { ChatReply, ChatTurn } from "./chat/converse.js";
import { explicitSubmit, hasSearchIntent, isGreeting, isSensitiveIntent, isVagueOpportunityAsk, routeWithRules, type IntentRoute } from "./chat/intent.js";
import { announcesSearch, asksForSlot, planTurn, planUnderstood, type TurnFacts } from "./chat/turn.js";
import { ChatError, isQuotaChatError, redactChatError } from "./chat/client.js";
import { detectLanguage, type StudentLanguage } from "./chat/language.js";
import { shouldPin, type GeoHit } from "./geo/nominatim.js";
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
import { readSheet, sheetKind, sheetKindFromMagic, sheetKindFromName, rowsWithLinks, type SheetRow } from "./jobs/sheet-apply.js";
import type { BrowserApplyClient } from "./jobs/apply-browsers.js";
import type { AppConfig } from "./config.js";
import { GroupQueue } from "./group-queue.js";
import { isBotMentioned, isBroadcastJid, jidUser, phoneDigits, redactJid, sameUser, SenderKeys } from "./jid.js";
import { classificationReply, type SubmissionLabel } from "./decision/classify.js";
import { isDecisionAuthError } from "./decision/parse.js";
import type { SteerDecision } from "./decision/steer.js";
import { applicationGoal, applyBlocker, blockerSentence, formatRunOutcome, interpretRun, readApplicationResult, skipsSignIn, stepFailureText, type RunOutcome } from "./jobs/apply.js";
import { proofCaption, startOfZonedDay, triesLeftLine, unconfirmedText } from "./jobs/apply-queue.js";
import { applyWallFor, applyWallText, wallKey } from "./jobs/apply-wall.js";
import { beginQueuedApplication, canFillFirst, pumpApplyQueue, switchApplyProvider, type ApplySessionSettings } from "./jobs/apply-session.js";
import { imageFromSource, isImage, saveProof } from "./jobs/proof.js";
import {
  browserFallbackMessage,
  browserRunId,
  heldSessionId,
  isBrowserRun,
  isHeldFill,
  isHeldQuestion,
  isNeedAnswers,
  isSignInReady,
  isSignInWait,
  sessionIdFor,
  signInSessionId,
  storedBrowserRun,
  storedHeldFill,
  storedHeldQuestion,
  storedNeedAnswers,
  storedSignInReady,
  storedSignInWait,
} from "./jobs/browser-apply.js";
import { runStudentSearch, takeProfileTip, type SettledSearch } from "./jobs/student-search.js";
import { linkedInHandoffReason, resolveLinkedInApply } from "./jobs/linkedin-apply.js";
import { canonicalApplyUrl, isApplyUrl, isLinkedInJobUrl, linkPreference } from "./jobs/search.js";
import {
  FUNCTION_OPTIONS,
  advanceSearch,
  hasSavedPreferences,
  type SavedPreferences,
  emptyDraft,
  applyJobsCommand,
  commandFromDraft,
  draftIsSpecific,
  pickOffer,
  applyOffer,
  type SearchDraft,
} from "./jobs/search-draft.js";
import { mergeSearchQuery } from "./jobs/constraints.js";
import { worthReading, type SlotReader } from "./jobs/slot-model.js";
import { SpecBook } from "./jev/book.js";
import { jevOwnsPlan, resultLead, runJevTurn, type JevClient, type JevTurnResult } from "./jev/turn.js";
import { classifyJobUrl, postingLinksFromHtml } from "./pipeline/classify.js";
import { urlsInText } from "./pipeline/x.js";
import {
  acceptsCvReview,
  askOneField,
  answeredField,
  answersFrom,
  applyAnswer,
  applyPreview,
  blockerText,
  CONFIRM_LINE,
  declinesCv,
  enteredLines,
  fieldLabel,
  matchFieldOption,
  missingFields,
  remainingFields,
  wantsToApply,
  type NeededField,
} from "./jobs/form.js";
import { checkJobLink, jobLinkNextStep, jobLinkRequest, needLinkReport, pageCatalog, saveJobPage, stillReadingText, verdictFor } from "./jobs/link.js";
import { applicationFromFast, applicationFromPage, jobPageFromContent, pageFromPartial, readJobPageFast } from "./jobs/page.js";
import { readPostingWithFetch } from "./jobs/read-posting.js";
import {
  APPLY_COOLDOWN,
  CATALOG_MISS,
  RANKING_HINT,
  avoidRepeat,
  noMatchMessage,
  SEARCH_COOLDOWN,
  SEARCH_SLOW,
  STILL_SEARCHING,
  SLOW_DOWN,
  clip,
  APPLY_BY_NUMBER,
  formatJobDetails,
  formatListingMessages,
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
  filterEcho,
  welcomeBack,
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
  formatPreview,
  askMissingOne,
  filledProofText,
  guidedApplyMessage,
  type GuidedReason,
  handoffMessage,
  profileFilledLines,
  screeningQuestion,
  signInMessage,
  signInReminder,
  retryMessage,
  profileInstructions,
  profileSaved,
  profileSummary,
} from "./messages.js";
import {
  REMINDER_GRACE_MS,
  calendarCard,
  eventIntro,
  fireText,
  formatReminderWhen,
  planReminders,
  reminderJobKey,
  reminderList,
} from "./reminders/schedule.js";
import { quotaZoneFor } from "./time/zone.js";
import type { OpportunityRanker } from "./opportunities/types.js";
import { isStartupResult } from "./jobs/yc.js";
import { countryCodeFor } from "./opportunities/places.js";
import { atsOf, recordEvent } from "./report/events.js";
import { applyProfileUpdates, normalizeField, savedLine, type ProfileUpdate } from "./profile/edit.js";
import { factKey, prefillExtras, reusableAnswers } from "./profile/facts.js";
import { fieldSpec, findField, splitFieldValue } from "./profile/fields.js";
import { looksLikeProfileStatement, ruleUpdates, type ProfileReader } from "./profile/statements.js";
import {
  PEOPLE_UNAVAILABLE,
  draftLinkedInNote,
  formatPeople,
  isEngineeringRole,
  lookupPeople,
  noPeopleText,
  parseCached,
  peopleErrorText,
  peopleHint,
  peopleLimitText,
} from "./people/lookup.js";
import type { PeopleExa } from "./people/exa-people.js";
import { actOnOutreach, prepareFounderDraft, replaceDraftBody, type OutreachAction, type OutreachLookups, type OutreachMailer } from "./outreach/flow.js";
import { gmailMailer, outreachEnabled } from "./outreach/mailer.js";
import type { OutreachRepo } from "./outreach/repo.js";
import { tickOutreach } from "./outreach/tick.js";
import { confirmPrompt, deletePrompt, filterPrompt, helpPrompt, offerPrompt, questionPrompt, reminderPrompt, resultsPrompt } from "./prompts.js";
import { PresenceController } from "./presence.js";
import { profileSecrets, textIfSafe } from "./privacy.js";
import { DuplicateFilter, RateLimiter } from "./rate-limit.js";
import type { ApplyIntake, Store } from "./store.js";
import { WebError, explainWebError, type ApplicationForm, type WebTools } from "./web/tools.js";
import type { ApplicationRecord, Clock, InboundMessage, Listing, Logger, Profile, ProfileDraft, Reply, ReplyBind, ReplyPrompt, RunSnapshot } from "./types.js";
import { toWhatsAppMarkdown } from "./whatsapp/format.js";
import { ChoiceBook, flattenChoices, isUnsupportedNotice, withNumbers, type RenderBook } from "./whatsapp/interactive.js";
import { quotedRank, wantsQuotedApply, wantsQuotedDetails } from "./whatsapp/quote.js";
import { reactionFor } from "./whatsapp/react.js";
import { momentMood } from "./stickers/moments.js";
import { pickSticker, stickerDue, type Sticker, type StickerMood } from "./stickers/pack.js";
import { heardEcho, heardLine, LOW_CONFIDENCE, MAX_VOICE_BYTES, MAX_VOICE_SECONDS, UNUSABLE_CONFIDENCE, type Transcript } from "./voice/deepgram.js";
import { extractInviteCode } from "./whatsapp/invites.js";

/** Morning picks look for due students this often. */
const MORNING_CHECK_MS = 5 * 60_000;
/** At most this many picks per check, so a big audience spreads across checks. */
const MORNING_SENDS_PER_RUN = 40;

export interface BotDeps {
  store: Store;
  web: WebTools;
  ranker: OpportunityRanker;
  limiter: RateLimiter;
  clock: Clock;
  config: AppConfig;
  log: Logger;
  acceptInvite: (code: string) => Promise<void>;
  /** One-time link to the student account page, or null when the public origin is unknown. */
  loginLink?: (userJid: string) => Promise<string | null>;
  downloadDocument: (messageId: string) => Promise<Uint8Array>;
  /** Browser sessions fill and read pages. */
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
  /** Structured slot read for a message the parser could not place. Off without a chat model. */
  readSlots?: SlotReader;
  /** Chat-model read of missing-field answers the list parser could not line up. Off without a chat model. */
  readAnswers?: AnswerReader;
  /** Reads plain-language profile edits ("I graduate 2027") when the rules can't. */
  readProfile?: ProfileReader;
  /** Exa search, used for on-demand people lookups ("who's hiring at X"). Absent when EXA_API_KEY is empty. */
  exa?: PeopleExa | null;
  /** Plain HTTP for job pages. Defaults to global fetch. Tests pass a stub so they never touch the network. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Office geocoder. Absent in tests, so a job pin never touches the network. */
  geocode?: (query: string) => Promise<GeoHit | null>;
  /** Founder email. Absent in tests, so a refresh never opens the outreach database. */
  outreach?: { repo: OutreachRepo; contactsPath: string; mailer?: OutreachMailer; lookups?: OutreachLookups };
  /** Chat model. Absent in tests, so free text keeps the local planner. */
  jev?: JevClient;
  /** Chats that could not render a button, list, or poll. Shared with the sender. */
  interactive?: RenderBook;
  presence?: PresenceController;
  /** Daily picks. Absent in tests unless a test passes one, so nothing is searched or sent by default. */
  morning?: MorningPicks | null;
}

interface RunHold {
  release: () => void;
}

const JEV_COOLDOWN_MS = 10 * 60_000;
/** Saved search filters count as a stated preference for this long. */
const SAVED_PREFERENCES_MS = 90 * 24 * 60 * 60_000;

export class KngfshrBot {
  private readonly duplicates = new DuplicateFilter();
  private readonly senders = new SenderKeys();
  /** After HTTP 402 or 429, Jev and the slot reader stay off until this time. */
  private jevPausedUntil = 0;
  /** Fields the filler reported for each held session, for the confirm list. */
  private readonly heldFields = new Map<string, Array<{ label: string; value: string }>>();
  private readonly groups: GroupQueue;
  private readonly choices = new ChoiceBook();
  private botJids: readonly string[] = [];
  private readonly sentIds = new Set<string>();
  private readonly sentOrder: string[] = [];
  private readonly runHolds = new Map<string, RunHold>();
  private readonly signInNudged = new Set<string>();
  private pendingVoice: Reply[] = [];
  /** How often each held question was asked again after the form refused an answer. */
  private readonly heldReasks = new Map<string, number>();
  private voiceOffWarned = false;
  private peopleKeyWarned = false;
  private readonly stickerAt = new Map<string, number>();
  /** Searches still running per student, so "still waiting?" gets an answer. */
  private readonly searching = new Map<string, number>();
  private readonly specs = new SpecBook();
  private deployAnnounced = false;
  private morningRunning = false;
  private morningCheckedAt = 0;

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
      const started = Date.now();
      const body = await this.dispatch(message, botJids);
      const replies = this.guard(message, [...this.pendingVoice, ...body]);
      this.pendingVoice = [];
      this.notePrompts(message.senderJid, replies);
      this.noteTurn(message, replies, Date.now() - started);
      return this.withReaction(message, this.quoteUser(message, replies));
    } catch (error) {
      const detail = error instanceof Error ? redactChatError(`${error.name}: ${error.message}`) : "error";
      this.deps.log.error(`Handler error for ${redactJid(message.senderJid)}: ${detail}`);
      if (!message.fromMe) recordEvent({ type: "turn", student: message.senderJid, source: turnIntent(message.text), outcome: "crash", error: detail.slice(0, 80) });
      return this.withReaction(
        message,
        this.quoteUser(message, this.guard(message, [{ jid: message.chatJid, text: "I hit an error handling that. Try again in a moment." }])),
      );
    }
  }

  /** One anonymized outcome per answered turn: intent, ok or problem, and the bot's own error line (80 chars). */
  private noteTurn(message: InboundMessage, replies: readonly Reply[], ms: number): void {
    if (message.fromMe || replies.length === 0) return;
    const problem = replies.find((reply) => PROBLEM_REPLY.test(reply.text ?? ""));
    recordEvent({
      type: "turn",
      student: message.senderJid,
      source: turnIntent(message.text),
      outcome: problem ? "problem" : "ok",
      error: problem ? (problem.text ?? "").split("\n")[0]!.slice(0, 80) : "",
      ms,
    });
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

  /** Remembers a sent results list or confirmation so a later quote can find it. */
  rememberBound(id: string, chatJid: string, bind: ReplyBind): void {
    this.rememberSent(id);
    this.deps.store.rememberOutbound({
      messageId: id,
      chatJid,
      kind: bind.kind,
      searchId: bind.searchId,
      applicationId: bind.applicationId,
      now: this.now(),
    });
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
      const line = { jid: started.userJid, text: this.withTries(started.userJid, started.text, now) };
      replies.push(...(started.failed ? [line] : this.withSticker(started.userJid, "progress", [line])));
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
      const update =
        isNeedAnswers(application.runId)
          ? null
          : isHeldFill(application.runId) || isHeldQuestion(application.runId)
          ? await this.pollHeld(application, now, sessionMs)
          : isSignInWait(application.runId) || isSignInReady(application.runId)
            ? await this.pollSignIn(application, now, sessionMs)
            : isBrowserRun(application.runId)
              ? await this.pollBrowser(application, now, sessionMs)
              : null;
      if (update) replies.push(update);
    }
    replies.push(...(await this.outreachTick()));
    replies.push(...(await this.maybeAnnounceOnDeploy()));
    replies.push(...this.reminderCardReplies());
    replies.push(...this.dueReminderReplies());
    this.maybeMorningPicks();
    return replies.map((reply) => ({ ...reply, text: clip(toWhatsAppMarkdown(reply.text)), stickerPath: reply.stickerPath }));
  }

  private async dispatch(message: InboundMessage, botJids: readonly string[]): Promise<Reply[]> {
    if (message.fromMe || isBroadcastJid(message.chatJid) || !message.senderJid) return [];
    if (isUnsupportedNotice(message.text)) {
      this.deps.interactive?.block(message.chatJid);
      return [];
    }
    if (message.editedFromId && !this.duplicates.rememberId(message.editedFromId, this.now())) return [];
    if (!this.duplicates.rememberId(message.id, this.now())) return [];
    if (message.timestamp > 0 && this.now() - message.timestamp > this.deps.config.maxMessageAgeMs) return [];
    this.noteSeen(message);
    if (message.document) {
      if (!this.isAddressed(message, botJids)) return this.guardedCv(message);
      await this.markRead(message);
      return this.inChat(message.chatJid, () => this.guardedCv(message));
    }
    let voice: Transcript | null = null;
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
      voice = heard.transcript;
    }

    const quoted = this.quoteCommand(message);
    const choice = quoted ? null : this.choiceFor(message, botJids);
    if (!message.isGroup && !quoted) {
      if (voice) {
        const unsure = this.unsureVoiceDecision(message, voice);
        if (unsure) return unsure;
      }
      // While a form question is open every plain reply is an answer, numbers and "no" included.
      // Only the word cancel (or a ! command) leaves the questions.
      if (this.awaitingIntakeAnswers(message) && !isCancelWord(message.text) && !message.text.trim().startsWith(this.prefix)) {
        await this.markRead(message);
        return this.acceptIntake(message, this.intakeAnswerText(message, choice));
      }
      const screening = this.screeningTurn(message, (choice ?? message.text).trim());
      if (screening) {
        const replies = await screening;
        if (replies) {
          await this.markRead(message);
          // A spoken answer to a form is repeated back so a mishearing is visible before it lands.
          if (voice && this.pendingVoice.length === 0) this.pendingVoice = this.say(message.chatJid, heardLine(voice.text));
          return replies;
        }
      }
    }
    const decision = quoted
      ? { action: "run" as const, command: quoted }
      : decideInbound({
          text: choice ?? message.text,
          isGroup: message.isGroup,
          mentioned: isBotMentioned(message.text, message.mentionedJids, botJids),
          replyToBot: this.repliesToBot(message, botJids),
          choiceHit: Boolean(choice),
          prefix: this.prefix,
          botDigits: botJids.map(jidUser),
        });
    if (decision.action === "ignore") return [];

    const fingerprints = this.textFingerprints(message, decision.command);
    const windowMs = this.deps.config.duplicateWindowMs;
    if (fingerprints.some((key) => this.duplicates.seenText(key, this.now(), windowMs))) return [];
    for (const key of fingerprints) this.duplicates.rememberText(key, this.now(), windowMs);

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
      dedupeKey: fingerprints.join("\n"),
      message,
      run: work,
    });
  }

  private async run(message: InboundMessage, command: Command): Promise<Reply[]> {
    switch (command.type) {
      case "help":
        return this.menu(message);
      case "login": {
        const link = (await this.deps.loginLink?.(message.senderJid)) ?? "";
        return this.say(message.chatJid, link ? `Open this to see your account. It works once and expires in 10 minutes:\n${link}` : "Account links are not available right now.");
      }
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
        return command.searchId
          ? this.applyFromSearch(message, command.searchId, command.rank)
          : this.apply(message, command.rank);
      case "details":
        return this.jobDetails(message, command.searchId, command.rank);
      case "confirm": {
        // A "yes" while the form questions are open is an answer, not a confirm or a search offer.
        if (!command.applicationId && this.awaitingIntakeAnswers(message)) return this.acceptIntake(message, message.text);
        if (!command.applicationId) {
          const widened = this.searchOffer(message);
          if (widened) return this.searchDraft(message, widened);
        }
        return this.confirm(message, command.applicationId);
      }
      case "done":
        return this.doneSignIn(message);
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
      case "morning_picks":
        return this.setMorningPicks(message, command.enabled);
      case "polls":
        return this.setPolls(message, command.enabled);
      case "reminders":
        return this.reminders(message, command.action);
      case "founder":
        return this.founder(message, command.rank, command.company);
      case "people":
        return this.people(message, command.rank, command.company, command.place);
      case "profile_update":
        return this.profileUpdate(message, command.text);
      case "profile_forget":
        return this.profileForget(message, command.field);
      case "people_note":
        return this.peopleNote(message, command.index);
      case "outreach":
        return this.outreach(message, command.action);
      case "unknown":
        return this.freeText(message, command.raw);
      default:
        return assertNever(command);
    }
  }

  /**
   * What this student told us before, so a search does not ask again: saved filters, then the profile's
   * city, country, and remote choice, then the role from their last search. Private chats only.
   */
  private savedPreferences(message: InboundMessage): SavedPreferences | null {
    if (message.isGroup) return null;
    const userJid = message.senderJid;
    const profile = this.deps.store.getProfile(userJid);
    const filters = this.deps.store.getChatFilters(userJid, this.now(), SAVED_PREFERENCES_MS);
    const last = this.deps.store.latestSearch(userJid);
    const code = (filters?.country || profile?.basedCountry || "").trim().toUpperCase();
    const country = /^[A-Z]{2}$/.test(code) ? code : null;
    const city = (filters?.location || profile?.city || "").trim();
    const remote = Boolean(filters?.remote) || profile?.wantsRemote === true;
    const named = country ? countryName(country) : "";
    const saved: SavedPreferences = {
      role: (last?.role || (profile?.targetRoles ?? "").split(/[,;]/)[0] || profile?.field || "").trim(),
      location: city || (remote ? "" : named && named !== country ? named : ""),
      country,
      remote: !city && remote,
      type: filters?.type ?? levelType(profile?.careerLevel ?? ""),
      level: filters?.level ?? null,
    };
    return hasSavedPreferences(saved) ? saved : null;
  }

  /** "yes" takes the first offered next step. A named option takes that one. */
  private searchOffer(message: InboundMessage): SearchDraft | null {
    if (this.collecting(message)) return null;
    if (this.deps.store.peekPending(message.senderJid, this.now()).kind !== "none") return null;
    if (this.deps.store.latestByStatus(message.senderJid, "running")) return null;
    const prior = this.deps.store.getSearchDraft(message.senderJid, this.now());
    const choice = pickOffer(prior, message.text);
    if (!choice) return null;
    return applyOffer(prior, choice, this.now());
  }

  /** Every free-text turn: gather the facts, take the one plan, and give one reply. */
  private async freeText(message: InboundMessage, raw: string): Promise<Reply[]> {
    const word = raw.trim().toLowerCase().replace(/[.!]+$/, "");
    if ((word === "send" || word === "shorter" || word === "edit") && this.deps.outreach?.repo.getDraft(message.senderJid)?.stage === "draft") {
      return this.outreach(message, word);
    }
    const edited = this.outreachEdit(message, raw);
    if (edited) return edited;
    const collecting = this.collecting(message);
    if (!collecting) {
      const captured = await this.captureProfileStatement(message, raw);
      if (captured) return captured;
    }
    const mood = collecting ? null : momentMood(raw);
    const prior = this.deps.store.getSearchDraft(message.senderJid, this.now());
    const language = detectLanguage(raw);
    const facts: TurnFacts = {
      keep: raw.toLowerCase() === "keep",
      collecting,
      bareJobLink: this.bareJobLink(raw),
      jobLink: this.opensJobLink(message, raw),
      forwardedPost: !message.isGroup && message.forwarded && raw.length >= 40,
      blank: !raw.trim(),
      offer: this.searchOffer(message),
      greeting: isGreeting(raw),
      moment: mood === "celebration" || (mood === "interview" && !hasSearchIntent(raw)) ? mood : null,
      slots: advanceSearch(raw, prior, this.now(), language, null, this.savedPreferences(message)),
      searching: (this.searching.get(message.senderJid) ?? 0) > 0,
    };
    let plan = planTurn(facts);
    if (this.deps.jev && !this.chatCooling() && jevOwnsPlan(plan.kind, Boolean(facts.offer))) {
      return this.answerWithJev(message, raw);
    }
    if (plan.kind === "understand" && this.deps.readSlots && !this.chatCooling() && worthReading(raw)) {
      // The parser placed nothing. The model reads this one message, and only validated slots count.
      try {
        const read = await this.deps.readSlots(raw);
        if (read) plan = planTurn({ ...facts, slots: advanceSearch(raw, prior, this.now(), language, read, this.savedPreferences(message)) });
      } catch (error) {
        if (!(error instanceof ChatError)) throw error;
        this.noteChatFailure(error);
      }
    }
    switch (plan.kind) {
      case "keep":
        return this.say(message.chatJid, "Nothing was deleted.");
      case "intake":
        // raw is the parser's one-line copy; the answers need the original line breaks.
        return this.acceptIntake(message, message.text.trim() || raw);
      case "job_link":
        return this.openJobLink(message, raw);
      case "check_post":
        return this.checkPost(message, raw);
      case "blank":
        return this.say(message.chatJid, `I didn't catch that. Send ${this.prefix}help.`);
      case "greet":
        return this.greet(message, raw);
      case "still_searching":
        return this.say(message.chatJid, STILL_SEARCHING);
      case "moment":
        return this.momentReply(message, raw, plan.mood);
      case "search":
        return this.searchDraft(message, plan.draft, true);
      case "ask":
        this.deps.store.saveSearchDraft(message.senderJid, plan.draft, this.now());
        return this.spoken(message, raw, plan.text);
      case "menu":
        this.deps.store.saveSearchDraft(message.senderJid, plan.draft, this.now());
        return this.say(message.chatJid, plan.text, this.functionPrompt());
      case "understand":
        return this.understand(message, raw);
      default:
        return assertNever(plan);
    }
  }

  private async answerWithJev(message: InboundMessage, raw: string): Promise<Reply[]> {
    const jev = this.deps.jev;
    if (!jev || this.chatCooling()) return this.understand(message, raw);
    const profile = this.deps.store.getProfile(message.senderJid);
    const saved = this.deps.store.latestSearch(message.senderJid, this.now());
    try {
      const result = await runJevTurn({
        text: raw,
        userJid: message.senderJid,
        now: this.now(),
        country: profile?.basedCountry || profile?.city || "",
        hasResults: Boolean(saved && saved.listings.length > 0),
        jev,
        book: this.specs,
        search: (request) => this.deps.web.search(request),
        fetchImpl: this.pageFetch(),
        fetchPage: (url) => this.deps.web.fetchPage(url),
        expandBoard: (url) => this.expandBoard(url),
        ...(this.deps.config.xBearerToken ? { xBearerToken: this.deps.config.xBearerToken } : {}),
        log: (line) => this.deps.log.info(line),
        allowSearch: () =>
          this.deps.limiter.check(
            `search:${message.senderJid}`,
            this.deps.config.searchesPerWindow,
            this.deps.config.searchWindowMs,
            this.now(),
          ),
      });
      return this.renderJev(message, raw, result);
    } catch (error) {
      if (!(error instanceof ChatError)) throw error;
      this.noteChatFailure(error);
      return this.understand(message, raw);
    }
  }

  private chatCooling(): boolean {
    return this.now() < this.jevPausedUntil;
  }

  private noteChatFailure(error: ChatError): void {
    const detail = redactChatError(error.message);
    if (isQuotaChatError(error)) {
      this.jevPausedUntil = this.now() + JEV_COOLDOWN_MS;
      this.deps.log.warn(`Chat quota (${detail}). Skipping the model for 10 minutes.`);
      return;
    }
    this.deps.log.warn(`Chat failed (${detail}). Using the local planner.`);
  }

  private textFingerprints(message: InboundMessage, command: Command): string[] {
    const finger = commandFingerprint(command);
    const ids = this.senders.cluster(message.senderJid, message.aliasJid ?? null);
    const keys = ids.length > 0 ? ids : [message.senderJid];
    return keys.map((id) => `${id}|${finger}`);
  }

  private async renderJev(message: InboundMessage, raw: string, result: JevTurnResult): Promise<Reply[]> {
    switch (result.kind) {
      case "ask":
        return this.say(message.chatJid, result.text, result.prompt);
      case "chat":
        return this.chat(message, raw, this.chatRoute(raw), true);
      case "apply":
        if (!result.rank) {
          return this.say(message.chatJid, `Which result? Example: ${this.prefix}apply 1. Nothing is submitted until you reply confirm.`);
        }
        return this.apply(message, result.rank);
      case "confirm":
        return this.confirm(message);
      case "cancel":
        return this.cancel(message);
      case "reminders":
        return this.reminders(message, "list");
      case "page":
        return this.showSavedPage(message, result.start, result.count);
      case "results":
        return this.savePipeline(message, result);
      case "limited":
        return result.warn ? this.say(message.chatJid, SEARCH_COOLDOWN) : [];
      default:
        return assertNever(result);
    }
  }

  private savePipeline(message: InboundMessage, result: Extract<JevTurnResult, { kind: "results" }>): Reply[] {
    const spec = result.spec;
    const draft = emptyDraft(this.now());
    draft.role = spec.titles[0] ?? "";
    draft.company = spec.company ?? "";
    draft.location = spec.locations[0] ?? "";
    draft.remote = spec.workMode === "remote";
    draft.asked = true;
    this.deps.store.saveSearchDraft(message.senderJid, draft, this.now());
    const search = this.deps.store.saveSearch({
      userJid: message.senderJid,
      role: draft.role,
      location: draft.location,
      query: [draft.role, draft.company, draft.location].filter(Boolean).join(" "),
      createdAt: this.now(),
      listings: result.pipeline.listings.map((item) => ({
        title: item.posting.title,
        siteName: item.posting.company,
        url: item.posting.applyUrl,
        snippet: item.posting.evidence,
        place: item.posting.location,
        workplace: item.posting.workMode,
        commitment: item.posting.employmentType,
        summary: item.why,
        postedAt: item.posting.postedAt,
      })),
    });
    const page = search.listings.slice(0, this.specs.shownCount(message.senderJid) || search.listings.length);
    if (page.length === 0) return this.say(message.chatJid, CATALOG_MISS);
    const pages = formatListingMessages(page);
    const lead = resultLead(result.pipeline);
    const first = pages[0];
    if (lead && first) pages[0] = `${lead}\n\n${first}`;
    return this.listingPages(message, pages, false, page);
  }

  private showSavedPage(message: InboundMessage, start: number, count: number): Reply[] {
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    const page = search?.listings.slice(start, start + count) ?? [];
    if (page.length === 0) return this.say(message.chatJid, "That's everything I saved from the last search.");
    return this.listingPages(message, formatListingMessages(page), false, page);
  }

  private async expandBoard(url: string): Promise<string[]> {
    const html = await this.deps.web.fetchPage(url).catch(() => "");
    const fromHtml = postingLinksFromHtml(html, url);
    if (fromHtml.length > 0) return fromHtml;
    const markdown = await this.deps.web.scrapeListings(url).catch(() => "");
    return urlsInText(markdown).filter((item) => classifyJobUrl(item) === "posting").slice(0, 8);
  }

  private chatRoute(text: string): IntentRoute {
    return {
      intent: "chat",
      confidence: 1,
      source: "rules",
      needsLlm: true,
      deleteConfirmed: false,
      submitConfirmed: false,
      applyRank: null,
      language: detectLanguage(text),
    };
  }

  private async understand(message: InboundMessage, text: string): Promise<Reply[]> {
    const route = await this.route(text);
    const understood = planUnderstood(route, {
      isGroup: message.isGroup,
      hasChat: Boolean(this.deps.chat),
      rulesSaidChat: routeWithRules(text, this.deps.config.decision.recommendAt).intent === "chat",
      askAt: this.deps.config.decision.askAt,
    });
    switch (understood.kind) {
      case "private_intent":
      case "intent":
        return this.runIntent(message, text, route);
      case "chat":
        return this.chat(message, text, understood.route);
      case "unknown":
        return this.say(message.chatJid, `I didn't catch that. Send ${this.prefix}help.`);
      default:
        return assertNever(understood);
    }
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

  /** A greeting keeps the remembered search and says so, instead of asking for every slot again. */
  private greet(message: InboundMessage, text: string): Reply[] {
    const language = detectLanguage(text);
    const pending = this.deps.store.peekPending(message.senderJid, this.now());
    if (pending.kind === "ready") {
      const title = pending.application.title || "that job";
      return this.withSticker(
        message.chatJid,
        "greeting",
        this.spoken(message, text, `Hi. Your ${title} application is still waiting. Nothing was submitted. Reply *good* to submit or *cancel*.`),
      );
    }
    const draft = this.deps.store.getSearchDraft(message.senderJid, this.now());
    // A search is only "still yours" when it is newer than the last application the student worked on.
    const lastApp = Math.max(
      0,
      ...(["awaiting_confirm", "running", "submitted", "cancelled", "failed"] as const).map(
        (status) => this.deps.store.latestByStatus(message.senderJid, status)?.updatedAt ?? 0,
      ),
    );
    const reply = draft && draftIsSpecific(draft) && draft.updatedAt >= lastApp
      ? welcomeBack(language, filterEcho(mergeSearchQuery(commandFromDraft(draft), null)))
      : greetingText(language, this.firstMeeting(message.senderJid));
    return this.withSticker(message.chatJid, "greeting", this.spoken(message, text, reply));
  }

  /** The one clarifying question. Once it was asked, the next vague turn searches what is known. */
  private clarify(message: InboundMessage, text: string): Promise<Reply[]> | Reply[] {
    const draft = this.deps.store.getSearchDraft(message.senderJid, this.now()) ?? emptyDraft(this.now());
    if (draft.asked) return this.searchDraft(message, { ...draft, pending: null, offer: null }, true);
    this.deps.store.saveSearchDraft(message.senderJid, { ...draft, asked: true, pending: "role" }, this.now());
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
        if (readApplyAll(text)) return this.applyAll(message);
        if (!route.applyRank) {
          return this.say(message.chatJid, `Which result? Example: ${this.prefix}apply 1. Nothing is submitted until you reply confirm.`);
        }
        return this.apply(message, route.applyRank);
      case "confirm":
        if (!route.submitConfirmed) {
          return this.say(message.chatJid, "Reply confirm in this private chat and I'll submit. Nothing has been sent.");
        }
        if (!isExplicitConfirm(text)) return this.chat(message, text, this.chatRoute(text), true);
        return this.confirm(message);
      case "cancel":
        if (!isExplicitCancel(text)) return this.chat(message, text, this.chatRoute(text), true);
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

  private async chat(message: InboundMessage, text: string, route: IntentRoute, blockSearch = false): Promise<Reply[]> {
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
      quotedText: message.replyTo?.text ?? "",
      quotedFromBot: message.replyTo ? this.repliesToBot(message, this.botJids) : false,
      onLateSearch: (late) => this.followLateSearch(message, late),
      blockSearch,
    };
    const done = route.intent === "search" ? this.startSearching(message.senderJid) : () => {};
    try {
      const result = await this.withTyping(message.chatJid, () => guide.reply(message.senderJid, text, turn)).finally(done);
      if (result.messages && result.messages.length > 0) {
        return this.withSticker(
          message.chatJid,
          "search",
          this.listingPages(message, result.messages, this.consumeProfileTip(message.senderJid)),
        );
      }
      if (route.intent === "search" && !result.searched) return this.runIntent(message, text, route);
      if (result.searched) return this.say(message.chatJid, result.text.trim() || CATALOG_MISS);
      const gated = this.slotGate(message, text, result.text);
      if (gated) return gated;
      return this.chatReplies(message, result, route);
    } catch (error) {
      const name = error instanceof Error ? error.name : "error";
      const detail = error instanceof Error ? error.message : "The chat model did not answer.";
      this.deps.log.warn(`Chat reply failed (${name}): ${detail}`);
      if (route.intent !== "chat") return this.runIntent(message, text, route);
      return this.say(message.chatJid, chatUnavailable(this.prefix));
    }
  }

  /**
   * Model text cannot ask for search slots or announce a search on its own. With a usable remembered
   * search, the search runs. Otherwise the one clarifying question is asked, at most once.
   */
  private slotGate(message: InboundMessage, text: string, spoken: string): Promise<Reply[]> | Reply[] | null {
    const announced = announcesSearch(spoken);
    if (!announced && !asksForSlot(spoken)) return null;
    const draft = this.deps.store.getSearchDraft(message.senderJid, this.now());
    if (draft && draftIsSpecific(draft)) return this.searchDraft(message, { ...draft, pending: null, offer: null }, true);
    return this.clarify(message, text);
  }

  private chatReplies(message: InboundMessage, result: ChatReply, route: IntentRoute): Reply[] {
    const notes = result.privateNotes.filter((note) => note.trim());
    const spoken = result.text.trim();
    const awaiting = this.deps.store.latestByStatus(message.senderJid, "awaiting_confirm");
    const summary = awaiting ? summaryBind(awaiting.id) : undefined;
    if (message.isGroup && (notes.length > 0 || isSensitiveIntent(route.intent))) {
      const dm = [...notes, spoken].filter(Boolean).join("\n\n");
      if (!dm) return this.say(message.chatJid, "Send me that in a private chat.");
      const prompt = awaiting && notes.some((note) => note.includes("Reply confirm")) ? confirmPrompt() : undefined;
      return this.bindWhere(this.privateRoute(message, dm, prompt), message.senderJid, prompt ? summary : undefined);
    }
    const replies: Reply[] = notes.map((note) => {
      const reply = { jid: message.senderJid, text: note };
      if (awaiting && note.includes("Reply confirm")) {
        const prompted = this.withPrompt(reply, confirmPrompt());
        return summary ? { ...prompted, bind: summary } : prompted;
      }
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
    const applyUrl = await this.employerApplyUrl(url, hint.company);
    // Account and captcha walls are caught here, before any paid browser session opens.
    // A learned captcha wall is skipped when a residential proxy is set: the proxy is the fix
    // for the reCAPTCHA that recorded it, so the board deserves a fresh try.
    const wall = applyWallFor(applyUrl, this.learnedWalls());
    if (wall && (wall.kind === "account" || !(process.env.TINYBROWSER_PROXY ?? "").trim())) {
      this.deps.log.info(`Apply wall before fill: ${wall.site} (${wall.kind}).`);
      recordEvent({ type: "apply_failed", student: message.senderJid, source: atsOf(applyUrl), outcome: "wall", error: `Needs ${wall.kind} on ${wall.site}` });
      return this.deliverApply(message, applyWallText(wall, { title: hint.title, company: hint.company, url: applyUrl }));
    }
    const profile = this.deps.store.getProfile(message.senderJid);
    const prior = this.deps.store.getIntake(message.senderJid);
    if (hasCvOnFile(profile)) {
      return this.openForm(message, applyUrl, listingId || prior?.listingId || "", false);
    }
    const prompt = this.deps.store.cvPrompt(message.senderJid);
    if (prompt.declined || prompt.prompted) {
      return this.openForm(message, applyUrl, listingId || prior?.listingId || "", true);
    }
    this.deps.store.markCvPrompt(message.senderJid, { prompted: true });
    this.deps.store.saveIntake({
      userJid: message.senderJid,
      url: applyUrl,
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

  /**
   * Fetch a LinkedIn or aggregator posting for the employer's own apply URL.
   * An ATS link is already the employer board, so it is not opened again.
   */
  private async employerApplyUrl(url: string, company: string): Promise<string> {
    if (isLinkedInJobUrl(url)) {
      const capture = this.deps.browser?.captureApplyUrl?.bind(this.deps.browser);
      const resolved = await resolveLinkedInApply({
        url,
        fetchImpl: this.pageFetch(),
        ...(capture ? { openOffsite: capture, browser: "any" as const } : {}),
      });
      if (!isLinkedInJobUrl(resolved.url) && isApplyUrl(resolved.url)) return resolved.url;
      return url;
    }
    if (linkPreference(url, company) <= 1) return url;
    const fetched = await readPostingWithFetch(this.deps.web, url);
    const next = fetched ? canonicalApplyUrl(fetched.applyUrl) : "";
    if (!next || !isApplyUrl(next)) return url;
    if (linkPreference(next, fetched?.company || company) < linkPreference(url, company)) return next;
    return url;
  }

  /** Boards that walled a fill in the last 30 days. */
  private learnedWalls(): Set<string> {
    try {
      return new Set(this.deps.store.walledApplyUrls(this.now() - 30 * 86_400_000).map(wallKey).filter(Boolean));
    } catch {
      return new Set();
    }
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
    if (fast && (fast.fields.length > 0 || !boardNeedsFields(url))) {
      return this.finishOpenedForm(message, applicationFromFast(fast), listingId, cvDeclined, url);
    }
    const fetched = await readPostingWithFetch(this.deps.web, url);
    if (fetched && !boardNeedsFields(url)) {
      return this.finishOpenedForm(message, applicationFromPage(fetched), listingId, cvDeclined, url);
    }
    this.deps.log.info(`Job link fast path missed host=${hostOf(url)}`);
    let form: ApplicationForm;
    try {
      form = await this.deps.web.inspectApplication(url, {
        onStillReading: (update) => this.noteStillReading(message, url, update.partial),
      });
    } catch (error) {
      this.logWeb("WebTools inspect failed", error);
      const backup = await this.readWithBrowser(url);
      if (backup) return this.finishOpenedForm(message, backup, listingId, cvDeclined, url);
      if (fetched) return this.finishOpenedForm(message, applicationFromPage(fetched), listingId, cvDeclined, url);
      if (fast) return this.finishOpenedForm(message, applicationFromFast(fast), listingId, cvDeclined, url);
      if (error instanceof WebError && error.code === "TIMEOUT") {
        const partial = pageFromPartial(error.partial, url);
        if (partial) saveJobPage(this.deps.store, message.senderJid, partial, this.now());
        return this.deliverApply(message, jobLinkNextStep(url, partial));
      }
      return this.deliverApply(message, explainWebError(error));
    }
    return this.finishOpenedForm(message, form, listingId, cvDeclined, url);
  }

  /** A WebTools browser session is the backup when a posting is too slow for the fast read and the agent. */
  private async readWithBrowser(url: string): Promise<ApplicationForm | null> {
    try {
      const html = await this.deps.browser?.readPage?.(url);
      if (!html) return null;
      const page = jobPageFromContent(html, url);
      return page ? applicationFromPage(page) : null;
    } catch {
      this.deps.log.warn("Browser page read failed.");
      return null;
    }
  }

  private async noteStillReading(message: InboundMessage, url: string, partial: unknown): Promise<void> {
    const page = pageFromPartial(partial, url);
    if (page) saveJobPage(this.deps.store, message.senderJid, page, this.now());
    await this.deps.deliverNow?.(this.deliverApply(message, stillReadingText(url, page)));
  }

  private async finishOpenedForm(
    message: InboundMessage,
    form: ApplicationForm,
    listingId: string,
    cvDeclined: boolean,
    url: string,
  ): Promise<Reply[]> {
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
      // Reusable answers from earlier forms and the profile. Still shown for approval before anything is sent.
      extras: message.isGroup ? {} : prefillExtras(fields, profile, this.deps.store.facts(message.senderJid)),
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

  /** A poll choice counts only when it is one of the open question's own options. */
  private intakeAnswerText(message: InboundMessage, choice: string | null): string {
    if (!choice) return message.text;
    const intake = this.deps.store.getIntake(message.senderJid);
    if (!intake) return message.text;
    const current = missingFields(this.deps.store.getProfile(message.senderJid), fieldsForIntake(intake), intake.extras)[0];
    return current?.options?.includes(choice) ? choice : message.text;
  }

  /** The apply intake is waiting on form questions the profile can't answer. */
  private awaitingIntakeAnswers(message: InboundMessage): boolean {
    if (message.isGroup) return false;
    const intake = this.deps.store.getIntake(message.senderJid);
    if (!intake || intake.stage !== "fields") return false;
    const profile = this.deps.store.getProfile(message.senderJid);
    return missingFields(profile, fieldsForIntake(intake), intake.extras).length > 0;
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
    const job = { title: intake.title, company: intake.company, eligibilityNote: intake.eligibilityNote };
    if (missing.length === 0) {
      const search = this.deps.store.latestSearch(message.senderJid, this.now());
      return this.advanceIntake(message, intake, intake.listingId || search?.listings[0]?.id || "");
    }
    // A greeting while a question is open is not an answer. Ask the same question again.
    if (isGreeting(text.trim())) return this.askIntake(message, "", missing, job, false);
    const read = readFieldReply(text, missing);
    if ("reask" in read) return this.askIntake(message, read.reask, missing, job, false, read.choices);
    const answered = read.answered;
    const remembered = rememberFields(profile, answered.draft);
    const extras = { ...intake.extras, ...answered.extras };
    this.deps.store.saveProfile(
      {
        userJid: message.senderJid,
        ...remembered.value,
        experience: profile?.experience ?? "",
        cvToken: profile?.cvToken ?? "",
        cvFileName: profile?.cvFileName ?? "",
        cvMime: profile?.cvMime ?? "",
        links: profile?.links ?? "",
        updatedAt: this.now(),
      },
      "form",
    );
    this.rememberFormAnswers(message.senderJid, answered.extras);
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
      const lead = still.length === missing.length && !problem ? `${NO_ANSWER_READ}\n\n` : "";
      return this.askIntake(message, `${lead}${problem}`, still, job, false);
    }
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    const listingId = intake.listingId || search?.listings[0]?.id || "";
    return this.advanceIntake(message, nextIntake, listingId);
  }

  private async continueIntake(message: InboundMessage): Promise<Reply[] | null> {
    const intake = this.deps.store.getIntake(message.senderJid);
    if (!intake || intake.stage !== "fields") return null;
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    return this.advanceIntake(message, intake, intake.listingId || search?.listings[0]?.id || "");
  }

  private async advanceIntake(message: InboundMessage, intake: ApplyIntake, listingId: string): Promise<Reply[]> {
    const profile = this.deps.store.getProfile(message.senderJid);
    const asked = fieldsForIntake(intake);
    const missing = missingFields(profile, asked, intake.extras);
    if (missing.length > 0 || !profile) {
      this.deps.store.saveIntake(intake);
      return this.askIntake(
        message,
        "",
        missing.length > 0 ? missing : asked,
        { title: intake.title, company: intake.company, eligibilityNote: intake.eligibilityNote },
        true,
      );
    }
    if (isLinkedInJobUrl(intake.url)) return this.linkedInGuide(message, intake, profile);
    if (!listingId) return this.deliverApply(message, "I couldn't save that job. Send the link again.");
    this.deps.store.saveIntake(intake);
    const application = this.deps.store.createPendingApplication({
      userJid: message.senderJid,
      listingId,
      now: this.now(),
      expiresAt: this.now() + this.deps.config.confirmTtlMs,
    });
    if (!message.isGroup && canFillFirst(this.deps.browser ?? null)) {
      return this.startFillFirst(message, application, profile, intake);
    }
    const preview = applyPreview({
      title: intake.title || application.title,
      company: intake.company || application.siteName,
      url: intake.url || application.url,
      eligibilityNote: intake.eligibilityNote,
      lines: enteredLines(profile, asked, intake.extras),
      reference: application.id.slice(0, 8),
    });
    const brief = this.deps.store.listingBrief(listingId);
    this.scheduleSavedJob(message.senderJid, {
      title: brief?.title || intake.title || application.title,
      company: brief?.siteName || intake.company || application.siteName,
      url: brief?.url || intake.url || application.url,
      place: brief?.place || intake.location,
      deadlineText: brief?.deadline || "",
      appliedAt: null,
    });
    const replies = this.deliverApply(
      message,
      preview,
      confirmPrompt(),
      summaryBind(application.id),
    );
    const pinTarget = message.isGroup ? message.senderJid : message.chatJid;
    const pin = await this.locationReply(pinTarget, message.senderJid, {
      title: brief?.title || intake.title || application.title,
      siteName: brief?.siteName || intake.company || application.siteName,
      url: brief?.url || intake.url || application.url,
      place: brief?.place || intake.location,
      workplace: brief?.workplace || "",
    });
    return [...replies, ...(pin ? [pin] : []), ...this.reminderCardReplies(message.senderJid)];
  }

  /**
   * Fill-first: fill the whole form now without submitting. The student checks a screenshot
   * and the field list, and only their ok submits from that same session.
   */
  private async startFillFirst(
    message: InboundMessage,
    application: ApplicationRecord,
    profile: Profile,
    intake: ApplyIntake,
  ): Promise<Reply[]> {
    this.deps.store.takePending(message.senderJid, this.now());
    this.deps.store.setApplicationSource(application.id, message.id, message.chatJid);
    const result = await beginQueuedApplication({
      store: this.deps.store,
      now: this.now(),
      settings: this.applySettings(),
      application,
      profile,
      extras: intake.extras ?? {},
      uploadField: intake.fields.some((field) => field.key === "cv"),
      fillFirst: "await",
      vault: this.deps.vault,
      browser: this.deps.browser ?? null,
    });
    this.deps.store.clearIntake(message.senderJid);
    if (result.kind === "started" || result.kind === "queued") {
      if (result.kind === "started") {
        const running = this.deps.store.getApplication(application.id);
        if (running?.runId) this.holdRun(running);
      }
      const title = intake.title || application.title;
      const lead = `Filling the ${title} form now. Nothing is submitted. I'll send a screenshot of the filled form and every answer for you to check.`;
      return this.deliverApply(message, result.kind === "queued" ? `${lead}
${result.text}` : lead);
    }
    return this.deliverApply(message, result.text);
  }

  /** Easy Apply opens a live sign-in page. The student signs in. The password is never stored. */
  private async linkedInGuide(message: InboundMessage, intake: ApplyIntake, profile: Profile): Promise<Reply[]> {
    const opened = await this.openLiveSignIn(intake.url);
    if (opened) {
      const savedId = intake.listingId || this.deps.store.latestSearch(message.senderJid, this.now())?.listings[0]?.id || "";
      if (savedId) {
        const application = this.deps.store.createPendingApplication({
          userJid: message.senderJid,
          listingId: savedId,
          now: this.now(),
          expiresAt: this.now() + this.deps.config.confirmTtlMs,
        });
        this.deps.store.enqueueApply(application.id, message.senderJid, this.now(), intake.extras, false);
        this.deps.store.markApplyStarted(application.id, "browser", this.now(), true);
        this.deps.store.markApplication(application.id, "running", "Waiting for you to sign in.", this.now(), storedSignInWait(opened.sessionId));
        this.holdRun(application);
        this.deps.store.clearIntake(message.senderJid);
        return this.deliverApply(message, signInMessage(intake.title || application.title, opened.liveUrl));
      }
    }
    this.deps.store.clearIntake(message.senderJid);
    const file = profile.cvToken ? this.deps.vault.fileFor(profile.cvToken) : null;
    const reason = await linkedInHandoffReason(intake.url, this.pageFetch());
    const text = this.withTries(
      message.senderJid,
      guidedApplyMessage(intake.title || "this job", intake.url, profile, intake.extras, Boolean(file), reason),
    );
    const replies = this.deliverApply(message, text);
    const first = replies[0];
    if (!file || !first || first.jid.endsWith("@g.us")) return replies;
    return [
      {
        ...first,
        documentPath: file.path,
        documentName: profile.cvFileName || "cv.pdf",
        documentMime: file.mime,
      },
      ...replies.slice(1),
    ];
  }

  /** The field list as text, then one poll per choice question (exact form options) so a tap answers it. */
  /**
   * Asks only the first open form question. A choice question carries a poll with the form's
   * real options; a text question is just the question. The next one goes out after an answer.
   */
  private async askIntake(
    message: InboundMessage,
    lead: string,
    fields: readonly NeededField[],
    job: { title: string; company: string; eligibilityNote: string },
    opening: boolean,
    /** A poll of just these options (matches from a long list). Null sends no poll. */
    choices?: string[] | null,
  ): Promise<Reply[]> {
    // A long list (country codes) is filled from the saved profile when exactly one option fits.
    const notes: string[] = [];
    let open = [...fields];
    if (choices === undefined) {
      const intake = this.deps.store.getIntake(message.senderJid);
      const profile = this.deps.store.getProfile(message.senderJid);
      while (intake && open[0] && open[0].key === "other" && (open[0].options?.length ?? 0) > LONG_OPTION_LIST) {
        const picked = profileOption(open[0].label, open[0].options ?? [], profile);
        if (!picked) break;
        intake.extras = { ...intake.extras, [open[0].label]: picked };
        notes.push(`${open[0].label}: ${picked} (from your profile).`);
        open = open.slice(1);
      }
      if (intake && notes.length > 0) {
        this.deps.store.saveIntake(intake);
        if (open.length === 0) {
          const search = this.deps.store.latestSearch(message.senderJid, this.now());
          const next = await this.advanceIntake(message, intake, intake.listingId || search?.listings[0]?.id || "");
          return [...this.deliverApply(message, notes.join("\n")), ...next];
        }
      }
    }
    const field = open[0];
    if (!field) return this.deliverApply(message, lead.trim() || "Paste the job link and I'll open the form.");
    const filledNote = notes.length > 0 ? `${notes.join("\n")}\n\n` : "";
    const text = `${filledNote}${lead}${askOneField(job, field, open.length, job.eligibilityNote, opening)}`;
    const options = field.options ?? [];
    const shown = choices === undefined ? (options.length <= LONG_OPTION_LIST ? options : []) : choices === null ? [] : [...choices, "Other"];
    const prompt = shown.length >= 2 ? questionPrompt(fieldLabel(field), shown, { multi: field.multi === true && choices === undefined }) : undefined;
    return this.deliverApply(message, text, prompt);
  }

  private deliverApply(message: InboundMessage, text: string, prompt?: ReplyPrompt, bind?: ReplyBind): Reply[] {
    const replies = this.privateRoute(message, text, prompt);
    const target = message.isGroup ? message.senderJid : message.chatJid;
    return this.bindWhere(replies, target, bind);
  }

  private async prepareLink(message: InboundMessage, text: string): Promise<string | undefined> {
    if (!this.linkAllowed(message)) return undefined;
    const request = jobLinkRequest(text);
    if (!request) return undefined;
    if (!request.url) return needLinkReport();
    return this.withTyping(message.chatJid, () =>
      checkJobLink({
        web: this.deps.web,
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

  private logWeb(where: string, error: unknown): void {
    if (!(error instanceof WebError)) {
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

  private reminders(message: InboundMessage, action: "list" | "off" | "done" | "later"): Reply[] {
    switch (action) {
      case "list":
        return this.privateRoute(message, reminderList(this.deps.store.listReminders(message.senderJid), this.prefix));
      case "off": {
        const count = this.deps.store.cancelReminders(message.senderJid);
        const text = count > 0 ? `Cancelled ${count} reminder${count === 1 ? "" : "s"}.` : "No reminders were waiting.";
        return this.privateRoute(message, text);
      }
      case "done":
        return this.privateRoute(message, "Marked done.");
      case "later": {
        const snoozed = this.deps.store.snoozeLatest(message.senderJid, this.now(), this.zoneFor(message.senderJid));
        if (!snoozed) return this.privateRoute(message, "Nothing to snooze.");
        const when = formatReminderWhen(snoozed.fireAt, snoozed.timeZone);
        return [...this.privateRoute(message, `I'll remind you again ${when}.`), ...this.reminderCardReplies(message.senderJid)];
      }
      default:
        return assertNever(action);
    }
  }

  private setPolls(message: InboundMessage, enabled: boolean): Reply[] {
    this.deps.store.setChatPolls(message.chatJid, enabled, this.now());
    if (!enabled) return this.say(message.chatJid, "Polls are off in this chat. Reply with a number.");
    if (!this.deps.config.polls) {
      return this.say(message.chatJid, "Polls stay off while POLLS is off. Reply with a number.");
    }
    return this.say(message.chatJid, "Polls are on in this chat. You can still reply with a number.");
  }

  private functionPrompt(): ReplyPrompt {
    return {
      kind: "list",
      allowPoll: true,
      title: "Function",
      buttonText: "Functions",
      footer: "Reply with a number.",
      sections: [
        {
          title: "Functions",
          choices: FUNCTION_OPTIONS.map((option) => ({ id: option.role, label: option.label })),
        },
      ],
    };
  }

  private async jobs(message: InboundMessage, command: JobsCommand): Promise<Reply[]> {
    const draft = applyJobsCommand(this.deps.store.getSearchDraft(message.senderJid, this.now()), command, this.now());
    return this.searchDraft(message, draft, true);
  }

  private async searchDraft(message: InboundMessage, draft: SearchDraft, offerFilters = false): Promise<Reply[]> {
    const done = this.startSearching(message.senderJid);
    const outcome = await this.withTyping(message.chatJid, () =>
      runStudentSearch({
        store: this.deps.store,
        ranker: this.deps.ranker,
        web: this.deps.web,
        limiter: this.deps.limiter,
        config: this.deps.config,
        userJid: message.senderJid,
        draft,
        now: this.now(),
        log: this.deps.log,
        fetchImpl: this.pageFetch(),
        openOffsite: (url) => this.deps.browser?.captureApplyUrl?.(url) ?? Promise.resolve(null),
      }),
    ).catch((error: unknown) => {
      done();
      throw error;
    });
    if (outcome.kind === "slow") {
      this.followLateSearch(message, outcome.late, done);
      return this.say(message.chatJid, SEARCH_SLOW);
    }
    done();
    switch (outcome.kind) {
      case "blank":
        return offerFilters
          ? this.say(message.chatJid, jobsUsage(this.prefix), filterPrompt())
          : this.say(message.chatJid, noMatchMessage(outcome.query));
      case "too_long":
        return this.say(message.chatJid, "Keep the role under 120 characters and the location under 80.");
      case "limited":
        return this.say(message.chatJid, SEARCH_COOLDOWN);
      case "miss":
        return this.say(message.chatJid, outcome.text, offerPrompt(outcome.options));
      case "found":
        return this.withSticker(message.chatJid, "search", this.listingPages(message, outcome.pages, this.consumeProfileTip(message.senderJid)));
      default:
        return assertNever(outcome);
    }
  }

  /** Marks a search as running. The returned function ends it, once. */
  private startSearching(userJid: string): () => void {
    this.searching.set(userJid, (this.searching.get(userJid) ?? 0) + 1);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const left = (this.searching.get(userJid) ?? 1) - 1;
      if (left > 0) this.searching.set(userJid, left);
      else this.searching.delete(userJid);
    };
  }

  private followLateSearch(message: InboundMessage, late: Promise<SettledSearch>, done: () => void = this.startSearching(message.senderJid)): void {
    void late
      .finally(done)
      .then(async (outcome) => {
        switch (outcome.kind) {
          case "miss":
            return this.deps.deliverNow?.(this.say(message.chatJid, outcome.text, offerPrompt(outcome.options)));
          case "found":
            return this.deps.deliverNow?.(this.listingPages(message, outcome.pages, false));
          default:
            return assertNever(outcome);
        }
      })
      .catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : "failed";
        this.deps.log.error(`Late search delivery failed: ${detail.slice(0, 200)}`);
      });
  }

  private results(message: InboundMessage): Reply[] {
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    if (!search || search.listings.length === 0) return this.say(message.chatJid, jobsUsage(this.prefix), filterPrompt());
    return this.listingPages(message, formatListingMessages(search.listings), false);
  }

  private consumeProfileTip(userJid: string): boolean {
    return takeProfileTip(this.deps.store, userJid, this.now());
  }

  /** Sends the code-rendered list. The last page carries every apply number. */
  private listingPages(message: InboundMessage, pages: readonly string[], hint = false, promptListings?: readonly Listing[]): Reply[] {
    const ready = pages.map((page) => page);
    if (ready.length === 0) return this.say(message.chatJid, CATALOG_MISS);
    if (hint) {
      const last = ready.length - 1;
      const page = ready[last];
      if (page?.endsWith(APPLY_BY_NUMBER) && !page.includes(RANKING_HINT)) {
        ready[last] = `${page.slice(0, -APPLY_BY_NUMBER.length).trimEnd()}\n\n${RANKING_HINT}\n\n${APPLY_BY_NUMBER}`;
        this.deps.store.appendChat(message.senderJid, message.text.trim().slice(0, 200), RANKING_HINT, this.now());
      }
    }
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    const promptRows = promptListings ?? search?.listings ?? [];
    if ((this.deps.config.contextDevApiKey || this.deps.exa) && promptRows.length > 0) {
      const last = ready.length - 1;
      const page = ready[last];
      const hint = peopleHint(promptRows[0]?.rank ?? 1);
      if (page?.endsWith(APPLY_BY_NUMBER) && !page.includes(hint)) {
        ready[last] = `${page.slice(0, -APPLY_BY_NUMBER.length).trimEnd()}\n\n${hint}\n\n${APPLY_BY_NUMBER}`;
      }
    }
    const founders = promptRows.filter((listing) => isStartupResult(listing)).slice(0, 3);
    const prompt = promptRows.length > 0 ? resultsPrompt(promptRows, founders) : undefined;
    const listed = ready.map((text, index) => {
      if (index === ready.length - 1 && prompt) return this.say(message.chatJid, text, prompt)[0] ?? { jid: message.chatJid, text };
      return { jid: message.chatJid, text };
    });
    const preview = firstHttpUrl(listed[0]?.text ?? "");
    if (preview && listed[0]) listed[0] = { ...listed[0], previewUrl: preview };
    const bind: ReplyBind | undefined = search ? { kind: "results", searchId: search.id, applicationId: "" } : undefined;
    return this.bindWhere(listed, message.chatJid, bind);
  }

  private showProfile(message: InboundMessage): Reply[] {
    const profile = this.deps.store.getProfile(message.senderJid);
    if (!profile) {
      return this.privateRoute(
        message,
        profileInstructions(this.prefix),
      );
    }
    return this.privateRoute(message, profileSummary(profile, this.deps.store.facts(message.senderJid)));
  }

  private async setProfile(message: InboundMessage, fields: ProfileDraft): Promise<Reply[]> {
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
    const next = await this.continueIntake(message);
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

  /** "Apply to all": work through the spreadsheet's listings one at a time, in rank order. */
  private async applyAll(message: InboundMessage): Promise<Reply[]> {
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    if (!search || search.listings.length === 0) {
      return this.say(message.chatJid, "I don't have a spreadsheet list yet. Send the .xlsx or .csv file and I'll build one.");
    }
    const applied = this.deps.store.appliedListingRanks(search.id);
    const next = search.listings.find((listing) => !applied.has(listing.rank));
    if (!next) {
      const left = search.listings.filter((listing) => !applied.has(listing.rank)).length;
      return this.say(
        message.chatJid,
        left === 0
          ? `All ${search.listings.length} jobs from that spreadsheet are done. Send another sheet to keep going.`
          : "I couldn't find the next job to start. Send the spreadsheet again.",
      );
    }
    // One at a time: if something is already in flight, don't open a second session.
    const active = this.deps.store.activeListingApplication(search.id, next.rank);
    if (active) {
      return this.say(message.chatJid, `An application for ${next.title || "that job"} is already in progress. Finish or cancel it first.`);
    }
    return this.beginApplication(message, next.url, next.id, { title: next.title, company: next.siteName });
  }

  private async applyFromSearch(message: InboundMessage, searchId: string, rank: number): Promise<Reply[]> {
    const search = this.deps.store.searchById(searchId, this.now());
    if (!search || search.listings.length === 0) {
      return this.say(message.chatJid, `That list expired. Send ${this.prefix}jobs again.`);
    }
    if (!rank) {
      return this.say(
        message.chatJid,
        "Which number on that list? Reply with the number, like 2. Nothing is submitted until you confirm.",
      );
    }
    const listing = search.listings.find((item) => item.rank === rank);
    if (!listing) return this.say(message.chatJid, `I don't have a result numbered ${rank} on that list.`);
    return this.beginApplication(message, listing.url, listing.id, { title: listing.title, company: listing.siteName });
  }

  private async jobDetails(message: InboundMessage, searchId: string, rank: number): Promise<Reply[]> {
    const search = this.deps.store.searchById(searchId, this.now());
    if (!search || search.listings.length === 0) {
      return this.say(message.chatJid, `That list expired. Send ${this.prefix}jobs again.`);
    }
    if (!rank) {
      return this.say(message.chatJid, "Which job on that list? Reply more details and the number, like more details 2.");
    }
    const listing = search.listings.find((item) => item.rank === rank);
    if (!listing) return this.say(message.chatJid, `I don't have a result numbered ${rank} on that list.`);
    this.scheduleSavedJob(message.senderJid, {
      title: listing.title,
      company: listing.siteName,
      url: listing.url,
      place: listing.place,
      deadlineText: listing.deadline,
      appliedAt: null,
    });
    const cards = this.reminderCardReplies(message.senderJid);
    let text = formatJobDetails(listing);
    if (message.isGroup && cards.length > 0) text = `${text}\nI sent a calendar card in our private chat.`;
    const replies = this.say(message.chatJid, text);
    const pin = await this.locationReply(message.chatJid, message.senderJid, listing);
    return [...replies, ...(pin ? [pin] : []), ...cards];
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

  private async confirm(message: InboundMessage, applicationId?: string): Promise<Reply[]> {
    if (message.isGroup) {
      return this.privateRoute(message, "Reply confirm in this private chat. I won't submit from the group, and nothing was sent.");
    }
    let pendingUser = message.senderJid;
    if (applicationId) {
      const held = await this.quotedConfirm(message, applicationId);
      if (held !== "ready") return held;
      pendingUser = this.deps.store.getApplication(applicationId)?.userJid || message.senderJid;
    } else {
      const signing = this.deps.store.latestByStatus(message.senderJid, "running");
      if (signing?.runId && isSignInWait(signing.runId)) {
        return this.say(message.chatJid, "Sign in on that link first, then reply done. Nothing was submitted.");
      }
      if (signing && isSignInReady(signing.runId)) return this.submitSignIn(message, signing);
      if (signing?.runId && isHeldFill(signing.runId)) return this.submitHeldFill(message, signing);
      if (signing?.runId && isHeldQuestion(signing.runId)) {
        return this.say(message.chatJid, "Answer the question I just asked first. Nothing was submitted.");
      }
    }
    const pending = this.deps.store.takePending(pendingUser, this.now());
    if (pending.kind === "none") {
      return this.say(message.chatJid, `Nothing is waiting for confirm. Use ${this.prefix}apply <number> first.`);
    }
    if (pending.kind === "expired") return this.say(message.chatJid, "That preview expired. Nothing was submitted.");
    const profile = this.deps.store.getProfile(pending.application.userJid);
    if (!profile) {
      this.deps.store.markApplication(pending.application.id, "failed", "Profile was missing.", this.now());
      return this.say(message.chatJid, profileInstructions(this.prefix));
    }
    const application = pending.application;
    const intake = this.deps.store.getIntake(message.senderJid);
    const asked = intake ? fieldsForIntake(intake) : [];
    const missing = intake ? missingFields(profile, asked, intake.extras) : [];
    if (intake && missing.length > 0) {
      this.deps.store.saveIntake(intake);
      return this.askIntake(
        message,
        "",
        missing,
        { title: intake.title || application.title, company: intake.company || application.siteName, eligibilityNote: intake.eligibilityNote },
        true,
      );
    }
    this.deps.store.setApplicationSource(application.id, message.id, message.chatJid);
    recordEvent({ type: "apply_approved", student: application.userJid, source: atsOf(application.url) });
    const result = await beginQueuedApplication({
      store: this.deps.store,
      now: this.now(),
      settings: this.applySettings(),
      application,
      profile,
      extras: intake?.extras ?? {},
      uploadField: Boolean(intake?.fields.some((field) => field.key === "cv")),
      vault: this.deps.vault,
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
    if (running?.runId && (isHeldFill(running.runId) || isHeldQuestion(running.runId))) {
      const sessionId = heldSessionId(running.runId);
      return this.finishCancelled(message, running, "Cancelled. Nothing was submitted.", async () => {
        await this.deps.browser?.cancelApplication(sessionId);
        await this.deps.browser?.closeSignIn?.(sessionId);
      });
    }
    if (running?.runId && (isSignInWait(running.runId) || isSignInReady(running.runId))) {
      const sessionId = signInSessionId(running.runId);
      return this.finishCancelled(message, running, "Cancelled. Nothing was submitted.", async () => {
        await this.deps.browser?.closeSignIn?.(sessionId);
      });
    }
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
        const sessionId = browserRunId(running.runId);
        return this.finishCancelled(message, running, "I stopped that submission.", async () => {
          await this.deps.browser?.cancelApplication(sessionId);
        });
      }
      if (isNeedAnswers(running.runId)) {
        return this.finishCancelled(message, running, "Cancelled. Nothing was submitted.", async () => {});
      }
    }
    const intake = this.deps.store.getIntake(message.senderJid);
    if (intake && (intake.stage === "need_cv" || intake.stage === "cv_review" || intake.stage === "fields")) {
      this.deps.store.clearIntake(message.senderJid);
      return this.say(message.chatJid, "Cancelled. Nothing was submitted.");
    }
    const dropped = this.dropOutreach(message.senderJid);
    if (dropped) return this.privateRoute(message, dropped);
    return this.say(message.chatJid, "Nothing is waiting to be cancelled.");
  }

  /** Reusable form answers (not essays, consents, or secrets) go on the profile for the next form. */
  private rememberFormAnswers(userJid: string, extras: Readonly<Record<string, string>>): void {
    for (const kept of reusableAnswers(extras)) {
      if (kept.target.kind === "fact") {
        this.deps.store.saveFact(userJid, { key: kept.target.key, label: kept.target.label, value: kept.value }, "form", this.now());
        continue;
      }
      const normalized = normalizeField(kept.target.key, kept.value);
      if (normalized.ok) this.deps.store.setProfileField(userJid, fieldSpec(kept.target.key), normalized.value, "form", this.now());
    }
  }

  /** CV links land in one text field; keep LinkedIn, GitHub, and portfolio in their own. Fills only empty ones. */
  private splitCvLinks(userJid: string): void {
    const profile = this.deps.store.getProfile(userJid);
    if (!profile?.links) return;
    for (const link of profile.links.split(/[\s,]+/).filter((part) => /^https?:\/\//i.test(part))) {
      const key = /linkedin\.com/i.test(link) ? "linkedin" : /github\.com/i.test(link) ? "github" : "portfolio";
      const current = this.deps.store.getProfile(userJid);
      if (current && (current[key] ?? "")) continue;
      const normalized = normalizeField(key, link);
      if (normalized.ok) this.deps.store.setProfileField(userJid, fieldSpec(key), normalized.value, "cv", this.now());
    }
  }

  /** "I'm now in Abuja": save it and say so. Private chats only, never mid-application or mid-search question. */
  private async captureProfileStatement(message: InboundMessage, raw: string): Promise<Reply[] | null> {
    if (message.isGroup || !looksLikeProfileStatement(raw)) return null;
    if (hasSearchIntent(raw)) return null;
    if (this.deps.store.peekPending(message.senderJid, this.now()).kind !== "none") return null;
    if (this.deps.store.latestByStatus(message.senderJid, "running")) return null;
    let updates = ruleUpdates(raw);
    if (updates.length === 0 && this.deps.readProfile && !this.chatCooling()) {
      try {
        updates = (await this.deps.readProfile(raw)) ?? [];
      } catch {
        updates = [];
      }
    }
    if (updates.length === 0) return null;
    const applied = applyProfileUpdates({ store: this.deps.store, userJid: message.senderJid, updates, source: "chat", now: this.now() });
    if (applied.saved.length === 0 && applied.problems.length === 0) return null;
    // Mid-search ("Where are you based?" -> "I'm in Abuja"): keep it on the profile, and let the search use the answer.
    const prior = this.deps.store.getSearchDraft(message.senderJid, this.now());
    if (prior && this.now() - prior.updatedAt < 10 * 60_000) return null;
    this.deps.store.appendChat(message.senderJid, raw.slice(0, 200), savedLine(applied), this.now());
    return this.say(message.chatJid, `${savedLine(applied)}${applied.saved.length > 0 ? " Send *profile* to see it all." : ""}`);
  }

  private async profileUpdate(message: InboundMessage, text: string): Promise<Reply[]> {
    if (message.isGroup) return this.privateRoute(message, "Send profile changes to me in a private chat.");
    const body = text.trim();
    if (!body) return this.say(message.chatJid, `Example: *update city Abuja* or *update roles product design*. Send *profile* to see what's saved.`);
    let updates: ProfileUpdate[] = [];
    const split = splitFieldValue(body);
    if (split && split.value) updates = [{ kind: "field", key: split.spec.key, value: split.value }];
    else if (/^[^:]{2,60}:\s*\S/.test(body)) {
      const [label = "", ...rest] = body.split(":");
      updates = [{ kind: "fact", label: label.trim(), value: rest.join(":").trim() }];
    } else {
      updates = ruleUpdates(body);
      if (updates.length === 0 && this.deps.readProfile && !this.chatCooling()) {
        try {
          updates = (await this.deps.readProfile(body)) ?? [];
        } catch {
          updates = [];
        }
      }
    }
    if (split?.spec.key === "cv" && !/^https?:\/\//i.test(split.value)) {
      return this.say(message.chatJid, "Send your new CV here as a PDF or Word file and I'll replace the old one.");
    }
    if (split && !split.value) return this.say(message.chatJid, `What should your ${split.spec.label.toLowerCase()} be? Example: *update ${split.spec.aliases[0]} ...*`);
    if (updates.length === 0) {
      return this.say(message.chatJid, `I couldn't tell which field that is. Try *update city Abuja*, *update level intern*, or *update pronouns: she/her*.`);
    }
    const applied = applyProfileUpdates({ store: this.deps.store, userJid: message.senderJid, updates, source: "chat", now: this.now() });
    return this.say(message.chatJid, savedLine(applied) || "Nothing changed.");
  }

  private profileForget(message: InboundMessage, name: string): Reply[] {
    if (message.isGroup) return this.privateRoute(message, "Send profile changes to me in a private chat.");
    const wanted = name.trim().replace(/^(?:my|the)\s+/i, "");
    if (!wanted) return this.say(message.chatJid, "Which field? Example: *forget pay*. To erase everything, send *delete my data*.");
    const spec = findField(wanted);
    if (spec) {
      this.deps.store.forgetProfileField(message.senderJid, spec, this.now());
      return this.say(message.chatJid, `Removed your ${spec.label.toLowerCase()}.`);
    }
    const facts = this.deps.store.facts(message.senderJid);
    const key = factKey(wanted);
    const fact = facts.find((item) => item.key === key || item.label.toLowerCase() === wanted.toLowerCase());
    if (fact && this.deps.store.forgetFact(message.senderJid, fact.key)) return this.say(message.chatJid, `Removed "${fact.label}".`);
    return this.say(message.chatJid, `I don't have "${wanted}" saved. Send *profile* to see what's there.`);
  }

  /** On demand only: a student asked who to reach out to. Never called per search result. */
  private async people(message: InboundMessage, rank: number | null, company: string, place: string): Promise<Reply[]> {
    const apiKey = this.deps.config.contextDevApiKey;
    const exa = this.deps.exa ?? null;
    if (!apiKey && !exa) {
      if (!this.peopleKeyWarned) {
        this.peopleKeyWarned = true;
        this.deps.log.warn("CONTEXT_DEV_API_KEY and EXA_API_KEY are not set; recruiter lookups are off.");
      }
      return this.privateRoute(message, PEOPLE_UNAVAILABLE);
    }
    let listing: Listing | null = null;
    let name = company.trim();
    if (rank !== null) {
      const search = this.deps.store.latestSearch(message.senderJid, this.now());
      listing = search?.listings.find((item) => item.rank === rank) ?? null;
      if (!listing) return this.say(message.chatJid, "I don't have that result. Send !results and try again.");
      name = listing.siteName.trim();
      if (!name) return this.say(message.chatJid, "I don't know which company posted that one.");
    }
    const profile = this.deps.store.getProfile(message.senderJid);
    const country =
      countryCodeFor(place) ??
      (listing ? countryCodeFor(listing.place) : undefined) ??
      (rank === null && profile?.basedCountry ? countryCodeFor(profile.basedCountry) : undefined) ??
      "";
    const outcome = await lookupPeople({
      store: this.deps.store,
      apiKey,
      exa,
      userJid: message.senderJid,
      target: {
        company: name,
        country,
        startup: listing ? isStartupResult(listing) : false,
        engineering: listing ? isEngineeringRole(listing.title) : false,
        listing,
      },
      now: this.now(),
      fetchImpl: this.pageFetch(),
    });
    if (outcome.kind === "ok" || outcome.kind === "none") {
      if (outcome.source === "exa") this.deps.log.info("People lookup answered by the Exa fallback.");
    }
    recordEvent({ type: "people", student: message.senderJid, source: outcome.kind === "ok" || outcome.kind === "none" ? outcome.source : "context.dev", outcome: outcome.kind === "error" ? outcome.code : outcome.kind, error: outcome.kind === "error" ? outcome.detail : "" });
    if (outcome.kind === "limit") return this.privateRoute(message, peopleLimitText());
    if (outcome.kind === "error") {
      this.deps.log.warn(`Context.dev people search failed: ${outcome.detail}`);
      return this.privateRoute(message, peopleErrorText(outcome.code));
    }
    if (outcome.kind === "none") return this.privateRoute(message, noPeopleText(name));
    const shown = { company: name, jobTitle: listing?.title ?? "", people: outcome.people };
    this.deps.store.saveLastPeople(message.senderJid, JSON.stringify(shown), this.now());
    return this.privateRoute(message, formatPeople(shown));
  }

  /** Drafts a LinkedIn note for the student to send themselves. The bot never sends it. */
  private peopleNote(message: InboundMessage, index: number): Reply[] {
    const raw = this.deps.store.lastPeople(message.senderJid);
    let shown: { company: string; jobTitle: string; people: unknown } | null = null;
    try {
      shown = raw ? (JSON.parse(raw) as { company: string; jobTitle: string; people: unknown }) : null;
    } catch {
      shown = null;
    }
    const people = shown ? parseCached(JSON.stringify(shown.people)) : [];
    const person = people[index - 1];
    if (!shown || !person) return this.privateRoute(message, `Ask "who's hiring at" a company first, then reply "note 1".`);
    const note = draftLinkedInNote({ person, company: shown.company, jobTitle: shown.jobTitle, profile: this.deps.store.getProfile(message.senderJid) });
    return this.privateRoute(
      message,
      `Here's a draft for ${person.name}. Copy it into a LinkedIn connection request yourself — I won't send it:\n\n${note}`,
    );
  }

  private async founder(message: InboundMessage, rank: number, company?: string): Promise<Reply[]> {
    const outreach = this.deps.outreach;
    if (!outreach) return this.privateRoute(message, "Founder email isn't available on this server.");
    if (!outreachEnabled(this.deps.config)) return this.privateRoute(message, "Emailing founders and recruiters isn't switched on yet. I'll tell you when it is.");
    const search = this.deps.store.latestSearch(message.senderJid, this.now());
    const wanted = (company ?? "").toLowerCase();
    const listing = rank > 0
      ? search?.listings.find((item) => item.rank === rank)
      : (search?.listings.find((item) => item.siteName.toLowerCase().includes(wanted) || wanted.includes(item.siteName.toLowerCase())) ??
        (company ? { title: "", siteName: company, url: "", snippet: "" } : undefined));
    if (!listing) return this.say(message.chatJid, "I don't have that result. Send !results and try again.");
    const shown = await prepareFounderDraft({
      lookups: outreach.lookups,
      repo: outreach.repo,
      contactsPath: outreach.contactsPath,
      userJid: message.senderJid,
      now: this.now(),
      profile: this.deps.store.getProfile(message.senderJid),
      listing,
    });
    return this.privateRoute(message, shown.text, shown.prompt);
  }

  private async outreach(message: InboundMessage, action: OutreachAction): Promise<Reply[]> {
    const outreach = this.deps.outreach;
    if (!outreach) return this.say(message.chatJid, "Founder email isn't available on this server.");
    const result = await actOnOutreach({
      repo: outreach.repo,
      mailer: this.outreachMailer(),
      userJid: message.senderJid,
      now: this.now(),
      action,
    });
    return action === "summary" ? this.say(message.chatJid, result.text) : this.privateRoute(message, result.text, result.prompt);
  }

  private outreachEdit(message: InboundMessage, raw: string): Reply[] | null {
    const outreach = this.deps.outreach;
    if (!outreach) return null;
    const word = raw.trim().toLowerCase().replace(/[.!]+$/, "");
    const waiting = outreach.repo.getDraft(message.senderJid);
    if (waiting && waiting.stage === "draft" && (word === "send" || word === "shorter" || word === "edit")) return null;
    const replaced = replaceDraftBody({ repo: outreach.repo, userJid: message.senderJid, now: this.now(), body: raw });
    if (!replaced) return null;
    return this.privateRoute(message, replaced.text, replaced.prompt);
  }

  private dropOutreach(userJid: string): string | null {
    const outreach = this.deps.outreach;
    if (!outreach) return null;
    const draft = outreach.repo.getDraft(userJid);
    const stopped = outreach.repo.cancelOpen(userJid, this.now());
    if (!draft && stopped === 0) return null;
    outreach.repo.clearDraft(userJid);
    return "Cancelled. Nothing was sent, and I won't follow up.";
  }

  private async outreachTick(): Promise<Reply[]> {
    const outreach = this.deps.outreach;
    if (!outreach) return [];
    try {
      const notes = await tickOutreach({ repo: outreach.repo, mailer: this.outreachMailer(), now: this.now() });
      return notes.map((note) => ({ jid: note.jid, text: note.text }));
    } catch (error) {
      this.deps.log.warn(`Founder follow-up check failed (${error instanceof Error ? error.name : "error"}).`);
      return [];
    }
  }

  private outreachMailer(): OutreachMailer {
    const outreach = this.deps.outreach;
    if (!outreach) {
      return {
        connected: () => false,
        connectUrl: () => "",
        ownEmail: () => "",
        send: () => Promise.resolve(null),
        threadMessages: () => Promise.resolve([]),
      };
    }
    return (
      outreach.mailer ??
      gmailMailer({
        config: this.deps.config,
        repo: outreach.repo,
        fetchImpl: this.deps.fetchImpl ?? fetch,
        now: () => this.now(),
      })
    );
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
    // A spreadsheet is a list of jobs to apply to, not a CV.
    const sheet = sheetKind(document.fileName, document.mimetype) ?? sheetKindFromName(document.fileName);
    if (sheet) return this.receiveSheet(message, document, sheet);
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
    this.deps.store.saveProfile({ userJid: message.senderJid, ...value, updatedAt: this.now() }, "cv");
    this.splitCvLinks(message.senderJid);
    const saved = this.deps.store.getProfile(message.senderJid);
    if (!saved) return this.say(message.chatJid, "I couldn't store that CV. Try again in a moment.");
    return this.cvStoredReply(message, saved, read.fields, readable, replaced);
  }

  private async receiveSheet(message: InboundMessage, document: NonNullable<InboundMessage["document"]>, kind: "xlsx" | "csv"): Promise<Reply[]> {
    let bytes: Uint8Array;
    try {
      bytes = await this.deps.downloadDocument(message.id);
    } catch {
      this.deps.log.warn(`Sheet download failed for ${redactJid(message.senderJid)}`);
      return this.say(message.chatJid, "I couldn't download that spreadsheet. Try again.");
    }
    if (bytes.byteLength === 0 || bytes.byteLength > this.deps.config.maxCvBytes) {
      return this.say(message.chatJid, "That file is empty or larger than 8 MB. Send a smaller spreadsheet.");
    }
    const read = await this.withTyping(message.chatJid, () => readSheet(bytes, kind));
    if (read.error) {
      return this.say(message.chatJid, "I couldn't read that spreadsheet. Save it as .xlsx or .csv and try again.");
    }
    const rows = rowsWithLinks(read.rows);
    if (rows.length === 0) {
      return this.say(
        message.chatJid,
        "I read the spreadsheet but found no apply links. Make sure one column holds the apply URL (or is a link whose text says \"Apply for me\"), one column is the job title, and one is the company.",
      );
    }
    this.saveSheetSearch(message.senderJid, rows);
    this.deps.log.info(`sheet from ${redactJid(message.senderJid)} rows=${rows.length}`);
    const list = rows
      .slice(0, 30)
      .map((row, index) => {
        const title = row.title.trim() || row.company.trim() || "a job";
        const company = row.company.trim();
        return `• *${index + 1}.* ${title}${company && company !== title ? ` — ${company}` : ""}`;
      })
      .join("\n");
    const tail = rows.length > 30 ? `\n\n…and ${rows.length - 30} more.` : "";
    return this.say(
      message.chatJid,
      `I found ${rows.length} apply links in that spreadsheet.${rows.length > 30 ? " Here are the first 30:" : ""}\n\n${list}${tail}\n\nReply with a number to apply to one, or *apply to all* to queue them one at a time.`,
    );
  }

  private saveSheetSearch(userJid: string, rows: SheetRow[]): void {
    this.deps.store.saveSearch({
      userJid,
      role: "Spreadsheet",
      location: "",
      query: "spreadsheet links",
      createdAt: this.now(),
      listings: rows.map((row) => ({
        title: row.title.trim() || row.company.trim() || "Job",
        siteName: row.company.trim(),
        url: row.link,
        snippet: "",
      })),
    });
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

  private async cvStoredReply(message: InboundMessage, profile: Profile, extracted: CvFields, readable: boolean, replaced: boolean): Promise<Reply[]> {
    const intake = this.deps.store.getIntake(message.senderJid);
    const summary = readable ? cvSavedMessage(profile, this.prefix, replaced, extracted) : cvUnreadable(this.prefix, replaced);
    if (intake && (intake.stage === "need_cv" || intake.stage === "cv_review")) {
      this.deps.store.saveIntake({ ...intake, stage: "cv_review" });
      return this.say(message.chatJid, `${summary}\n\nReply ok to continue this application.`);
    }
    const next = await this.continueIntake(message);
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
      return this.say(message.chatJid, `I couldn't classify that post. Search openings with ${this.prefix}jobs.`);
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
    provider: "browser",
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
    if (outcome.kind === "ready") return this.pauseForConfirm(application, snapshot, now, provider);
    if (outcome.kind === "ask") return this.pauseForQuestion(application, outcome, snapshot, now);
    if (outcome.kind === "needs") return this.pauseForMissing(application, outcome.labels, snapshot, now);
    this.releaseRun(application.id);
    const wall = await this.loginWall(application, snapshot, now);
    if (wall?.kind === "signin") {
      this.holdRun(application);
      return wall.reply;
    }
    if (wall?.kind === "handoff") {
      this.deps.store.finishApply(application.id);
      return wall.reply;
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
    }
    if (outcome.status === "submitted") return this.finishConfirmed(application, snapshot, now, provider);
    this.deps.store.finishApply(application.id);
    if (outcome.status === "failed") {
      this.deps.store.recordApplyOutcome(provider, false, now);
      this.deps.store.noteApplyUse(application.userJid, application.id, now);
      const reply = this.recordOutcome(application, outcome, now);
      return this.stopReply(application, reply.text, snapshot, now);
    }
    const reply = this.recordOutcome(application, outcome, now);
    return { ...reply, text: this.withTries(application.userJid, reply.text, now) };
  }

  private async pauseForConfirm(
    application: { id: string; userJid: string; title: string; url: string; siteName?: string; runId: string | null },
    snapshot: RunSnapshot,
    now: number,
    provider: "browser",
  ): Promise<Reply> {
    const stored = application.runId ?? snapshot.runId;
    const sessionId = provider === "browser" ? sessionIdFor(stored, snapshot.runId) : stored;
    this.deps.store.markApplication(application.id, "running", "Waiting for confirm.", now, storedHeldFill(sessionId));
    this.holdRun(application);
    if (this.deps.store.applyTicket(application.id)?.fillFirst === "approved") {
      // The student already approved; their old session closed, so this re-fill submits.
      const full = this.deps.store.getApplication(application.id);
      if (full) {
        const [reply] = await this.submitHeldCore(full, now);
        if (reply) return reply;
      }
    }
    // Same clean lead as the fill-first flow: no CV link, no "Reply confirm" (the yes/no prompt follows).
    const site = application.siteName ? ` at ${application.siteName}` : "";
    const text = `I've filled ${application.title}${site}. Nothing is submitted yet.`;
    return this.confirmShot(application, text, now, sessionId);
  }

  /** One message for every missing answer. The same application continues after the reply. */
  private async pauseForMissing(
    application: { id: string; userJid: string; title: string; url: string },
    labels: readonly string[],
    snapshot: RunSnapshot,
    now: number,
  ): Promise<Reply> {
    const profile = this.deps.store.getProfile(application.userJid);
    const needed = labels.filter((label) => labelStillMissing(label, profile));
    if (needed.length === 0) {
      const summary = "The form still needs answers I don't have.";
      this.deps.store.finishApply(application.id);
      this.deps.store.noteApplyUse(application.userJid, application.id, now);
      this.deps.store.markApplication(application.id, "failed", summary, now);
      return this.stopReply(application, summary, snapshot, now);
    }
    this.deps.store.noteApplyUse(application.userJid, application.id, now);
    this.deps.store.markApplication(application.id, "running", `need:${needed.join("|")}`, now, storedNeedAnswers());
    this.holdRun(application);
    const text = askMissingOne(application.title, needed, true);
    return this.stopReply(application, text, snapshot, now, undefined, true);
  }

  private pauseForQuestion(
    application: { id: string; userJid: string; title: string; runId: string | null },
    outcome: Extract<RunOutcome, { kind: "ask" }>,
    snapshot: RunSnapshot,
    now: number,
  ): Reply {
    const stored = application.runId ?? snapshot.runId;
    const sessionId = sessionIdFor(stored, snapshot.runId);
    this.deps.store.markApplication(application.id, "running", `ask:${outcome.label}`, now, storedHeldQuestion(sessionId));
    this.holdRun(application);
    return this.questionReply(application, outcome.label, outcome.options, now);
  }

  private askHeld(
    application: { id: string; userJid: string; title: string },
    sessionId: string,
    now: number,
  ): Reply {
    const ask = this.deps.browser?.pendingAsk?.(sessionId);
    if (!ask) {
      return {
        jid: application.userJid,
        text: this.withTries(application.userJid, stepFailureText("screening", "I lost the question on that form."), now),
      };
    }
    this.deps.store.markApplication(application.id, "running", `ask:${ask.label}`, now, storedHeldQuestion(sessionId));
    recordEvent({ type: "apply_question", student: application.userJid, source: atsOf(this.deps.store.getApplication(application.id)?.url ?? "") });
    this.holdRun(application);
    return this.questionReply(application, ask.label, ask.options, now, ask.multi === true);
  }

  private questionReply(
    application: { userJid: string; title: string },
    label: string,
    options: readonly string[],
    now: number,
    multi = false,
  ): Reply {
    const long = options.length > LONG_OPTION_LIST;
    const prompt = options.length > 0 && !long ? questionPrompt(label, options, { multi }) : undefined;
    const shown = [...new Set(options.map((option) => option.trim()).filter(Boolean))];
    // The option text itself, not only the poll: a poll can fail to render, and a dropdown must still be readable.
    const menu =
      shown.length > 1 && !long
        ? `\n${shown.map((option, index) => `- *${index + 1}.* ${option}`).join("\n")}${multi ? "\nPick all that apply, like 1, 3." : ""}`
        : "";
    const ask = long
      ? `*${application.title || "This job"}* asks: ${label}\nType your answer (for a country, the name or a code like +234 works) and I'll find it in the form's list.`
      : `${screeningQuestion(application.title, label)}${menu}`;
    return {
      jid: application.userJid,
      text: this.withTries(application.userJid, ask, now),
      ...(prompt ? { prompt } : {}),
    };
  }

  private async confirmShot(
    application: { id: string; userJid: string; title: string; runId?: string | null },
    text: string,
    now: number,
    sessionId: string,
  ): Promise<Reply> {
    let imagePath = "";
    try {
      const snap = await this.deps.browser?.applicationRun(sessionId);
      const fields = snap ? readApplicationResult(snap.result).fields ?? [] : [];
      if (fields.length > 0) this.heldFields.set(sessionId, fields);
    } catch {
      this.deps.log.warn("Could not read the filled fields.");
    }
    try {
      const bytes = await this.deps.browser?.confirmationImage?.(sessionId);
      if (bytes && isImage(bytes)) imagePath = saveProof(this.deps.config.proofDir, `${application.id}-preview`, bytes) ?? "";
    } catch {
      this.deps.log.warn("Preview screenshot failed.");
    }
    const proof = filledProofText(this.filledLines(application.id, application.userJid, sessionId), Boolean(imagePath));
    recordEvent({ type: "apply_screenshot", student: application.userJid, source: atsOf(this.deps.store.getApplication(application.id)?.url ?? ""), outcome: imagePath ? "image" : "text" });
    const cvUrl = this.deps.store.getProfile(application.userJid)?.cvUrl ?? "";
    // One clear last line: the student replies good or cancel.
    const lead = text.replace(CONFIRM_LINE, "").replace(/Expires in 10 minutes\. Nothing is sent until you reply\./, "").trim();
    const live =
      this.deps.browser?.livePageUrl?.(sessionId) ||
      this.deps.browser?.livePageUrl?.(application.runId ?? "") ||
      "";
    const liveLine = live ? `\n\nFinish it (or any captcha) on the live page, then reply good: ${live}` : "";
    const body = hideCvLink(`${lead}${liveLine}\n\n${proof}\n\n${CONFIRM_LINE}`, cvUrl);
    return {
      jid: application.userJid,
      text: this.withTries(application.userJid, body, now),
      prompt: confirmPrompt(),
      bind: summaryBind(application.id),
      ...(imagePath ? { imagePath, imageCaption: `Filled, not submitted\n${application.title}` } : {}),
    };
  }

  /** Every field and value: what the filler reported, else the profile plus saved answers. */
  private filledLines(applicationId: string, userJid: string, sessionId: string): Array<{ label: string; value: string }> {
    // Only what the filler wrote and read back. The saved profile is not proof anything is on the page.
    void applicationId;
    void userJid;
    return this.heldFields.get(sessionId) ?? [];
  }

  private async submitHeldFill(
    message: InboundMessage,
    application: { id: string; userJid: string; title: string; url: string; siteName: string; runId: string | null; sourceMessageId: string; sourceChatJid: string },
  ): Promise<Reply[]> {
    recordEvent({ type: "apply_approved", student: application.userJid, source: atsOf(application.url) });
    if (application.userJid !== message.senderJid) {
      return this.say(message.chatJid, "That confirmation isn't yours. Nothing was submitted.");
    }
    return this.submitHeldCore(application, this.now());
  }

  private async submitHeldCore(
    application: { id: string; userJid: string; title: string; url: string; siteName: string; runId: string | null; sourceMessageId: string; sourceChatJid: string },
    now: number,
  ): Promise<Reply[]> {
    const sessionId = heldSessionId(application.runId ?? "");
    const ticket = this.deps.store.applyTicket(application.id);
    if (ticket && ticket.fillFirst === "await") this.deps.store.setFillFirst(application.id, "approved");
    const live = sessionId ? await this.deps.browser?.applicationRun(sessionId) : null;
    if (!live && ticket && ticket.fillFirst !== "off") {
      // The filled page closed (timeout or restart). Fill it again; the approval stands, so it submits.
      const refilled = await this.refillApproved(application, now);
      if (refilled) return refilled;
    }
    const snapshot = sessionId ? await this.deps.browser?.submitFilled?.(sessionId) : null;
    const parsed = snapshot ? readApplicationResult(snapshot.result) : null;
    if (snapshot && parsed && parsed.submitted !== true && parsed.asks?.length && this.deps.browser?.pendingAsk?.(sessionId)) {
      // The site emailed a code, or opened more questions after Submit. The page stays open for the answer.
      const asked = this.askHeld(application, sessionId, now);
      const lead = parsed.step === "email_code" ? heldCodeLead(application.siteName || "The site", this.deps.store.getProfile(application.userJid)?.email ?? "") : parsed.notes;
      return [{ ...asked, text: lead ? `${lead}\n\n${asked.text}` : asked.text }];
    }
    if (snapshot && (parsed?.blocker === "captcha" || parsed?.blocker === "login" || parsed?.blocker === "account")) {
      // A check or sign-up wall after Submit: hand over a live page (filled again for a captcha) instead of a dead end.
      this.releaseRun(application.id);
      this.deps.store.forgetApplyUse(application.id);
      const wall = await this.loginWall(application, snapshot, now);
      if (wall?.kind === "signin") {
        this.holdRun(application);
        return [wall.reply];
      }
      if (wall?.kind === "handoff" && wall.reply.text) {
        this.deps.store.finishApply(application.id);
        return [wall.reply];
      }
    }
    if (!snapshot || parsed?.submitted !== true) {
      const detail = snapshot?.errorMessage || parsed?.notes || "The site did not accept the application.";
      const step = parsed?.step || "submit";
      const text = stepFailureText(step, detail);
      this.releaseRun(application.id);
      this.deps.store.finishApply(application.id);
      // Only a click that may have reached the site counts toward today's limit. A stop before that, or a site error, doesn't.
      if (step === "submit_unclear") this.deps.store.noteApplyUse(application.userJid, application.id, now);
      else this.deps.store.forgetApplyUse(application.id);
      this.deps.store.markApplication(application.id, "failed", text, now);
      return [{ jid: application.userJid, text: this.withTries(application.userJid, text, now) }];
    }
    this.deps.store.markApplication(application.id, "running", "Submitting.", now, storedBrowserRun(sessionId));
    const finished = await this.finishConfirmed(
      application,
      { ...snapshot, runId: storedBrowserRun(sessionId) },
      now,
      "browser",
    );
    return [finished, ...this.reminderCardReplies(application.userJid)];
  }

  /** Re-fill an approved application whose page closed. Null when no filler could start. */
  private async refillApproved(
    application: { id: string; userJid: string; title: string; url: string },
    now: number,
  ): Promise<Reply[] | null> {
    const ticket = this.deps.store.applyTicket(application.id);
    const profile = this.deps.store.getProfile(application.userJid);
    if (!ticket || !profile) return null;
    this.releaseRun(application.id);
    this.deps.store.finishApply(application.id);
    this.deps.store.enqueueApply(application.id, application.userJid, now, ticket.extras, ticket.uploadField, "approved");
    this.deps.store.markApplication(application.id, "running", "Queued.", now);
    const started = await pumpApplyQueue(this.queueInput(now));
    const mine = started.find((item) => item.applicationId === application.id);
    if (!mine) return null;
    if (mine.failed) return [{ jid: application.userJid, text: mine.text }];
    const running = this.deps.store.getApplication(application.id);
    if (running?.runId) this.holdRun(running);
    return [{ jid: application.userJid, text: `That page had closed, so I'm filling ${application.title} again and will submit it as you approved.` }];
  }

  private async pollHeld(
    application: { id: string; userJid: string; title: string; runId: string | null },
    now: number,
    sessionMs: number,
  ): Promise<Reply | null> {
    const startedAt = this.deps.store.applyTicket(application.id)?.startedAt ?? 0;
    if (startedAt > 0 && now - startedAt >= sessionMs) {
      const sessionId = heldSessionId(application.runId ?? "");
      const captured = await this.captureStop(sessionId);
      try {
        if (sessionId) {
          await this.deps.browser?.cancelApplication(sessionId);
          await this.deps.browser?.closeSignIn?.(sessionId);
        }
      } catch {
        this.deps.log.warn("Held application close failed.");
      }
      this.releaseRun(application.id);
      this.deps.store.finishApply(application.id);
      const step = isHeldQuestion(application.runId) ? "screening" : "confirm";
      const text = stepFailureText(step, "This took too long, so I closed the page. Nothing was submitted.");
      this.deps.store.markApplication(application.id, "failed", text, now);
      return this.stopReply(application, text, captured.snapshot, now, captured.image);
    }
    this.holdRun(application);
    return null;
  }

  /** Null when this message is not a screening answer or a retry, so the normal turn is not delayed. */
  private screeningTurn(message: InboundMessage, text: string): Promise<Reply[]> | null {
    // Only the typed word cancel leaves the questions. A "2" that an old confirm menu would read
    // as Cancel is still an answer here; a filled form's own approval step handles "2" below.
    if (!text || isCancelWord(message.text)) return null;
    if (isCancelWord(text) && !isHeldFill(this.deps.store.latestByStatus(message.senderJid, "running")?.runId)) text = message.text;
    if (/^retry$/i.test(text)) return this.retryFailed(message);
    const running = this.deps.store.latestByStatus(message.senderJid, "running");
    // The preview says "Reply good to submit": "good", "looks good", "perfect" confirm a waiting preview too.
    if (
      !message.isGroup &&
      !(running?.runId && running.userJid === message.senderJid) &&
      !isExplicitConfirm(message.text) &&
      isApproval(message.text) &&
      this.deps.store.peekPending(message.senderJid, this.now()).kind === "ready"
    ) {
      return this.confirm(message);
    }
    if (!running?.runId || running.userJid !== message.senderJid) return null;
    if (!message.isGroup && isSignInReady(running.runId) && isApproval(message.text)) return this.confirm(message);
    // Missing-field answers always go to the form, never to Jev, and use the raw text so a
    // numbered list is not read as a pick from search results.
    if (isNeedAnswers(running.runId)) return this.answerMissing(message, message.text.trim() || text, running);
    if (isHeldFill(running.runId)) return this.heldFillTurn(message, text, running);
    if (!isHeldQuestion(running.runId)) return null;
    return this.answerScreening(message, text, running);
  }

  /**
   * A filled form waits for the student. Approval submits, cancel aborts, "change X to Y" edits
   * and resends the screenshot. Anything else (a greeting) leaves it waiting.
   */
  private heldFillTurn(
    message: InboundMessage,
    text: string,
    running: ApplicationRecord,
  ): Promise<Reply[]> | null {
    if (message.isGroup) return null;
    // Raw words first: while a filled form waits, "1"/"2" answer its confirm/cancel prompt,
    // not an older search list.
    const raw = message.text.trim();
    if (isApproval(raw)) return this.submitHeldFill(message, running);
    if (isExplicitCancel(raw)) return this.cancel(message);
    if (text !== raw && isApproval(text)) return this.submitHeldFill(message, running);
    if (text !== raw && isExplicitCancel(text)) return this.cancel(message);
    const edit = parseFieldEdit(raw);
    if (edit) return this.editHeldFill(message, running, edit.label, edit.value);
    return null;
  }

  private async editHeldFill(message: InboundMessage, running: ApplicationRecord, label: string, value: string): Promise<Reply[]> {
    const sessionId = heldSessionId(running.runId ?? "");
    const known = this.filledLines(running.id, running.userJid, sessionId).map((line) => line.label);
    const target = known.find((item) => item.toLowerCase() === label.toLowerCase())
      ?? known.find((item) => item.toLowerCase().includes(label.toLowerCase()))
      ?? label;
    const ticket = this.deps.store.applyTicket(running.id);
    if (ticket) this.deps.store.saveApplyExtras(running.id, { ...ticket.extras, [target]: value });
    const answered = await this.deps.browser?.answerHeld?.({ sessionId, label: target, value });
    const now = this.now();
    if (answered === "filled") {
      this.deps.store.markApplication(running.id, "running", "Waiting for confirm.", now, storedHeldFill(sessionId));
      return [await this.confirmShot(running, `Changed ${target} to ${value}. Nothing was submitted.`, now, sessionId)];
    }
    if (answered === "ask") return [this.askHeld(running, sessionId, now)];
    return this.say(message.chatJid, `I couldn't change ${target} on that page. Reply cancel, or reply yes to submit it as shown. Nothing was submitted.`);
  }

  private async answerScreening(
    message: InboundMessage,
    text: string,
    running: { id: string; userJid: string; title: string; url: string; siteName: string; runId: string | null; summary: string | null },
  ): Promise<Reply[]> {
    const sessionId = heldSessionId(running.runId ?? "");
    const stored = running.summary ?? "";
    const label = stored.startsWith("ask:") ? stored.slice(4) : (this.deps.browser?.pendingAsk?.(sessionId)?.label ?? "");
    if (!sessionId || !label) {
      return this.say(message.chatJid, stepFailureText("screening", "I lost the question on that form."));
    }
    const pending = this.deps.browser?.pendingAsk?.(sessionId);
    const resolved = resolveHeldChoice(text, pending && pending.label === label ? pending.options : []);
    if ("reply" in resolved) {
      const prompt = resolved.choices ? questionPrompt(label, [...resolved.choices, "Other"]) : undefined;
      return this.say(message.chatJid, `${resolved.reply} *${label}*`, prompt);
    }
    const value = resolved.value;
    const answered = await this.deps.browser?.answerHeld?.({ sessionId, label, value });
    const now = this.now();
    if (answered === "ask") {
      const next = this.deps.browser?.pendingAsk?.(sessionId);
      if (next && next.label === label) {
        // The form did not take that answer. Say so once with the question; after that, text only.
        // The same poll is never resent on its own.
        const key = `${sessionId}|${label}`;
        const tries = (this.heldReasks.get(key) ?? 0) + 1;
        this.heldReasks.set(key, tries);
        this.deps.store.markApplication(running.id, "running", `ask:${label}`, now, storedHeldQuestion(sessionId));
        this.holdRun(running);
        const short = next.options.length >= 2 && next.options.length <= LONG_OPTION_LIST && tries === 1;
        const menu = short
          ? `\n${[...new Set(next.options)].map((option, index) => `- *${index + 1}.* ${option}`).join("\n")}`
          : "";
        const text =
          tries === 1
            ? `The form didn't accept "${value.slice(0, 80)}" for *${label.replace(/\*+$/, "")}*. ${short ? "Pick one of its options:" : "Type it another way (for example the exact option name)."}${menu}`
            : `The form still won't take that for *${label}*. Type the exact option as it appears on the form, or reply cancel to stop. Nothing was submitted.`;
        return this.say(message.chatJid, this.withTries(message.senderJid, text, now), short ? questionPrompt(label, next.options, { multi: next.multi === true }) : undefined);
      }
    }
    switch (answered) {
      case "filled": {
        this.deps.store.markApplication(running.id, "running", "Waiting for confirm.", now, storedHeldFill(sessionId));
        const profile = this.deps.store.getProfile(running.userJid);
        const preview = profile ? this.signInPreview(running, profile) : `I've filled ${running.title}. Nothing is submitted yet.`;
        return [await this.confirmShot(running, preview, now, sessionId)];
      }
      case "ask":
        return [this.askHeld(running, sessionId, now)];
      case "blocked":
        return this.say(message.chatJid, this.withTries(message.senderJid, stepFailureText("sign_in", "The page asked for a sign-in while I was filling."), now));
      case "captcha":
        return this.say(message.chatJid, this.withTries(message.senderJid, "The site asked for a captcha. Finish it on the live page, then reply done.", now));
      case "closed":
      case "failed":
      case undefined:
        return this.say(message.chatJid, this.withTries(message.senderJid, stepFailureText("screening", "I couldn't write that answer."), now));
      default:
        return assertNever(answered);
    }
  }

  private async retryFailed(message: InboundMessage): Promise<Reply[]> {
    const failed = this.deps.store.listApplications(message.senderJid, 8).find((item) => item.status === "failed");
    if (!failed) return this.say(message.chatJid, "Nothing failed recently. Nothing was submitted.");
    const profile = this.deps.store.getProfile(failed.userJid);
    if (!profile) return this.say(message.chatJid, profileInstructions(this.prefix));
    // Retry is the same fill-first run: refill with the kept answers, show the screenshot, wait for yes.
    const kept = this.deps.store.keptApply(failed.id);
    const result = await beginQueuedApplication({
      store: this.deps.store,
      now: this.now(),
      settings: this.applySettings(),
      application: failed,
      profile,
      extras: kept.extras,
      uploadField: kept.uploadField,
      // Fill-first only when a filler can hold the form; otherwise the normal fillers run after this explicit retry.
      ...(canFillFirst(this.deps.browser ?? null) ? { fillFirst: "await" as const } : {}),
      vault: this.deps.vault,
      browser: this.deps.browser ?? null,
    });
    switch (result.kind) {
      case "started":
      case "queued":
      case "failed":
      case "busy":
      case "quota":
        return this.say(message.chatJid, result.text);
      default:
        return assertNever(result);
    }
  }

  private async finishConfirmed(
    application: { id: string; userJid: string; title: string; siteName?: string; sourceMessageId: string; sourceChatJid: string },
    snapshot: RunSnapshot,
    now: number,
    provider: "browser",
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
    const full = this.deps.store.getApplication(application.id);
    const brief = full ? this.deps.store.listingBrief(full.listingId) : null;
    this.scheduleSavedJob(application.userJid, {
      title: brief?.title || application.title,
      company: brief?.siteName || application.siteName || "",
      url: brief?.url || full?.url || "",
      place: brief?.place || "",
      deadlineText: brief?.deadline || "",
      appliedAt: now,
    });
    const reply = this.recordOutcome(
      application,
      { kind: "done", status: "submitted", summary: parsed.confirmation.trim() || "Submitted." },
      now,
    );
    return {
      ...reply,
      text: this.withTries(application.userJid, reply.text, now),
      ...(proofPath
        ? {
            imagePath: proofPath,
            imageCaption: proofCaption({
              title: application.title,
              company: application.siteName ?? "",
              now,
              timeZone: this.zoneFor(application.userJid),
            }),
          }
        : {}),
    };
  }

  private async loadConfirmationImage(_provider: "browser", runId: string, screenshot: string): Promise<Uint8Array | null> {
    try {
      // The filler keys its runs by its own task id, which may not carry the stored "st:" prefix.
      if (runId) {
        const bytes = await this.deps.browser?.confirmationImage?.(isBrowserRun(runId) ? browserRunId(runId) : runId);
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
      application,
    });
    if (!switched) return null;
    const running = this.deps.store.getApplication(application.id);
    if (running) this.holdRun(running);
    return { jid: application.userJid, text: this.withTries(application.userJid, browserFallbackMessage(application.title), now) };
  }

  private async doneSignIn(message: InboundMessage): Promise<Reply[]> {
    if (message.isGroup) {
      return this.privateRoute(message, "Reply done in this private chat after you sign in. Nothing was submitted.");
    }
    const running = this.deps.store.latestByStatus(message.senderJid, "running");
    if (!running?.runId || !isSignInWait(running.runId)) {
      if (running?.runId && isSignInReady(running.runId)) {
        return this.say(message.chatJid, "You're in. Reply *good* to submit or *cancel*.");
      }
      return this.say(message.chatJid, "Nothing is waiting for done.");
    }
    const reply = await this.fillAfterSignIn(running, this.now(), "done");
    return reply ? [reply] : this.say(message.chatJid, stepFailureText("sign_in", "I still see a sign-in page. Finish on that link, then reply done."));
  }

  private async pollSignIn(
    application: { id: string; userJid: string; title: string; url: string; siteName: string; runId: string | null; sourceChatJid: string },
    now: number,
    sessionMs: number,
  ): Promise<Reply | null> {
    const runId = application.runId ?? "";
    const ticket = this.deps.store.applyTicket(application.id);
    const startedAt = ticket?.startedAt ?? 0;
    if (startedAt > 0 && now - startedAt >= sessionMs) return this.expireSignIn(application, now);
    if (isSignInReady(runId)) {
      this.holdRun(application);
      return null;
    }
    const browser = this.deps.browser;
    const sessionId = signInSessionId(runId);
    if (!browser?.signInState || !sessionId) return this.expireSignIn(application, now);
    const state = await browser.signInState(sessionId);
    switch (state) {
      case "waiting":
        this.holdRun(application);
        if (startedAt > 0 && now - startedAt >= sessionMs / 2 && !this.signInNudged.has(application.id)) {
          this.signInNudged.add(application.id);
          return { jid: application.userJid, text: this.withTries(application.userJid, signInReminder(application.title), now) };
        }
        return null;
      case "ready":
        return this.fillAfterSignIn(application, now, "detected");
      case "closed":
        return this.expireSignIn(application, now);
      default:
        return assertNever(state);
    }
  }

  private async fillAfterSignIn(
    application: { id: string; userJid: string; title: string; url: string; siteName: string; runId: string | null; sourceChatJid: string },
    now: number,
    _reason: "done" | "detected",
  ): Promise<Reply | null> {
    const browser = this.deps.browser;
    const sessionId = signInSessionId(application.runId ?? "");
    const profile = this.deps.store.getProfile(application.userJid);
    if (!browser?.fillHeld || !sessionId || !profile) return this.expireSignIn(application, now);
    const state = await browser.signInState?.(sessionId);
    if (state === "waiting") return null;
    if (state === "closed" || state === undefined) return this.expireSignIn(application, now);
    const ticket = this.deps.store.applyTicket(application.id);
    const stored = profile.cvToken ? this.deps.vault.bytesFor(profile.cvToken) : null;
    const filled = await browser.fillHeld({
      sessionId,
      task: applicationGoal(profile, application, cvDelivery(profile, this.deps.config.cvPublicBase), ticket?.extras ?? {}, {
        uploadField: ticket?.uploadField ?? false,
      }),
      cv: stored ? { bytes: stored.bytes, fileName: profile.cvFileName || "cv", mime: stored.mime } : null,
    });
    switch (filled) {
      case "filled":
        this.deps.store.markApplication(application.id, "running", "Waiting for confirm.", now, storedSignInReady(sessionId));
        this.holdRun(application);
        return this.confirmShot(application, this.signInPreview(application, profile), now, sessionId);
      case "question":
        return this.askHeld(application, sessionId, now);
      case "blocked":
        return {
          jid: application.userJid,
          text: this.withTries(
            application.userJid,
            stepFailureText("sign_in", "The page still wants a sign-in. Finish on the link, then reply done. Reply retry to start that step again."),
            now,
          ),
        };
      case "captcha":
        this.deps.store.noteApplyUse(application.userJid, application.id, now);
        return await this.blockerReply(application, { runId: sessionId, status: "COMPLETED", result: { submitted: false, confirmation: "Please solve the captcha", notes: "", screenshot: "" } }, now);
      case "closed":
      case "failed":
        return this.expireSignIn(application, now);
      default:
        return assertNever(filled);
    }
  }

  private async submitSignIn(
    message: InboundMessage,
    application: { id: string; userJid: string; title: string; url: string; siteName: string; runId: string | null; sourceMessageId: string; sourceChatJid: string },
  ): Promise<Reply[]> {
    recordEvent({ type: "apply_approved", student: application.userJid, source: atsOf(application.url) });
    const now = this.now();
    const browser = this.deps.browser;
    const sessionId = signInSessionId(application.runId ?? "");
    if (!browser?.submitHeld || !sessionId) {
      const reply = await this.expireSignIn(application, now);
      return reply ? [reply] : this.say(message.chatJid, "That sign-in page is closed. Nothing was submitted.");
    }
    const snapshot = await browser.submitHeld(sessionId);
    const parsed = snapshot ? readApplicationResult(snapshot.result) : null;
    if (!snapshot || parsed?.submitted !== true) {
      const reply = await this.expireSignIn(application, now);
      return reply ? [reply] : this.say(message.chatJid, "I couldn't submit that form. Nothing was submitted.");
    }
    this.deps.store.markApplication(application.id, "running", "Submitting.", now, storedBrowserRun(sessionId));
    const finished = await this.finishConfirmed(
      application,
      { ...snapshot, runId: storedBrowserRun(sessionId) },
      now,
      "browser",
    );
    return [finished, ...this.reminderCardReplies(application.userJid)];
  }

  private async expireSignIn(
    application: { id: string; userJid: string; title: string; url: string; runId?: string | null },
    now: number,
    reason: GuidedReason = "closed",
  ): Promise<Reply> {
    if (reason === "blocked") this.deps.store.noteApplyUse(application.userJid, application.id, now);
    const reply = this.guidedPacket(application, now, reason);
    const sessionId = signInSessionId(application.runId ?? "");
    if (sessionId) {
      try {
        await this.deps.browser?.closeSignIn?.(sessionId);
      } catch {
        this.deps.log.warn("Sign-in close failed.");
      }
    }
    this.releaseRun(application.id);
    this.deps.store.finishApply(application.id);
    if (reason !== "blocked") this.deps.store.forgetApplyUse(application.id);
    this.deps.store.markApplication(application.id, "failed", `Sign-in closed. ${application.url}`, now);
    return reply;
  }

  /** Saved answers and the CV file, read before the queue row is deleted. */
  private guidedPacket(
    application: { id: string; userJid: string; title: string; url: string },
    now: number,
    reason: GuidedReason,
  ): Reply {
    const profile = this.deps.store.getProfile(application.userJid);
    const extras = this.deps.store.applyTicket(application.id)?.extras ?? {};
    const file = profile?.cvToken ? this.deps.vault.fileFor(profile.cvToken) : null;
    const text = profile
      ? guidedApplyMessage(application.title, application.url, profile, extras, Boolean(file), reason)
      : handoffMessage(application.title, application.url, "The sign-in page closed.");
    const proof = filledProofText(profile ? profileFilledLines(profile) : [], false);
    return {
      jid: application.userJid,
      text: this.withTries(application.userJid, `${text}\n\n${proof}`, now),
      ...(file && profile
        ? {
            documentPath: file.path,
            documentName: profile.cvFileName || "cv.pdf",
            documentMime: file.mime,
          }
        : {}),
    };
  }

  private signInPreview(
    application: { title: string; url: string; siteName: string },
    profile: Profile,
  ): string {
    return formatPreview(
      {
        id: "",
        searchId: "",
        rank: 0,
        title: application.title,
        siteName: application.siteName,
        url: application.url,
        snippet: "",
        place: "",
        deadline: "",
        postedAt: null,
        commitment: "",
        workplace: "",
        summary: "",
      },
      profile,
      cvDelivery(profile, this.deps.config.cvPublicBase),
    );
  }

  private async openLiveSignIn(url: string): Promise<{ sessionId: string; liveUrl: string } | null> {
    try {
      const opened = (await this.deps.browser?.openSignIn?.({ startUrl: url })) ?? null;
      const liveUrl = opened?.liveUrl ?? "";
      if (!opened || !liveUrl || /api[_-]?key|password|token|secret/i.test(liveUrl)) return null;
      return { sessionId: opened.sessionId, liveUrl };
    } catch (error) {
      this.deps.log.warn(signInOpenFailure(error));
      return null;
    }
  }

  private async loginWall(
    application: { id: string; userJid: string; title: string; url: string; runId?: string | null },
    snapshot: RunSnapshot,
    now: number,
  ): Promise<{ kind: "signin"; reply: Reply } | { kind: "handoff"; reply: Reply } | null> {
    const kind = submissionBlocker(snapshot);
    if (!kind) return null;
    if (kind === "captcha") {
      const live = skipsSignIn(application.url) ? null : await this.openCaptchaHandoff(application, now);
      if (live) return { kind: "handoff", reply: live };
      return { kind: "handoff", reply: (await this.blockerReply(application, snapshot, now)) ?? { jid: application.userJid, text: "" } };
    }
    if (skipsSignIn(application.url)) return null;
    const opened = await this.openLiveSignIn(application.url);
    const liveUrl = opened?.liveUrl ?? "";
    if (opened && liveUrl) {
      this.deps.store.markApplication(application.id, "running", "Waiting for you to sign in.", now, storedSignInWait(opened.sessionId));
      this.deps.store.markApplyStarted(application.id, "browser", now, true);
      return { kind: "signin", reply: { jid: application.userJid, text: signInMessage(application.title, liveUrl) } };
    }
    const blocked = this.deps.browser?.signInBlockReason?.() ?? "";
    return { kind: "handoff", reply: await this.expireSignIn(application, now, "failed") };
  }

  private async blockerReply(
    application: { id: string; userJid: string; title: string; url: string },
    snapshot: RunSnapshot,
    now: number,
  ): Promise<Reply | null> {
    const kind = submissionBlocker(snapshot);
    if (!kind) return null;
    const summary = blockerSentence(kind);
    this.deps.store.noteApplyUse(application.userJid, application.id, now);
    this.deps.store.finishApply(application.id);
    this.deps.store.markApplication(application.id, "failed", `${summary} ${application.url}`, now);
    const text = handoffMessage(application.title, application.url, summary);
    return this.stopReply(application, text, snapshot, now);
  }

  private async openCaptchaHandoff(
    application: { id: string; userJid: string; title: string; url: string },
    now: number,
  ): Promise<Reply | null> {
    const browser = this.deps.browser;
    if (!browser?.openFilledHandoff) return null;
    const profile = this.deps.store.getProfile(application.userJid);
    if (!profile) return null;
    const ticket = this.deps.store.applyTicket(application.id);
    const stored = profile.cvToken ? this.deps.vault.bytesFor(profile.cvToken) : null;
    let handed: Awaited<ReturnType<NonNullable<BrowserApplyClient["openFilledHandoff"]>>> = null;
    try {
      handed = await browser.openFilledHandoff({
        startUrl: application.url,
        task: applicationGoal(profile, application, cvDelivery(profile, this.deps.config.cvPublicBase), ticket?.extras ?? {}, {
          uploadField: ticket?.uploadField ?? false,
        }),
        cv: stored ? { bytes: stored.bytes, fileName: profile.cvFileName || "cv", mime: stored.mime } : null,
      });
    } catch {
      this.deps.log.warn("Sign-in captcha handoff failed.");
      return null;
    }
    if (!handed?.liveUrl || /api[_-]?key|password|token|secret/i.test(handed.liveUrl)) return null;
    this.deps.store.noteApplyUse(application.userJid, application.id, now);
    this.deps.store.markApplyStarted(application.id, "browser", now, true);
    this.deps.store.markApplication(application.id, "running", "Waiting for you to finish the captcha.", now, storedSignInWait(handed.sessionId));
    const proof = filledProofText(handed.fields, Boolean(handed.image && isImage(handed.image)));
    let imagePath = "";
    if (handed.image && isImage(handed.image)) {
      imagePath = saveProof(this.deps.config.proofDir, `${application.id}-captcha`, handed.image) ?? "";
    }
    return {
      jid: application.userJid,
      text: this.withTries(
        application.userJid,
        `${handoffMessage(application.title, handed.liveUrl, "The site asked for a captcha. The form is filled on this live page. Solve the captcha and tap submit. I'll keep the page up for about 10 minutes.")}\n\n${proof}`,
        now,
      ),
      ...(imagePath ? { imagePath, imageCaption: `Filled, not submitted\n${application.title}` } : {}),
    };
  }

  /** Screenshot and field list for a stop. The image is taken before the session is closed. */
  private async finishCancelled(
    message: InboundMessage,
    running: { id: string; userJid: string; title: string; runId: string | null },
    sentence: string,
    close: () => Promise<void>,
  ): Promise<Reply[]> {
    const now = this.now();
    const captured = await this.captureStop(imageSessionId(running.runId ?? ""));
    try {
      await close();
    } catch (error) {
      if (error instanceof WebError) {
        this.deps.log.warn(`Cancel failed (${error.code}).`);
        return this.say(message.chatJid, "I couldn't reach WebTools to stop that submission. I'll message you when it finishes.");
      }
      throw error;
    }
    this.releaseRun(running.id);
    this.deps.store.finishApply(running.id);
    this.deps.store.forgetApplyUse(running.id);
    this.deps.store.markApplication(running.id, "cancelled", sentence, now);
    this.deps.store.clearIntake(message.senderJid);
    const reply = await this.stopReply(
      { id: running.id, userJid: running.userJid, title: running.title },
      sentence,
      captured.snapshot,
      now,
      captured.image,
    );
    return this.deliverStopped(message, reply);
  }

  private async captureStop(sessionId: string): Promise<{ snapshot: RunSnapshot; image: Uint8Array | null }> {
    let snapshot: RunSnapshot = { runId: sessionId, status: "CANCELLED" };
    try {
      const live = sessionId ? await this.deps.browser?.applicationRun?.(sessionId) : null;
      if (live) snapshot = { ...live, runId: sessionId };
    } catch {
      this.deps.log.warn("Stop state lookup failed.");
    }
    let image: Uint8Array | null = null;
    try {
      const bytes =
        (sessionId ? await this.deps.browser?.confirmationImage?.(sessionId) : null) ??
        null;
      image = bytes && isImage(bytes) ? bytes : null;
    } catch {
      this.deps.log.warn("Stop screenshot failed.");
    }
    return { snapshot, image };
  }

  private deliverStopped(message: InboundMessage, reply: Reply): Reply[] {
    const sent = message.isGroup ? this.privateRoute(message, reply.text) : this.say(message.chatJid, reply.text);
    if (!reply.imagePath) return sent;
    return sent.map((item) => {
      if (item.jid.endsWith("@g.us")) return item;
      if (item.jid !== reply.jid && item.jid !== message.senderJid) return item;
      return { ...item, imagePath: reply.imagePath, imageCaption: reply.imageCaption };
    });
  }

  private async stopReply(
    application: { id: string; userJid: string; title: string },
    text: string,
    snapshot: RunSnapshot,
    now: number,
    presetImage?: Uint8Array | null,
    asking = false,
  ): Promise<Reply> {
    const parsed = readApplicationResult(snapshot.result);
    // Only fields the filler wrote and read back on the page. Never the saved profile standing in for them.
    const fields = (parsed.fields ?? []).filter((field) => field.label.trim() && field.value.trim());
    let imagePath = "";
    try {
      const bytes =
        presetImage !== undefined
          ? presetImage
          : ((await this.deps.browser?.confirmationImage?.(snapshot.runId)) ?? null);
      if (bytes && isImage(bytes)) imagePath = saveProof(this.deps.config.proofDir, `${application.id}-stop`, bytes) ?? "";
    } catch {
      this.deps.log.warn("Stop screenshot failed.");
    }
    let body = text;
    if (fields.length > 0) {
      if (!text.includes("What I filled:")) body = `${text}\n\n${filledProofText(fields, Boolean(imagePath))}`;
    } else if (!asking) {
      const url = this.deps.store.getApplication(application.id)?.url ?? "";
      const plain = /didn't finish loading|nothing was filled|confirm|screening/i.test(text) ? "" : "\n\nNothing was filled on the page.";
      body = `${text}${plain}${url && !text.includes(url) ? `\nApply directly: ${url}` : ""}`;
    }
    const caption = fields.length > 0 ? `Filled, not submitted\n${application.title}` : `Not filled, not submitted\n${application.title}`;
    return {
      jid: application.userJid,
      text: this.withTries(application.userJid, body, now),
      ...(imagePath ? { imagePath, imageCaption: caption } : {}),
    };
  }

  /** Chat-model fallback when the list parser lined up nothing. Only fills questions still open. */
  private async readMissingWithModel(
    text: string,
    fields: readonly NeededField[],
    answered: { draft: ProfileDraft; extras: Record<string, string> },
  ): Promise<void> {
    const reader = this.deps.readAnswers;
    if (!reader || fields.length < 2 || isSkipAnswer(text)) return;
    if (fields.some((field) => answeredField(field, answered.draft, answered.extras))) return;
    const open = fields.map((field) => fieldLabel(field));
    let read: Record<string, string> | null = null;
    try {
      read = await reader(text, open);
    } catch {
      this.deps.log.warn("Missing-answer read failed.");
      return;
    }
    if (!read) return;
    for (const field of fields) {
      const value = read[fieldLabel(field)];
      if (value) applyAnswer(field, value, answered.draft, answered.extras);
    }
  }

  private async answerMissing(
    message: InboundMessage,
    text: string,
    running: { id: string; userJid: string; title: string; url: string; siteName: string; summary: string | null },
  ): Promise<Reply[]> {
    const labels = (running.summary ?? "").replace(/^need:/, "").split("|").map((label) => label.trim()).filter(Boolean);
    const fields = labels.map((label) => ({ key: neededKey(label), label }));
    const profile = this.deps.store.getProfile(message.senderJid);
    const ticket = this.deps.store.applyTicket(running.id);
    const current = fields[0];
    if (current && isGreeting(text.trim())) return this.say(message.chatJid, askMissingOne(running.title, labels, false));
    // One question at a time. A labeled reply or a clear list still answers several at once.
    const listed = looksLikeAnswerList(text, fields.length);
    let answered = fields.length > 1
      ? listed ? answersFrom(text, fields) : answersFrom(text.replace(/\r?\n+/g, " | "), fields)
      : { draft: {} as ProfileDraft, extras: {} as Record<string, string> };
    if (!hasAnswers(answered) && !looksLikeRequest(text)) await this.readMissingWithModel(text, fields, answered);
    if (!hasAnswers(answered) && current && !looksLikeRequest(text)) answered = answersFrom(text, [current]);
    const remembered = rememberFields(profile, answered.draft);
    if (profile) {
      this.deps.store.saveProfile(
        {
          userJid: message.senderJid,
          ...remembered.value,
          experience: profile.experience,
          cvToken: profile.cvToken,
          cvFileName: profile.cvFileName,
          cvMime: profile.cvMime,
          links: profile.links ?? "",
          updatedAt: this.now(),
        },
        "form",
      );
    }
    this.rememberFormAnswers(message.senderJid, answered.extras);
    const extras = { ...(ticket?.extras ?? {}), ...answered.extras };
    const still = remainingFields(fields, this.deps.store.getProfile(message.senderJid), answered.draft, extras, remembered.problems);
    if (still.length > 0) {
      this.deps.store.saveApplyExtras(running.id, extras);
      const next = still.map((field) => fieldLabel(field));
      this.deps.store.markApplication(running.id, "running", `need:${next.join("|")}`, this.now(), storedNeedAnswers());
      const lead = still.length === fields.length ? `${NO_ANSWER_READ}\n\n` : "";
      return this.say(message.chatJid, `${lead}${askMissingOne(running.title, next, false)}`);
    }
    this.deps.store.finishApply(running.id);
    const saved = this.deps.store.getProfile(message.senderJid);
    if (!saved) return this.say(message.chatJid, profileInstructions(this.prefix));
    const result = await beginQueuedApplication({
      store: this.deps.store,
      now: this.now(),
      settings: this.applySettings(),
      application: running,
      profile: saved,
      extras,
      uploadField: Boolean(ticket?.uploadField),
      vault: this.deps.vault,
      browser: this.deps.browser ?? null,
    });
    switch (result.kind) {
      case "started": {
        const next = this.deps.store.getApplication(running.id);
        if (next?.runId) this.holdRun(next);
        return this.say(message.chatJid, this.withTries(message.senderJid, result.text));
      }
      case "queued":
      case "failed":
        return this.say(message.chatJid, this.withTries(message.senderJid, result.text));
      case "busy":
      case "quota":
        return this.say(message.chatJid, result.text);
      default:
        return assertNever(result);
    }
  }

  private recordOutcome(
    application: { id: string; userJid: string; title: string; sourceMessageId: string; sourceChatJid: string },
    outcome: Extract<RunOutcome, { kind: "done" }>,
    now: number,
  ): Reply {
    this.deps.store.markApplication(application.id, outcome.status, outcome.summary, now);
    const sticker = outcome.status === "submitted" ? this.maybeSticker(application.userJid, "submitted") : null;
    const next = this.deps.store.spreadsheetNext(application.id);
    const text = next
      ? `${formatRunOutcome(application, outcome)}\n\n${next.remaining} more from your spreadsheet stay. Reply *apply to all* to start the next one (${next.title}).`
      : formatRunOutcome(application, outcome);
    return {
      jid: application.userJid,
      text,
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
      this.deps.store.markApplication(application.id, "failed", summary, now);
      return {
        jid: application.userJid,
        text: this.withTries(application.userJid, handoffMessage(application.title, application.url, summary), now),
      };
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
        if (isHeldFill(running.runId) || isHeldQuestion(running.runId)) {
          const sessionId = heldSessionId(running.runId);
          await this.deps.browser?.cancelApplication(sessionId);
          await this.deps.browser?.closeSignIn?.(sessionId);
        } else if (isSignInWait(running.runId) || isSignInReady(running.runId)) {
          await this.deps.browser?.closeSignIn?.(signInSessionId(running.runId));
        } else if (isBrowserRun(running.runId)) {
          await this.deps.browser?.cancelApplication(browserRunId(running.runId));
        }
      } catch {
        this.deps.log.warn(`Could not cancel a run before deleting data for ${redactJid(message.senderJid)}`);
      }
      this.releaseRun(running.id);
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
    if (reply.id && (this.sentIds.has(reply.id) || this.deps.store.outboundRef(reply.id))) return true;
    if (!reply.senderJid) return false;
    return botJids.some((bot) => sameUser(bot, reply.senderJid));
  }

  /** A quote of a stored list or summary, before a bare number is read as the latest menu. */
  private quoteCommand(message: InboundMessage): Command | null {
    const reply = message.replyTo;
    if (!reply?.id) return null;
    if (message.isGroup && !this.repliesToBot(message, this.botJids)) return null;
    const ref = this.deps.store.outboundRef(reply.id, this.now());
    if (!ref || ref.chatJid !== message.chatJid) return null;
    switch (ref.kind) {
      case "summary":
        if (!ref.applicationId) return null;
        if (explicitSubmit(message.text) || parseCommand(message.text).type === "confirm") {
          return { type: "confirm", applicationId: ref.applicationId };
        }
        return null;
      case "results": {
        const search = this.deps.store.searchById(ref.searchId, this.now());
        const listings = search?.listings ?? [];
        if (wantsQuotedDetails(message.text)) {
          return { type: "details", rank: quotedRank(message.text, reply.text, listings), searchId: ref.searchId };
        }
        if (wantsQuotedApply(message.text)) {
          return { type: "apply", rank: quotedRank(message.text, reply.text, listings), searchId: ref.searchId };
        }
        return null;
      }
      default:
        return assertNever(ref.kind);
    }
  }

  private async quotedConfirm(message: InboundMessage, applicationId: string): Promise<Reply[] | "ready"> {
    const quoted = this.deps.store.getApplication(applicationId);
    if (!quoted || !sameUser(quoted.userJid, message.senderJid)) {
      return this.say(message.chatJid, "That confirmation isn't yours. Nothing was submitted.");
    }
    if (quoted.status === "running" && quoted.runId && isSignInReady(quoted.runId)) return this.submitSignIn(message, quoted);
    if (quoted.status === "running" && quoted.runId && isSignInWait(quoted.runId)) {
      return this.say(message.chatJid, "Sign in on that link first, then reply done. Nothing was submitted.");
    }
    if (quoted.status !== "awaiting_confirm") {
      return this.say(message.chatJid, "That preview is no longer waiting. Nothing was submitted.");
    }
    const pending = this.deps.store.peekPending(quoted.userJid, this.now());
    if (pending.kind === "expired" && pending.applicationId === applicationId) {
      this.deps.store.takePending(quoted.userJid, this.now());
      return this.say(message.chatJid, "That preview expired. Nothing was submitted.");
    }
    if (pending.kind !== "ready" || pending.application.id !== applicationId) {
      return this.say(message.chatJid, "That preview is no longer waiting. Nothing was submitted.");
    }
    return "ready";
  }

  private quoteUser(message: InboundMessage, replies: Reply[]): Reply[] {
    if (!message.id || message.fromMe) return replies;
    return replies.map((reply) => {
      if (reply.quote || reply.jid !== message.chatJid) return reply;
      return {
        ...reply,
        quote: {
          id: message.id,
          chatJid: message.chatJid,
          senderJid: message.senderJid,
          fromMe: message.fromMe,
          preview: message.text.slice(0, 180),
        },
      };
    });
  }

  private bindWhere(replies: Reply[], jid: string, bind: ReplyBind | undefined): Reply[] {
    if (!bind) return replies;
    return replies.map((reply) => (reply.jid === jid ? { ...reply, bind } : reply));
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
  ): Promise<{ message: InboundMessage; transcript: Transcript } | { replies: Reply[] } | null> {
    const addressed = !message.isGroup || isBotMentioned(message.text, message.mentionedJids, botJids) || this.repliesToBot(message, botJids);
    if (!addressed) return null;
    await this.markRead(message);
    const transcribe = this.deps.transcribeVoice;
    if (!transcribe) {
      if (!this.voiceOffWarned) {
        this.voiceOffWarned = true;
        this.deps.log.warn("A voice note came in but DEEPGRAM_API_KEY is empty, so it was not transcribed.");
      }
      return { replies: this.say(message.chatJid, "I can't listen to voice notes right now. Please type it and I'll take it from there.") };
    }
    const tooLong = "That voice note is too long for me. Keep it under 5 minutes, or type it.";
    if ((message.audio?.seconds ?? 0) > MAX_VOICE_SECONDS) return { replies: this.say(message.chatJid, tooLong) };
    const unheard = "I couldn't make out that voice note. Send it again a bit closer to the mic, or type it.";
    let bytes: Uint8Array;
    try {
      bytes = await this.deps.downloadDocument(message.id);
    } catch (error) {
      this.deps.log.warn(`Voice note download failed: ${error instanceof Error ? error.name : "error"}.`);
      return { replies: this.say(message.chatJid, "I couldn't open that voice note. Send it again, or type it.") };
    }
    if (bytes.byteLength > MAX_VOICE_BYTES) return { replies: this.say(message.chatJid, tooLong) };
    let transcript: Transcript | null = null;
    try {
      transcript = await this.withTyping(message.chatJid, () => transcribe(bytes, message.audio?.mimetype || "audio/ogg"));
    } catch (error) {
      this.deps.log.warn(`Voice note transcription failed: ${error instanceof Error ? error.name : "error"}.`);
      return { replies: this.say(message.chatJid, unheard) };
    }
    if (!transcript?.text || transcript.confidence < UNUSABLE_CONFIDENCE) {
      return { replies: this.say(message.chatJid, unheard) };
    }
    const echo = heardEcho(transcript);
    if (echo) this.pendingVoice = this.say(message.chatJid, echo);
    return { message: { ...message, text: transcript.text, audio: null }, transcript };
  }

  /**
   * A shaky voice note must not submit or cancel a filled form on its own. The student types
   * the yes or cancel instead.
   */
  private unsureVoiceDecision(message: InboundMessage, voice: Transcript): Reply[] | null {
    if (voice.confidence >= LOW_CONFIDENCE) return null;
    const running = this.deps.store.latestByStatus(message.senderJid, "running");
    if (!running?.runId || running.userJid !== message.senderJid || !isHeldFill(running.runId)) return null;
    const text = message.text.trim();
    if (!isApproval(text) && !isExplicitCancel(text)) return null;
    this.pendingVoice = [];
    return this.say(
      message.chatJid,
      `${heardLine(voice.text)}\nI'm not fully sure I heard that right. Type *good* to submit or *cancel* to stop.`,
    );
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

  /** Types for the whole answer, and keeps typing if that answer started a WebTools run. */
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

  private holdRun(application: { id: string; userJid: string; sourceChatJid?: string }): void {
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

  private readonly lastSaid = new Map<string, string>();

  private say(jid: string, text: string, prompt?: ReplyPrompt): Reply[] {
    const choices = prompt ? flattenChoices(prompt) : [];
    const rendered = choices.length > 0 ? withNumbers(text, choices) : text;
    const previous = this.lastSaid.get(jid) ?? "";
    const distinct = avoidRepeat(previous, rendered);
    const next = distinct === rendered || choices.length === 0 ? distinct : withNumbers(distinct, choices);
    const final = avoidRepeat(previous, next);
    this.lastSaid.set(jid, final);
    if (choices.length === 0) return [{ jid, text: final }];
    return [{ jid, text: final, prompt }];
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
    const used = this.deps.store.applyUsesSince(userJid, startOfZonedDay(now, this.zoneFor(userJid)));
    return `${text}\n${triesLeftLine(used, this.deps.config.applyDailyPerUser)}`;
  }

  private languageFor(userJid: string): StudentLanguage {
    const turns = this.deps.store.recentChat(userJid);
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const turn = turns[index];
      if (turn?.role === "user" && turn.content.trim()) return detectLanguage(turn.content);
    }
    return "en";
  }

  private scheduleSavedJob(
    userJid: string,
    job: {
      title: string;
      company: string;
      url: string;
      place: string;
      deadlineText: string;
      appliedAt: number | null;
    },
  ): void {
    this.deps.store.insertReminders(
      planReminders({
        userJid,
        title: job.title,
        company: job.company,
        url: job.url,
        place: job.place,
        deadlineText: job.deadlineText,
        appliedAt: job.appliedAt,
        now: this.now(),
        timeZone: this.zoneFor(userJid),
        language: this.languageFor(userJid),
      }),
      this.now(),
    );
  }

  private reminderCardReplies(userJid?: string): Reply[] {
    return this.deps.store.takeUnsentReminderCards(userJid).map((reminder) => {
      const card = calendarCard(reminder);
      return {
        jid: reminder.userJid,
        text: eventIntro(reminder),
        event: {
          name: card.name,
          description: card.description,
          startMs: card.startMs,
          endMs: card.endMs,
        },
      };
    });
  }

  private dueReminderReplies(): Reply[] {
    const due = this.deps.store.claimDueReminders(this.now(), REMINDER_GRACE_MS);
    const replies: Reply[] = [];
    for (const reminder of due) {
      const prompt = reminderPrompt();
      const reply = this.say(reminder.userJid, fireText(reminder), prompt)[0];
      if (!reply) continue;
      replies.push(reply);
      this.choices.remember(reply.jid, reminder.userJid, flattenChoices(prompt), this.now());
    }
    return replies;
  }

  private async locationReply(
    chatJid: string,
    userJid: string,
    job: { title: string; siteName: string; url: string; place: string; workplace: string },
  ): Promise<Reply | null> {
    if (!this.deps.geocode || !shouldPin(job.workplace, job.place)) return null;
    const jobKey = reminderJobKey(job.url, job.title, job.siteName);
    if (this.deps.store.pinSent(userJid, jobKey)) return null;
    let hit: GeoHit | null = null;
    try {
      hit = await this.deps.geocode(job.place);
    } catch {
      this.deps.log.warn("Geocode failed.");
      return null;
    }
    if (!hit) return null;
    this.deps.store.rememberPin(userJid, jobKey, this.now());
    return {
      jid: chatJid,
      text: "",
      location: {
        latitude: hit.latitude,
        longitude: hit.longitude,
        name: job.siteName || hit.name,
        address: hit.address || job.place,
      },
    };
  }

  private zoneFor(userJid: string): string {
    const profile = this.deps.store.getProfile(userJid);
    return quotaZoneFor({
      userJid,
      country: profile?.basedCountry ?? "",
      phone: profile?.phone ?? "",
      ownerJid: this.deps.config.ownerJid,
      ownerPhone: this.deps.config.ownerPhone,
    });
  }

  private applySettings(): ApplySessionSettings {
    return {
      sessionMinutes: this.deps.config.applySessionMinutes,
      dailyPerUser: this.deps.config.applyDailyPerUser,
      concurrency: this.deps.config.applyConcurrency,
      proxyCountry: this.deps.config.proxyCountry,
      publicBase: this.deps.config.cvPublicBase,
      ownerJid: this.deps.config.ownerJid,
      ownerPhone: this.deps.config.ownerPhone,
    };
  }

  private queueInput(now: number) {
    return {
      store: this.deps.store,
      now,
      settings: this.applySettings(),
      vault: this.deps.vault,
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

  private setMorningPicks(message: InboundMessage, enabled: boolean): Reply[] {
    this.deps.store.setMorningPicks(message.senderJid, enabled, this.now());
    if (!enabled) return this.say(message.chatJid, "Morning picks are off. Reply *morning picks on* any time to get them again.");
    const profile = this.deps.store.getProfile(message.senderJid);
    const hasRoles = Boolean(profile?.targetRoles?.trim() || profile?.field.trim());
    const text = hasRoles
      ? "Morning picks are on. Around 8:30 each morning I'll send up to 5 fresh startups or roles that fit you."
      : "Morning picks are on. Tell me the roles you want first, like *set my target roles to data analyst*, and I'll start sending them around 8:30 each morning.";
    return this.say(message.chatJid, text);
  }

  /** Runs in the background so the WhatsApp poll loop never waits on the staggered sends. */
  private maybeMorningPicks(): void {
    const morning = this.deps.morning;
    if (!morning || !morning.enabled() || this.morningRunning || !this.deps.deliverNow) return;
    const now = this.now();
    if (now - this.morningCheckedAt < MORNING_CHECK_MS) return;
    this.morningCheckedAt = now;
    this.morningRunning = true;
    void this.sendMorningPicks(morning, now)
      .catch((error) => this.deps.log.warn(`Morning picks failed: ${error instanceof Error ? error.message : "error"}`))
      .finally(() => {
        this.morningRunning = false;
      });
  }

  async sendMorningPicks(morning: MorningPicks, now: number): Promise<number> {
    const plan = await morning.plan(now, { dueOnly: true, limit: MORNING_SENDS_PER_RUN });
    let sent = 0;
    for (const item of plan.planned) {
      // Claim the day first, so a crash or a second process never sends the same morning twice.
      if (!this.deps.store.claimMorningDay(item.userJid, item.day, this.now())) continue;
      if (sent > 0) await (this.deps.sleep ?? delay)(announceGapMs(this.unitRandom()));
      await this.deps.deliverNow?.([{ jid: item.userJid, text: clip(toWhatsAppMarkdown(item.text)) }]);
      this.deps.store.rememberMorningSeen(item.userJid, item.picks.map((pick) => pick.key), this.now());
      sent += 1;
    }
    if (plan.planned.length > 0 || sent > 0) {
      this.deps.log.info(`Morning picks sent=${sent} skipped=${plan.skipped.length} queries=${plan.queriesUsed}/${plan.queryCap}`);
    }
    return sent;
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

function boardNeedsFields(url: string): boolean {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return false;
  }
  return host.endsWith(".workable.com") || host.endsWith(".ashbyhq.com") || host.endsWith(".greenhouse.io") || host.endsWith(".lever.co") || host === "jobs.ashbyhq.com";
}

function neededKey(label: string): "phone" | "cv" | "other" {
  const text = label.trim().toLowerCase();
  if (text === "phone") return "phone";
  if (text === "cv") return "cv";
  return "other";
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

function imageSessionId(runId: string): string {
  if (isBrowserRun(runId)) return browserRunId(runId);
  if (isHeldFill(runId) || isHeldQuestion(runId)) return heldSessionId(runId);
  if (isSignInWait(runId) || isSignInReady(runId)) return signInSessionId(runId);
  return runId;
}

/** Phone and CV are only asked when they are not already on the profile. */
function labelStillMissing(label: string, profile: { phone: string; cvToken: string; cvUrl: string } | null): boolean {
  const key = label.trim().toLowerCase();
  if (key === "cv") return !hasCvOnFile(profile);
  if (key === "phone") return (profile?.phone.replace(/\D/g, "").length ?? 0) < 8;
  return true;
}

function signInOpenFailure(error: unknown): string {
  if (!error || typeof error !== "object") return "Sign-in skipped: session create error.";
  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  if (name === "TimeoutError" || name === "AbortError" || /timeout/i.test(message)) return "Sign-in skipped: timeout.";
  return "Sign-in skipped: session create error.";
}

function submissionBlocker(snapshot: RunSnapshot): "login" | "captcha" | "account" | null {
  const parsed = readApplicationResult(snapshot.result);
  if (parsed.submitted === true) return null;
  return applyBlocker(parsed) ?? applyBlocker({ confirmation: snapshot.errorMessage ?? "", notes: "", screenshot: "" });
}

const NO_ANSWERS_READ = "I couldn't match that to the questions. Send one answer per line, in the same order.";
const NO_ANSWER_READ = "I couldn't read an answer to that one.";

function hasAnswers(answered: { draft: ProfileDraft; extras: Record<string, string> }): boolean {
  return (
    Object.values(answered.draft).some((value) => value !== undefined && value !== null && String(value).trim() !== "") ||
    Object.values(answered.extras).some((value) => value.trim() !== "")
  );
}

/**
 * Reads a reply while form questions are open, one at a time. A poll vote or a typed option
 * answers its question; a labeled reply or a clear list answers several at once; anything else
 * answers only the first open question. A typed reply that fits none of a choice question's
 * options asks that question again.
 */
export function readFieldReply(
  text: string,
  missing: readonly NeededField[],
): { answered: { draft: ProfileDraft; extras: Record<string, string> } } | { reask: string; choices?: string[] | null } {
  const current = missing[0];
  if (!current) return { answered: { draft: {}, extras: {} } };
  if ((current.options?.length ?? 0) > LONG_OPTION_LIST && isOtherOption(text)) {
    return { reask: "Type your answer and I'll match it to the form's list.\n\n", choices: null };
  }
  const vote = optionVote(text, missing);
  if (vote) return { answered: vote };
  if (missing.length > 1) {
    const many = looksLikeAnswerList(text, missing.length) ? answersFrom(text, missing) : answersFrom(text.replace(/\r?\n+/g, " | "), missing);
    if (hasAnswers(many)) return { answered: many };
  }
  const draft: ProfileDraft = {};
  const extras: Record<string, string> = {};
  const options = current.options ?? [];
  // "Other" on a poll whose form has no Other option: the student types their own answer.
  if (options.length >= 2 && isOtherOption(text) && (options.length > LONG_OPTION_LIST || !options.some(isOtherOption))) {
    return { reask: "Type your answer and I'll match it to the form's list.\n\n", choices: null };
  }
  if (options.length > LONG_OPTION_LIST) {
    const hits = matchOptions(text, options);
    if (hits.length === 1) {
      applyAnswer(current, hits[0]!, draft, extras);
      return { answered: { draft, extras } };
    }
    if (hits.length === 0) return { reask: `I couldn't find "${text.trim().slice(0, 60)}" in the form's list.\n\n`, choices: null };
    if (hits.length <= LONG_OPTION_LIST - 1) return { reask: "A few options fit. Pick yours:\n\n", choices: hits };
    return { reask: "That fits too many options. Type a bit more.\n\n", choices: null };
  }
  if (options.length >= 2) {
    const picked = numberedOption(current, text) ?? matchFieldOption(current, text);
    if (!picked) return { reask: "That isn't one of the choices for this one.\n\n" };
    applyAnswer(current, picked, draft, extras);
    return { answered: { draft, extras } };
  }
  if (looksLikeRequest(text)) return { reask: `${NO_ANSWER_READ}\n\n` };
  const one = answersFrom(text, [current]);
  if (!hasAnswers(one)) return { reask: `${NO_ANSWER_READ}\n\n` };
  return { answered: one };
}

/**
 * A reply to a live form question. Short lists go to the form as typed (the filler fits them).
 * A long list (country codes) is matched here: one hit is the answer, a few hits get a poll of
 * just those, none or too many ask for a clearer answer. "Other" on a poll whose form has no
 * Other option asks the student to type their answer.
 */
export function resolveHeldChoice(text: string, options: readonly string[]): { value: string } | { reply: string; choices?: string[] } {
  const typed = text.trim();
  if (options.length < 2) return { value: typed };
  // On a long list the student never saw the form's own Other, so "Other" means "let me type it".
  if (isOtherOption(typed) && (options.length > LONG_OPTION_LIST || !options.some(isOtherOption))) {
    return { reply: "Type your answer and I'll match it to the form's list for" };
  }
  if (options.length <= LONG_OPTION_LIST) {
    // "1" picks the option shown with that number.
    const numbered = /^\d{1,2}$/.exec(typed);
    if (numbered) {
      const picked = options[Number(numbered[0]) - 1];
      if (picked) return { value: picked };
    }
    const hits = matchOptions(typed, options);
    if (hits.length === 1) return { value: hits[0]! };
    if (hits.length > 1) return { reply: "A few options fit. Pick yours for", choices: hits };
    return { value: typed };
  }
  const hits = matchOptions(typed, options);
  if (hits.length === 1) return { value: hits[0]! };
  if (hits.length === 0) return { reply: `I couldn't find "${typed.slice(0, 60)}" in the form's list. Type it the usual way (for example "Nigeria" or "+234") for` };
  if (hits.length <= LONG_OPTION_LIST - 1) return { reply: "A few options fit. Pick yours for", choices: hits };
  return { reply: "That fits too many options. Type a bit more for" };
}

/** "2" (or "1, 3" for a multi-select) picks by the number shown next to each option. */
function numberedOption(field: NeededField, text: string): string | null {
  const trimmed = text.trim().replace(/[.!]+$/, "");
  if (!/^\d{1,2}(?:\s*(?:,|and|&)\s*\d{1,2})*$/i.test(trimmed)) return null;
  const shown = questionPrompt(fieldLabel(field), field.options ?? [], { multi: field.multi === true }).sections[0]?.choices ?? [];
  const numbers = trimmed.split(/\s*(?:,|and|&)\s*/i).map(Number);
  if (numbers.length > 1 && !field.multi) return null;
  const picked = numbers.map((n) => shown[n - 1]?.id);
  if (picked.some((item) => !item)) return null;
  return [...new Set(picked as string[])].join(", ");
}

/** "find me software jobs in lagos" while a question is open is a request, not the answer. */
function looksLikeRequest(text: string): boolean {
  return /\b(?:find|search|look(?:ing)? for|show me|get me|any (?:jobs?|internships?))\b/i.test(text) && hasSearchIntent(text);
}

function fieldsForIntake(intake: ApplyIntake): ApplyIntake["fields"] {
  if (!intake.cvDeclined) return intake.fields;
  return intake.fields.filter((field) => field.key !== "cv");
}

function summaryBind(applicationId: string): ReplyBind {
  return { kind: "summary", searchId: "", applicationId };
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

function firstHttpUrl(text: string): string {
  return text.match(/https?:\/\/[^\s)]+/i)?.[0] ?? "";
}

function readApplyAll(text: string): boolean {
  return /\bapply\s+to\s+all\b|\bapply\s+all\b|\ball\s+of\s+them\b|\bapply\s+to\s+everything\b/i.test(text.trim());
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
    roleWaived: false,
    locationWaived: false,
  };
}

/** A poll vote (or typed exact option) answers the one open choice question it belongs to. */
export function optionVote(
  text: string,
  fields: readonly NeededField[],
): { draft: Record<string, never>; extras: Record<string, string> } | null {
  const parts = text.split(/,\s*/).map((part) => part.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) return null;
  const owners = fields.filter((field) => {
    const options = (field.options ?? []).map((option) => option.toLowerCase());
    return options.length > 0 && parts.every((part) => options.includes(part));
  });
  if (owners.length !== 1) return null;
  const owner = owners[0]!;
  const exact = parts.map((part) => (owner.options ?? []).find((option) => option.toLowerCase() === part)!);
  return { draft: {}, extras: { [owner.label]: exact.join(", ") } };
}

/** The private CV link never goes into chat; the form shows it as the attached CV. */
export function hideCvLink(text: string, cvUrl: string): string {
  const url = cvUrl.trim();
  return url ? text.split(url).join("your CV (attached)") : text;
}

/** A saved level stands in for internship-or-job when the student didn't say. */
function levelType(level: string): "internship" | "job" | null {
  if (level === "intern") return "internship";
  if (level === "entry" || level === "graduate") return "job";
  return null;
}

/** Replies that mean the student didn't get what they asked for. */
const PROBLEM_REPLY =
  /\b(?:isn't working|not working|couldn't|could not|can't find|failed|went wrong|hit an error|try again|isn't available|not available|expired|no results|nothing (?:matched|found)|took too long|out of lookups|isn't set up)\b/i;

function turnIntent(text: string): string {
  try {
    const command = parseCommand(text ?? "");
    return command.type === "unknown" ? "chat" : command.type;
  } catch {
    return "chat";
  }
}

/** The site sent a one-time code to the student's inbox after Submit. */
export function heldCodeLead(site: string, email: string): string {
  const inbox = email.trim() ? ` to ${email.trim()}` : " to your email";
  return `${site} sent a verification code${inbox} before it accepts your application. Nothing is confirmed yet. Send me the code here (check spam too) and I'll put it in.`;
}
