import "./log-filter.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ExaClient } from "./exa/client.js";
import { ExaWeb } from "./exa/web.js";
import { adminId } from "./admin/profiles.js";
import { MorningPicks, previewBody } from "./picks/morning.js";
import { quotaZoneFor } from "./time/zone.js";
import { readMountPoints, storageStatus, storageWarning } from "./storage-check.js";
import { modelAnswerReader } from "./jobs/missing-answers.js";
import { modelProfileReader } from "./profile/statements.js";
import { diagnosePeopleSearch } from "./people/context-dev.js";
import { diagnoseExaPeopleSearch } from "./people/exa-people.js";
import { setEventSink, tapLogger } from "./report/events.js";
import { buildReport } from "./report/report.js";
import { join } from "node:path";
import type { Server } from "node:http";
import type { MeAccount } from "./web/me.js";

import QRCode from "qrcode";

import { assertNever } from "./assert-never.js";
import { KngfshrBot } from "./bot.js";
import { TinyBrowserFiller } from "./tinybrowser/filler.js";
import { TinyBrowserDaemon } from "./tinybrowser/daemon.js";
import { LiveDesktop } from "./browser/live-desktop.js";
import { LiveView } from "./browser/live-view.js";
import { AgentBrowserLive } from "./tinybrowser/agent-browser.js";
import { ChatBrowserModel } from "./agent/model.js";
import { ApplyBrowsers } from "./jobs/apply-browsers.js";
import { HttpChatClient } from "./chat/client.js";
import { CareerGuide } from "./chat/converse.js";
import { BUILTIN_PERSONA, loadPersona, systemPrompt } from "./chat/persona.js";
import { routeIntent } from "./chat/intent.js";
import { runStudentTool } from "./chat/tools.js";
import { chatStartupLine, googleRedirectUri, interactiveSendMode, loadEnvFile, readConfig, whatsAppLoginIssue, xSourceLine, type AppConfig } from "./config.js";
import { CvVault } from "./cv/files.js";
import { NominatimGeocoder } from "./geo/nominatim.js";
import { PairBoard, startCvHost } from "./cv/host.js";
import { OutreachRepo } from "./outreach/repo.js";
import { parseEncKey } from "./outreach/crypto.js";
import { outreachLookups } from "./outreach/lookups.js";
import { outreachEnabled } from "./outreach/mailer.js";
import { interpretCvText } from "./cv/interpret.js";
import { llamaParseText } from "./cv/llamaparse.js";
import { readCvText } from "./cv/read.js";
import { HttpDecisionClient } from "./decision/client.js";
import { FallbackDecisionClient, type DecisionProviderAttempt } from "./decision/session.js";
import { classifyPosting, classifyText } from "./decision/classify.js";
import { steerRun } from "./decision/steer.js";
import type { DecisionCache, DecisionClient } from "./decision/types.js";
import { browserRunId, isBrowserRun } from "./jobs/browser-apply.js";
import { loadStickerPack } from "./stickers/pack.js";
import { transcribeVoice } from "./voice/deepgram.js";
import { createLogger } from "./logger.js";
import { PresenceController } from "./presence.js";
import { DecisionRanker } from "./rank/decision-ranker.js";
import { OutboundGate, RateLimiter } from "./rate-limit.js";
import { recentDecisions, recentSearches } from "./jobs/diagnostics.js";
import { modelJev } from "./jev/model.js";
import { emptyCounts, type TrafficSnapshot } from "./stats/traffic.js";
import { HttpSourceClient } from "./sources/http-client.js";
import { CatalogRefresher } from "./sources/refresh.js";
import { createSource, DEFAULT_SOURCE_SPECS, loadSourceSpecs } from "./sources/registry.js";
import type { SourceSpec } from "./sources/types.js";
import { Store } from "./store.js";
import { NoWebTools, type WebTools } from "./web/tools.js";
import { modelSlotReader } from "./jobs/slot-model.js";
import { metaCacheFile, startMetaCacheRefresh } from "./jobs/slow-board.js";
import type { Logger, Reply } from "./types.js";
import { backupAndClearAuth } from "./whatsapp/auth-reset.js";
import { createBaileysSocket } from "./whatsapp/baileys-socket.js";
import { runConnection, type WaSocket } from "./whatsapp/connection.js";
import { RenderBook } from "./whatsapp/interactive.js";
import { downloadWhatsAppDocument } from "./whatsapp/media.js";
import type { RawInbound } from "./whatsapp/normalize.js";

async function main(): Promise<void> {
  loadEnvFile(".env");
  let config: AppConfig;
  try {
    config = readConfig(process.env);
  } catch (error) {
    await serveHealthAfterConfigError(error);
    return;
  }
  const log = tapLogger(createLogger(config.logLevel));
  if (config.exaApiKey) {
    log.info("Exa is on for search, page reads, and extraction.");
  } else {
    log.warn("EXA_API_KEY is empty. Public career-page APIs still refresh. Search and page reads need EXA_API_KEY.");
  }
  const decisions = openDecisionClient(config, (message) => log.warn(message));
  if (decisions) log.info(`Decision scoring is on via ${config.decision.provider}.`);
  else log.info("Decision scoring is off. Ranking uses the local rules.");
  if (config.llamaApiKey) log.info("LlamaParse is on.");
  else log.info("LlamaParse is off. PDFs, DOCX, and OCR still read a CV locally.");
  if (config.deepgramApiKey) log.info(`Deepgram is on for voice notes (${config.deepgramLanguage || "auto language"}).`);
  else log.warn("Deepgram is off. Voice notes get a type-it reply until DEEPGRAM_API_KEY is set.");
  log.info(chatStartupLine(config));
  log.info(xSourceLine(Boolean(config.xBearerToken)));
  const loginIssue = whatsAppLoginIssue(config);
  if (loginIssue) log.warn(loginIssue);
  for (const invite of config.inviteWarnings) {
    log.warn(`Ignoring GROUP_INVITES entry that is not a WhatsApp invite: ${invite}`);
  }
  mkdirSync(config.authDir, { recursive: true });
  mkdirSync(config.cvDir, { recursive: true });
  const held: { store: Store | null; morning: MorningPicks | null } = { store: null, morning: null };
  setEventSink((event) => held.store?.recordEvent(event, Date.now()));
  const outreachGate: { repo: OutreachRepo | null } = { repo: null };
  const exaClient = config.exaApiKey ? new ExaClient({ apiKey: config.exaApiKey, log }) : null;
  const web: WebTools = exaClient ? new ExaWeb({ exa: exaClient, log }) : new NoWebTools();
  const vault = new CvVault(config.cvDir);
  const pairing = new PairBoard();
  let cvServer: Server | null = null;
  let current: WaSocket | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  let slowRefresh: { stop: () => void } | null = null;
  const stopped = { value: false };
  let stopping = false;
  const shutdown = (signal: "SIGINT" | "SIGTERM") => {
    if (stopping) return;
    stopping = true;
    stopped.value = true;
    log.info(`Received ${signal}. Closing WhatsApp.`);
    if (refreshTimer) clearInterval(refreshTimer);
    slowRefresh?.stop();
    current?.end(new Error("shutdown"));
  };
  const storage = storageStatus(process.env, config.authDir, readMountPoints());
  const storageNote = storageWarning(storage);
  if (storageNote) log.warn(storageNote);
  else if (storage.onRender) log.info(`WhatsApp auth is on the ${storage.authMount} disk.`);
  process.on("SIGINT", () => shutdown("SIGINT"));
  // One-time !login links for the account page. The host consumes one and sets a signed cookie.
  const meTokens = new Map<string, { jid: string; expiresAt: number }>();
  const meBase = (config.cvPublicBase || process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, "");
  const liveEnabled = (process.env.TINYBROWSER_LIVE ?? "").trim() === "1";
  const liveDesktop = liveEnabled ? new LiveDesktop({ log }) : null;
  const liveView = liveDesktop ? new LiveView({ log, desktop: liveDesktop, publicBaseUrl: meBase }) : null;
  const avatars = new Map<string, string>();
  const loginLink = async (userJid: string): Promise<string | null> => {
    if (!meBase) return null;
    const avatar = await (current as unknown as { profilePictureUrl?: (jid: string, type?: "image") => Promise<string | undefined> } | null)?.profilePictureUrl?.(userJid, "image").catch(() => undefined);
    if (avatar) avatars.set(userJid, avatar);
    const token = randomBytes(24).toString("base64url");
    meTokens.set(token, { jid: userJid, expiresAt: Date.now() + 10 * 60_000 });
    return `${meBase}/me?token=${token}`;
  };
  const consumeMeToken = (token: string): string | null => {
    const hit = meTokens.get(token);
    meTokens.delete(token);
    return hit && hit.expiresAt > Date.now() ? hit.jid : null;
  };
  const readMeAccount = (jid: string): MeAccount | null => {
    const store = held.store;
    const profile = store?.getProfile(jid);
    if (!store || !profile) return null;
    return {
      name: profile.name,
      phone: profile.phone,
      email: profile.email,
      school: "",
      course: profile.field,
      level: profile.education,
      graduation: profile.studyYear ? String(profile.studyYear) : "",
      city: "",
      skills: profile.skills,
      cvFileName: profile.cvFileName,
      applications: store.listApplications(jid, 1000).length,
      avatarUrl: avatars.get(jid) ?? "",
    };
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  try {
    const hosted = await startCvHost({
      host: config.cvHost,
      port: config.cvPort,
      pairToken: config.pairToken,
      pair: pairing,
      dashboardToken: config.dashboardToken,
      ...(config.adminToken ? { me: { consumeToken: consumeMeToken, read: readMeAccount, secret: config.adminToken } } : {}),
      adminToken: config.adminToken,
      admin: () => held.store ?? null,
      report: (days) => {
        const store = held.store;
        if (!store) return null;
        const now = Date.now();
        const built = buildReport(store.reportRows(now - 2 * days * 86_400_000), now, days);
        const repo = outreachGate.repo;
        return repo ? { ...built, outreach: repo.totals(now - days * 86_400_000) } : built;
      },
      morningPreview: async () => {
        const morning = held.morning;
        if (!morning) return null;
        const now = Date.now();
        const plan = await morning.plan(now, { dueOnly: false, limit: 25 });
        return previewBody(plan, now, adminId, { enabled: config.morningPicks, hasExa: Boolean(exaClient) });
      },
      outreach: (days) => {
        const repo = outreachGate.repo;
        if (!repo) return null;
        const since = Date.now() - days * 86_400_000;
        return { days, enabled: outreachEnabled(config), totals: repo.totals(since), daily: repo.dailyCounts(since) };
      },
      contextDevDiag: () => diagnosePeopleSearch({ apiKey: config.contextDevApiKey }),
      peopleDiag: () => diagnoseExaPeopleSearch({ exa: exaClient }),
      storage: () => storage,
      live: liveView ?? undefined,
      dashboard: () => ({
        ...(held.store ? held.store.trafficSnapshot(Date.now()) : blankTraffic()),
        searches: recentSearches(),
        decisions: recentDecisions(),
      }),
      resolve: (token) => {
        const file = vault.fileFor(token);
        const owner = held.store?.profileByCvToken(token);
        if (!file || !owner) return null;
        return { path: file.path, mime: file.mime, fileName: owner.fileName };
      },
      google: {
        clientId: config.googleOauthClientId,
        clientSecret: config.googleOauthClientSecret,
        redirectUri: googleRedirectUri(config),
        repo: () => outreachGate.repo,
      },
    });
    cvServer = hosted.server;
    const dashboard = config.dashboardToken ? " Dashboard: /dashboard." : "";
    log.info(`CV files are available on http://${config.cvHost}:${hosted.port}/cv/<token>. Public page: /. Health check: /healthz.${dashboard}`);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "error";
    if (config.listenRequired) {
      log.error(`The HTTP server did not bind ${config.cvHost}:${config.cvPort} (${code}).`);
      throw error;
    }
    log.warn(`The CV file server did not start (${code}). A saved CV can still fill a form when CV_PUBLIC_BASE is unset.`);
  }
  let opened: Store;
  try {
    opened = Store.open(config.databasePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : "database error";
    log.warn(`The database at ${config.databasePath} did not open (${message}). WhatsApp is off.`);
    if (!cvServer || !config.listenRequired) throw error;
    log.warn("The health check stays up.");
    await waitUntilStopped(stopped);
    cvServer.close();
    return;
  }
  held.store = opened;
  held.morning = new MorningPicks({
    store: opened,
    exa: exaClient,
    // The preview stays readable with MORNING_PICKS=off; only the daily send honours the switch.
    enabled: true,
    maxQueriesPerDay: config.morningPicksMaxQueries,
    zoneFor: (userJid) => {
      const profile = opened.getProfile(userJid);
      return quotaZoneFor({ userJid, country: profile?.basedCountry ?? "", phone: profile?.phone ?? "", ownerJid: config.ownerJid, ownerPhone: config.ownerPhone });
    },
    log,
  });
  log.info(
    !exaClient
      ? "Morning picks are off: set EXA_API_KEY."
      : config.morningPicks
        ? `Morning picks are on (about 8:30 local, at most ${config.morningPicksMaxQueries} Exa searches a day).`
        : "Morning picks are off (MORNING_PICKS=off).",
  );
  const store = opened;
  const outreachKey = parseEncKey(process.env.OUTREACH_ENC_KEY);
  const outreachRepo = OutreachRepo.open(join(config.dataDir, "outreach.sqlite"), outreachKey);
  if (!outreachEnabled(config)) log.info("Outreach email is off until GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are set.");
  else if (!outreachKey) log.info("Outreach email is off until OUTREACH_ENC_KEY is set (32 bytes, base64 or hex).");
  else log.info("Outreach email is on: students send from their own Gmail.");
  outreachGate.repo = outreachRepo;
  
  // Form fill runs in the local tinybrowser daemon. A login wall gets the guided handoff.
  // Cheap reads (page content, Apply-click capture) use Blood Browser when it is configured;
  // otherwise they fall back to the fill browser. See .env.example (BLOOD_BROWSER_*).
  const bloodBrowserOn = ["BLOOD_BROWSER_BIN", "BLOOD_BROWSER_CDP_URL"].some((key) => (process.env[key] ?? "").trim() !== "");
  const agentBrowserOn = (process.env.AGENT_BROWSER ?? "").trim() === "1";
  const agentLive =
    agentBrowserOn && liveDesktop && liveView && meBase
      ? new AgentBrowserLive({
          log,
          desktop: liveDesktop,
          live: liveView,
          publicBaseUrl: meBase,
          cdpPort: Number((process.env.TINYBROWSER_PORT ?? "9222").trim()) || 9222,
          ensureBrowser: () => fillerWarm(),
        })
      : null;
  const filler = new TinyBrowserFiller({
    log,
    // Same browser serves the student's live page so a captcha/sign-in is solved on the exact tab.
    daemon: liveDesktop ? new TinyBrowserDaemon({ log, live: liveDesktop }) : undefined,
    // When the deterministic fill stops, the chat model gets one bounded try on the same page.
    agentModel: () =>
      chatClient
        ? new ChatBrowserModel(
            (input) => chatClient.complete({ ...input, tools: [] }).then((reply) => ({ content: reply.content })),
            { thinking: config.chat.agentThinking },
          )
        : null,
    readDaemon: bloodBrowserOn ? new TinyBrowserDaemon({ log, engine: "blood-browser" }) : null,
    live: liveView && meBase ? { view: liveView, publicBaseUrl: meBase } : null,
  });
  async function fillerWarm(): Promise<void> {
    await filler.warm();
  }
  const browser = new ApplyBrowsers(filler, agentLive ?? filler);
  // Warm the daemon and CDP connection now, so the first application does not pay the startup cost.
  void filler.warm();
  const stickers = loadStickerPack([join(config.dataDir, "stickers"), join(process.cwd(), "stickers")]);
  if (stickers.length > 0) log.info(`Sticker pack has ${stickers.length} stickers.`);
  const pendingDocs = new Map<string, RawInbound>();
  let botJids: string[] = [];

  const sources = loadSources(config.sourcesFile, (message) => log.warn(message)).map((item) => createSource(item));
  const decisionCache: DecisionCache = {
    read: (key, now, ttlMs) => store.readDecision(key, now, ttlMs),
    write: (input) => store.writeDecision(input),
  };
  const refresher = new CatalogRefresher({
    store,
    client: new HttpSourceClient({
      // Exa is pay-per-call, not WebTools credits: discovery and blocked boards use it, capped and cached.
      exa: config.exaApiKey ? web : null,
    }),
    sources,
    log,
    clock: { now: () => Date.now() },
    classify: decisions
      ? (posting) => classifyPosting(posting, decisions, decisionCache, config.decision, Date.now())
      : undefined,
  });
  let refreshTail: Promise<void> = Promise.resolve();
  const runRefresh = () => {
    refreshTail = refreshTail
      .then(() => refresher.refresh())
      .catch((error: unknown) => {
        log.warn(`Catalog refresh failed: ${error instanceof Error ? error.name : "error"}`);
      });
  };
  runRefresh();
  refreshTimer = config.refreshMs > 0 ? setInterval(runRefresh, config.refreshMs) : undefined;
  slowRefresh = startMetaCacheRefresh({
    file: metaCacheFile(config.dataDir),
    scrape: config.exaApiKey && process.env.BACKGROUND_SCRAPE === "on" ? (url) => web.scrapeMetaJobs?.(url) ?? Promise.resolve("") : null,
    log,
  });

  const ranker = new DecisionRanker({
    client: decisions,
    cache: decisionCache,
    thresholds: config.decision,
    candidates: config.decision.candidates,
    log,
  });
  const limiter = new RateLimiter();
  const interactive = new RenderBook();
  const chatClient = openChatClient(config, (message) => log.warn(message));
  const chat = openCareerGuide(
    config,
    store,
    ranker,
    limiter,
    web,
    vault,
    decisions,
    decisionCache,
    chatClient,
    log,
    browser,
  );
  let deliverNow: (replies: Reply[]) => Promise<void> = async () => {};
  let socketPresence: {
    markRead: (message: Parameters<PresenceController["markRead"]>[0]) => Promise<void>;
    update: (jid: string, presence: "composing" | "paused") => Promise<void>;
  } = {
    markRead: async () => {},
    update: async () => {},
  };
  const presence = new PresenceController({
    readReceipts: config.readReceipts,
    typingIndicator: config.typingIndicator,
    markRead: (message) => socketPresence.markRead(message),
    update: (jid, kind) => socketPresence.update(jid, kind),
  });
  const geocoder = new NominatimGeocoder({
    fetchImpl: fetch,
    cache: {
      get: (query) => store.readGeocode(query),
      set: (query, hit, now) => store.writeGeocode(query, hit, now),
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  });
  const bot = new KngfshrBot({
    store,
    exa: exaClient,
    web: web,
    ranker,
    limiter,
    clock: { now: () => Date.now() },
    config,
    log,
    deliverNow: (replies) => deliverNow(replies),
    morning: config.morningPicks ? held.morning : null,
    readSlots: chatClient ? modelSlotReader(chatClient) : undefined,
    readAnswers: chatClient ? modelAnswerReader(chatClient) : undefined,
    readProfile: chatClient ? modelProfileReader(chatClient) : undefined,
    jev: chatClient ? modelJev(chatClient) : undefined,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    geocode: (query) => geocoder.geocode(query),
    outreach: {
      repo: outreachRepo,
      contactsPath: join(config.dataDir, "yc-contacts.json"),
      lookups: outreachLookups({ contextDevApiKey: config.contextDevApiKey, exa: exaClient }),
    },
    interactive,
    presence,
    loginLink,
    acceptInvite: async (code) => {
      if (!current) throw new Error("WhatsApp is not connected yet.");
      const groupJid = await current.groupAcceptInvite(code);
      if (!groupJid) throw new Error("WhatsApp did not accept the invite.");
    },
    downloadDocument: async (messageId) => {
      const raw = pendingDocs.get(messageId);
      pendingDocs.delete(messageId);
      if (!raw) throw new Error("Document is no longer available");
      return downloadWhatsAppDocument(raw, current?.updateMediaMessage, {
        log: (message) => log.info(message),
      });
    },
    browser,
    stickers,
    transcribeVoice: config.deepgramApiKey
      ? (bytes, mime) =>
          transcribeVoice({
            apiKey: config.deepgramApiKey,
            bytes,
            mime,
            language: config.deepgramLanguage,
            log: (level, line) => (level === "warn" ? log.warn(line) : log.info(line)),
          })
      : null,
    readCvText: async (bytes, kind) => {
      if (config.llamaApiKey) {
        const parsed = await llamaParseText({
          apiKey: config.llamaApiKey,
          bytes,
          fileName: `cv.${kind}`,
          mime: cvMime(kind),
        });
        if (parsed) return parsed;
      }
      return readCvText(bytes, kind, { log: (message) => log.info(message) });
    },
    extractCv: chatClient ? (text) => interpretCvText(text, chatClient) : undefined,
    vault,
    decisions: decisions
      ? {
          classifyText: (text) => classifyText(text, decisions, decisionCache, config.decision, Date.now()),
          steerRun: (input) => steerRun(input, decisions, decisionCache, config.decision, Date.now()),
        }
      : undefined,
    router: {
      route: (text) => routeIntent(text, decisions, decisionCache, config.decision, Date.now()),
    },
    chat: chat ? { reply: (userJid, text, turn) => chat.reply(userJid, text, turn) } : undefined,
  });

  let loginMode: "qr" | "pairing" = config.authMode;
  if (loginIssue) {
    log.info(`kngfshr is up without WhatsApp (${config.authMode}). Auth: ${config.authDir}`);
  } else {
    log.info(`kngfshr starting (${loginMode} login). Auth: ${config.authDir}`);
  }
  try {
    if (loginIssue) {
      await waitUntilStopped(stopped);
    } else {
      await runConnection({
      createSocket: () =>
        createBaileysSocket(config.authDir, {
          authMode: loginMode,
          onLog: (level, message) => {
            if (level === "warn") log.warn(message);
            else log.info(message);
          },
        }),
      handleMessage: (message, jids) => bot.handle(message, jids),
      recordTraffic: (hit) => store.recordTraffic(hit),
      refresh: () => bot.refreshApplications(),
      authMode: loginMode,
      pairingPhone: config.pairingPhone,
      pairingCooldown: {
        get: () => {
          try {
            const until = Number(JSON.parse(readFileSync(`${config.authDir}.pairing-cooldown.json`, "utf8")).until);
            return Number.isFinite(until) ? until : 0;
          } catch {
            return 0;
          }
        },
        set: (until) => {
          try {
            writeFileSync(`${config.authDir}.pairing-cooldown.json`, JSON.stringify({ until }));
          } catch {
            // Memory still holds the cooldown for this process.
          }
        },
      },
      onLoggedOut: async () => {
        const backup = backupAndClearAuth(config.authDir);
        loginMode = "pairing";
        pairing.clear();
        if (backup) log.info(`Saved the logged-out WhatsApp session at ${backup}.`);
      },
      startupInvites: config.inviteCodes,
      inviteDelayMs: config.inviteDelayMs,
      pollMs: config.pollMs,
      gate: new OutboundGate(config.outboundMinGapMs, config.outboundMaxPerWindow, config.outboundWindowMs),
      reconnectBaseMs: config.reconnectBaseMs,
      reconnectMaxMs: config.reconnectMaxMs,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      shouldStop: () => stopped.value,
      onQr: (qr) => {
        void QRCode.toString(qr, { type: "terminal", small: true }).then((drawn) => {
          process.stdout.write(`\n${drawn}\nWhatsApp → Linked devices → Link a device. Scan this QR.\n`);
        });
      },
      onPairingCode: (code) => {
        pairing.set(code);
        process.stdout.write(
          `\nPairing code: ${code}\nOn your phone: WhatsApp → Linked devices → Link a device → Link with phone number instead.\nType the 8 characters. The hyphen is only a separator.\nIf the phone says the code is wrong, wait for a new code. Delete ${config.authDir} only after a real logout.\n`,
        );
        log.info(`Pairing code: ${code}`);
      },
      onReady: (userJid) => {
        pairing.clear();
        log.info(userJid ? "WhatsApp connected." : "WhatsApp connected without a user id.");
      },
      onLog: (level, message) => {
        if (level === "error") log.error(message);
        else if (level === "warn") log.warn(message);
        else log.info(message);
      },
      botJids: () => botJids,
      setBotJids: (jids) => {
        botJids = [...new Set(jids.filter(Boolean))];
      },
      noteSent: (id) => bot.rememberSent(id),
      noteBound: (messageId, chatJid, bind) => {
        bot.rememberSent(messageId);
        store.rememberOutbound({
          messageId,
          chatJid,
          kind: bind.kind,
          searchId: bind.searchId,
          applicationId: bind.applicationId,
          now: Date.now(),
        });
      },
      onSocket: (socket) => {
        current = socket;
      },
      bindDeliver: (deliver) => {
        deliverNow = deliver;
      },
      bindPresence: (actions) => {
        socketPresence = actions;
      },
      interactiveMode: interactiveSendMode(config),
      interactive,
      pollsEnabled: config.polls,
      chatPolls: (jid) => store.chatPollsEnabled(jid),
      pollStore: store,
      onDocument: (raw) => {
        const id = raw.key?.id;
        if (!id) return;
        pendingDocs.set(id, raw);
        if (pendingDocs.size <= 30) return;
        const oldest = pendingDocs.keys().next().value;
        if (oldest) pendingDocs.delete(oldest);
      },
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "kngfshr failed to start";
    log.error(message);
    if (!cvServer || !config.listenRequired) throw error;
    log.warn("Startup failed after /healthz was bound. The health check stays up and WhatsApp stays off.");
    await waitUntilStopped(stopped);
  } finally {
    if (refreshTimer) clearInterval(refreshTimer);
    slowRefresh?.stop();
    cvServer?.close();
    await refreshTail;
    store.close();
  }
}

function openCareerGuide(
  config: AppConfig,
  store: Store,
  ranker: DecisionRanker,
  limiter: RateLimiter,
  web: WebTools,
  vault: CvVault,
  decisions: DecisionClient | null,
  decisionCache: DecisionCache,
  client: HttpChatClient | null,
  log: Logger,
  browser: ApplyBrowsers,
): CareerGuide | null {
  if (!client) return null;
  let persona = BUILTIN_PERSONA;
  try {
    const loaded = loadPersona(config.chat.personaPath);
    if (loaded) persona = loaded;
  } catch {
    log.warn(`Could not read ${config.chat.personaPath}. Using the built-in persona.`);
  }
  return new CareerGuide({
    client,
    system: systemPrompt(persona, config.prefix),
    now: () => Date.now(),
    memory: {
      read: (userJid) => store.recentChat(userJid),
      append: (userJid, userText, assistantText, now) => store.appendChat(userJid, userText, assistantText, now),
    },
    runTool: (userJid, name, rawArguments, turn) =>
      runStudentTool(name, rawArguments, {
        userJid,
        store,
        ranker,
        limiter,
        config,
        now: Date.now(),
        web,
        browser,
        vault,
        classifyText: decisions
          ? (text) => classifyText(text, decisions, decisionCache, config.decision, Date.now())
          : null,
        audience: turn.audience,
        allowSubmit: turn.allowSubmit,
        allowDelete: turn.allowDelete,
        privateNotes: turn.privateNotes,
        language: turn.language,
        allowLinkCheck: turn.allowLinkCheck,
        utterance: turn.utterance,
        onLateSearch: turn.onLateSearch,
        log,
        cancelRunning: async () => {
          const running = store.latestByStatus(userJid, "running");
          if (!running?.runId) return;
          if (isBrowserRun(running.runId)) {
            await browser?.cancelApplication(browserRunId(running.runId));
            return;
          }
          // Only browser runs can be cancelled now.
        },
      }),
  });
}

function cvMime(kind: "pdf" | "docx" | "image"): string {
  switch (kind) {
    case "pdf":
      return "application/pdf";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "image":
      return "application/octet-stream";
    default:
      return assertNever(kind);
  }
}

function openChatClient(config: AppConfig, warn: (message: string) => void): HttpChatClient | null {
  if (!config.chat.nvidiaApiKey && !config.chat.openRouterApiKey) return null;
  return new HttpChatClient({
    nvidiaApiKey: config.chat.nvidiaApiKey,
    nvidiaModel: config.chat.nvidiaModel,
    llmModel: config.chat.llmModel,
    nimFallbackModels: config.chat.nimFallbackModels,
    llmBaseUrl: config.chat.llmBaseUrl,
    llmApiKey: config.chat.llmApiKey,
    enableThinking: config.chat.nvidiaEnableThinking,
    openRouterApiKey: config.chat.openRouterApiKey,
    openRouterModel: config.chat.openRouterModel,
    onFailure: warn,
  });
}

function openDecisionClient(config: AppConfig, warn: (message: string) => void): DecisionClient | null {
  const providers = decisionAttempts(config);
  if (providers.length === 0) return null;
  return new FallbackDecisionClient({ providers, log: warn });
}

function decisionAttempts(config: AppConfig): DecisionProviderAttempt[] {
  const order: DecisionProviderAttempt["name"][] = ["jev", "openrouter", "foundry"];
  const selected = config.decision.provider;
  if (selected === "off") return [];
  const start = order.indexOf(selected);
  const attempts: DecisionProviderAttempt[] = [];
  for (const name of order.slice(start)) {
    const client = decisionClient(config, name);
    if (client) attempts.push({ name, client });
  }
  return attempts;
}

function decisionClient(config: AppConfig, name: DecisionProviderAttempt["name"]): HttpDecisionClient | null {
  switch (name) {
    case "jev":
      if (!config.decision.jevApiKey) return null;
      return new HttpDecisionClient({
        provider: "jev",
        apiKey: config.decision.jevApiKey,
        model: config.decision.jevModel,
        endpoint: config.decision.jevBaseUrl,
      });
    case "openrouter":
      if (!config.decision.openRouterApiKey) return null;
      return new HttpDecisionClient({
        provider: "openrouter",
        apiKey: config.decision.openRouterApiKey,
        model: config.decision.model,
      });
    case "foundry":
      if (!config.decision.foundryEndpoint || !config.decision.foundryApiKey) return null;
      return new HttpDecisionClient({
        provider: "foundry",
        apiKey: config.decision.foundryApiKey,
        model: config.decision.foundryDeployment,
        endpoint: config.decision.foundryEndpoint,
      });
    default:
      return assertNever(name);
  }
}

function loadSources(path: string, warn: (message: string) => void): SourceSpec[] {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return loadSourceSpecs(parsed);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unreadable";
    warn(`Could not read ${path} (${detail}). Using the built-in source list.`);
    return DEFAULT_SOURCE_SPECS;
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "kngfshr failed to start";
  console.error(message);
  process.exitCode = 1;
});

async function serveHealthAfterConfigError(error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : "kngfshr failed to start";
  console.error(message);
  const port = Number((process.env.PORT ?? "").trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    process.exitCode = 1;
    return;
  }
  console.error(`Serving /healthz on 0.0.0.0:${port}. WhatsApp stays off until the configuration is valid.`);
  const hosted = await startCvHost({
    host: "0.0.0.0",
    port,
    resolve: () => null,
  });
  const stopped = { value: false };
  const stop = () => {
    stopped.value = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await waitUntilStopped(stopped);
  hosted.server.close();
}

function waitUntilStopped(stopped: { value: boolean }): Promise<void> {
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (!stopped.value) return;
      clearInterval(timer);
      resolve();
    }, 250);
  });
}

function blankTraffic(): TrafficSnapshot {
  return {
    users: 0,
    messages: 0,
    dms: 0,
    groups: 0,
    community: 0,
    today: emptyCounts(),
    week: emptyCounts(),
  };
}
