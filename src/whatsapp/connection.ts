import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { assertNever } from "../assert-never.js";
import { botJidsFromUser, jidUser, preferUserJid } from "../jid.js";
import { isCommunityGroup, type CommunitySignals, type TrafficHit } from "../stats/traffic.js";
import { readTarget, type OutboundPresence } from "../presence.js";
import { OutboundGate } from "../rate-limit.js";
import type { InboundMessage, Reply, ReplyQuote } from "../types.js";
import {
  choiceIdForVote,
  chooseSurface,
  interactiveWire,
  pollPayload,
  sentMessageId,
  withPollNote,
  type InteractiveMode,
  type PollCipher,
  type RenderBook,
  type StoredPoll,
} from "./interactive.js";
import { creatorJidForms, decodePollVote, nextPollAction, voterJidSeeds } from "./poll.js";
import { loadLinkPreview, type JobLinkPreview } from "./link-preview.js";
import { normalizeMessage, type RawInbound } from "./normalize.js";
import { formatPairingCode, normalizePairingPhone } from "./pairing.js";
import { nextReconnectDelay, shouldReconnect, statusCodeFrom } from "./reconnect.js";

/**
 * `connection.update` with `connecting` fires on the next tick, before the
 * socket can send. The pairing IQ has to wait until WhatsApp emits `qr`,
 * which means the pair-device handshake finished. A short settle keeps the
 * code from being issued before that handshake is actually accepted.
 */
const PAIRING_SETTLE_MS = 2_000;

/** Inbound older than this at delivery is a reconnect replay, not a new message. */
export const STALE_INBOUND_MS = 10 * 60_000;

/**
 * WhatsApp answers companion_hello with rate-overlimit after too many codes.
 * Every new request extends the block, so wait before asking again.
 */
export const PAIRING_RATE_LIMIT_MS = 30 * 60_000;
const pairingBlockedUntil = new WeakMap<object, number>();
const pairingIssuedAt = new WeakMap<object, number>();

/**
 * A just-linked companion should not act at once. Its first sessions only run
 * Baileys' own setup; refresh sends and invites wait.
 */
export const FRESH_PAIR_QUIET_MS = 3 * 60_000;
const FRESH_PAIR_WINDOW_MS = 15 * 60_000;

/** Close reason without credentials: Boom message plus the stream node tags. */
export function describeDisconnect(error: unknown): string {
  if (typeof error !== "object" || error === null) return "no detail";
  const parts: string[] = [];
  if (error instanceof Error && error.message) parts.push(error.message);
  const data = (error as { data?: unknown }).data;
  if (data && typeof data === "object") {
    const node = data as { tag?: unknown; attrs?: Record<string, unknown>; content?: unknown };
    if (typeof node.tag === "string") parts.push(`tag=${node.tag}`);
    for (const key of ["code", "type", "reason", "location"]) {
      const value = node.attrs?.[key];
      if (typeof value === "string" || typeof value === "number") parts.push(`${key}=${value}`);
    }
    if (Array.isArray(node.content)) {
      const tags = node.content
        .map((child: unknown) => (child && typeof child === "object" ? (child as { tag?: unknown }).tag : undefined))
        .filter((tag): tag is string => typeof tag === "string");
      if (tags.length > 0) parts.push(`children=${tags.join(",")}`);
    }
  }
  return parts.length > 0 ? parts.join(" ") : "no detail";
}

export interface ConnectionUpdate {
  connection?: "open" | "close" | "connecting";
  qr?: string;
  lastDisconnect?: { error?: unknown };
}

export interface WaSocket {
  ev: {
    on(event: "connection.update", listener: (update: ConnectionUpdate) => void): void;
    on(event: "messages.upsert", listener: (payload: { messages: RawInbound[]; type: string }) => void): void;
  };
  sendMessage(jid: string, content: WaOutbound, options?: { quoted?: QuotedWire }): Promise<unknown>;
  relayMessage?(jid: string, message: Record<string, unknown>, options?: { messageId?: string }): Promise<unknown>;
  groupAcceptInvite(code: string): Promise<string | undefined>;
  requestPairingCode(phone: string): Promise<string>;
  authState: { creds: { registered?: boolean } };
  user?: { id: string; lid?: string; phoneNumber?: string } | undefined;
  updateMediaMessage?: (message: RawInbound) => Promise<RawInbound>;
  /** Group flags only. Callers must not persist the subject or the JID. */
  groupMetadata?(jid: string): Promise<CommunitySignals>;
  readMessages?(keys: ReturnType<typeof readTarget>[]): Promise<void>;
  sendPresenceUpdate?(presence: OutboundPresence, jid: string): Promise<void>;
  end(error?: Error): void;
}

export interface ConnectionDeps {
  createSocket: () => Promise<WaSocket>;
  handleMessage: (message: InboundMessage, botJids: readonly string[]) => Promise<Reply[]>;
  refresh: () => Promise<Reply[]>;
  authMode: "qr" | "pairing";
  pairingPhone: string;
  startupInvites: readonly string[];
  inviteDelayMs: number;
  pollMs: number;
  gate: OutboundGate;
  reconnectBaseMs: number;
  reconnectMaxMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Survives restarts so a deploy does not re-trigger WhatsApp's rate limit. */
  pairingCooldown?: { get(): number; set(until: number): void };
  shouldStop: () => boolean;
  onQr: (qr: string) => void;
  onPairingCode: (code: string) => void;
  onReady: (userJid: string) => void;
  onLog: (level: "info" | "warn" | "error", message: string) => void;
  botJids: () => readonly string[];
  setBotJids: (jids: readonly string[]) => void;
  /** A message id this account sent, including echoes of fromMe. */
  noteSent?: (id: string) => void;
  /** A results list or confirmation summary, keyed by the id WhatsApp assigned. */
  noteBound?: (messageId: string, chatJid: string, bind: NonNullable<Reply["bind"]>) => void;
  onSocket: (socket: WaSocket | null) => void;
  onDocument?: (raw: RawInbound) => void;
  /** Lets the bot send a queue acknowledgement before the answer is ready. */
  bindDeliver?: (deliver: (replies: Reply[]) => Promise<void>) => void;
  /** Read receipts and typing for the chat the bot is currently answering. */
  bindPresence?: (actions: {
    markRead: (message: InboundMessage) => Promise<void>;
    update: (jid: string, presence: OutboundPresence) => Promise<void>;
  }) => void;
  interactiveMode?: InteractiveMode;
  interactive?: RenderBook;
  /** False forces numbered text. Omitted means polls are on. A chat set to off still wins. */
  pollsEnabled?: boolean;
  /** Null means this chat has no preference. False is numbers only for that chat. */
  chatPolls?: (jid: string) => boolean | null;
  /** Poll secret and the last vote. Absent keeps the secret only until this process reconnects. */
  pollStore?: PollStore;
  /** Test double. Production decodes with Baileys and every creator/voter JID form. */
  pollCipher?: PollCipher;
  /** Builds a WhatsApp preview for a job URL. Null means send the link as plain text. */
  linkPreview?: (url: string) => Promise<JobLinkPreview | null>;
  /** Counts a live inbound message. The hit has no message text. */
  recordTraffic?: (hit: TrafficHit) => void;
  /**
   * WhatsApp logged the linked device out (401). Back up and clear the auth
   * folder, then the loop opens a new socket in pairing mode.
   */
  onLoggedOut?: () => Promise<void>;
}

export type WaOutbound =
  | {
      text: string;
      mentions?: string[];
      /** Null skips Baileys preview generation and sends plain text. */
      linkPreview?: {
        "canonical-url": string;
        "matched-text": string;
        title: string;
        description?: string;
        jpegThumbnail?: Uint8Array;
      } | null;
    }
  | {
      poll: { name: string; values: string[]; selectableCount: 0 | 1; messageSecret: Uint8Array };
      mentions?: string[];
    }
  | {
      react: {
        text: string;
        key: { remoteJid: string; id: string; fromMe: boolean; participant?: string };
      };
    }
  | { sticker: Uint8Array }
  | { image: Uint8Array; caption?: string }
  | { document: Uint8Array; mimetype: string; fileName: string }
  | {
      event: {
        name: string;
        description?: string;
        startDate: Date;
        endDate?: Date;
        extraGuestsAllowed?: boolean;
        isCancelled?: boolean;
      };
    }
  | {
      location: {
        degreesLatitude: number;
        degreesLongitude: number;
        name?: string;
        address?: string;
      };
    };

interface QuotedWire {
  key: { remoteJid: string; id: string; fromMe: boolean; participant?: string };
  message: { conversation: string };
}

export interface PollStore {
  savePoll(poll: StoredPoll): void;
  getPoll(id: string): StoredPoll | null;
  lastPollSelection(pollId: string, voterKey: string): string | null;
  rememberPollSelection(pollId: string, voterKey: string, selection: string, now: number): void;
}

type SessionEnd = { type: "stop"; reason: "logged-out" | "stopped" } | { type: "retry"; statusCode?: number };

export async function runConnection(deps: ConnectionDeps): Promise<void> {
  let attempt = 0;
  let invitesDone = false;
  const polls = new Map<string, StoredPoll>();
  const pollVotes = new Map<string, string>();
  let pollWarned = false;
  while (!deps.shouldStop()) {
    let socket: WaSocket | null = null;
    try {
      socket = await deps.createSocket();
      deps.onSocket(socket);
      const ended = bindSocket(socket, deps, () => {
        invitesDone = true;
      }, invitesDone, polls, pollVotes, () => {
        if (pollWarned) return;
        pollWarned = true;
        deps.onLog("warn", "A poll vote arrived without a readable selection. Numbered replies still work.");
      });
      if (deps.shouldStop()) socket.end(new Error("shutdown"));
      const end = await ended;
      deps.onSocket(null);
      if (end.type === "stop" && end.reason === "logged-out" && deps.onLoggedOut) {
        try {
          socket?.end(new Error("logged out"));
        } catch {
          // The socket is already closed. The auth folder is what has to go.
        }
        await deps.onLoggedOut();
        deps.authMode = "pairing";
        deps.onLog("warn", "Needs pairing: open /pair");
        await pause(deps, Math.min(deps.reconnectBaseMs, 1000));
        if (deps.shouldStop()) return;
        continue;
      }
      if (end.type === "stop") return;
      if (end.statusCode !== 515) attempt += 1;
      const delay = nextReconnectDelay(end.statusCode, Math.max(attempt, 1), deps.reconnectBaseMs, deps.reconnectMaxMs);
      deps.onLog("warn", `Connection closed (${end.statusCode ?? "unknown"}). Reconnecting in ${delay}ms.`);
      await pause(deps, delay);
      if (deps.shouldStop()) return;
    } catch (error) {
      deps.onSocket(null);
      if (deps.shouldStop()) return;
      attempt += 1;
      const delay = nextReconnectDelay(undefined, attempt, deps.reconnectBaseMs, deps.reconnectMaxMs);
      const message = error instanceof Error ? error.message : "socket failed";
      deps.onLog("error", `WhatsApp socket failed: ${message}. Retrying in ${delay}ms.`);
      await pause(deps, delay);
      if (deps.shouldStop()) return;
    }
  }
}

const SHUTDOWN_POLL_MS = 200;

async function pause(deps: ConnectionDeps, ms: number): Promise<void> {
  let left = ms;
  while (left > 0) {
    if (deps.shouldStop()) return;
    const slice = Math.min(SHUTDOWN_POLL_MS, left);
    await deps.sleep(slice);
    left -= slice;
  }
}

async function bindSocket(
  sock: WaSocket,
  deps: ConnectionDeps,
  markInvitesDone: () => void,
  invitesDone: boolean,
  polls: Map<string, StoredPoll>,
  pollVotes: Map<string, string>,
  warnPoll: () => void,
): Promise<SessionEnd> {
  let poll: NodeJS.Timeout | null = null;
  let startupStarted = invitesDone;

  const stopPoll = () => {
    if (poll) clearInterval(poll);
    poll = null;
  };

  const deliver = async (replies: Reply[]) => {
    for (const reply of replies) {
      const at = deps.gate.reserve(deps.now());
      const wait = at - deps.now();
      if (wait > 0) await deps.sleep(wait);
      if (deps.shouldStop()) return;
      try {
        await sendReply(sock, deps, reply, polls);
      } catch (error) {
        const message = error instanceof Error ? error.message : "send failed";
        deps.onLog("warn", `Could not send a reply: ${message}`);
      }
    }
  };
  deps.bindDeliver?.(deliver);
  deps.bindPresence?.({
    markRead: async (message) => {
      if (!sock.readMessages) return;
      await sock.readMessages([readTarget(message)]);
    },
    update: async (jid, presence) => {
      if (!sock.sendPresenceUpdate) return;
      await sock.sendPresenceUpdate(presence, jid);
    },
  });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (end: SessionEnd) => {
      if (settled) return;
      settled = true;
      stopPoll();
      if (quiet) clearTimeout(quiet);
      deps.bindDeliver?.(async () => {});
      deps.bindPresence?.({
        markRead: async () => {},
        update: async () => {},
      });
      deps.setBotJids([]);
      resolve(end);
    };

    /**
     * One code per socket. Baileys emits a fresh QR every qrTimeout, and each
     * requestPairingCode call replaces creds.pairingCode and re-sends
     * companion_hello, which kills the code the user may be typing. So the
     * first code on this socket stays the only one until the socket closes.
     */
    let pairingStarted = false;

    const requestPairing = () => {
      if (pairingStarted) return;
      if (deps.authMode !== "pairing" || sock.authState.creds.registered || !deps.pairingPhone) return;
      const blockedUntil = Math.max(pairingBlockedUntil.get(deps) ?? 0, deps.pairingCooldown?.get() ?? 0);
      if (deps.now() < blockedUntil) return;
      pairingStarted = true;
      const phone = normalizePairingPhone(deps.pairingPhone);
      void (async () => {
        await deps.sleep(PAIRING_SETTLE_MS);
        if (settled || deps.authMode !== "pairing" || sock.authState.creds.registered) return;
        try {
          const code = await sock.requestPairingCode(phone);
          if (settled) return;
          pairingIssuedAt.set(deps, deps.now());
          deps.onPairingCode(formatPairingCode(code));
          deps.onLog("info", "Needs pairing: open /pair");
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : "pairing failed";
          if (/rate-overlimit|429/i.test(message)) {
            const until = deps.now() + PAIRING_RATE_LIMIT_MS;
            pairingBlockedUntil.set(deps, until);
            deps.pairingCooldown?.set(until);
            deps.onLog("error", `WhatsApp is rate-limiting pairing codes for this number. Next code after ${new Date(until).toISOString()}.`);
          } else {
            deps.onLog("error", `Could not request a pairing code: ${message}`);
          }
        }
      })();
    };

    let quiet: NodeJS.Timeout | null = null;
    const startWork = () => {
      if (!startupStarted) {
        startupStarted = true;
        markInvitesDone();
        void acceptStartupInvites(sock, deps);
      }
      if (deps.pollMs > 0 && !poll) {
        const runRefresh = (): void => {
          void deps.refresh().then(deliver).catch((error: unknown) => {
            const message = error instanceof Error ? error.message : "refresh failed";
            deps.onLog("warn", `Application refresh failed: ${message}`);
          });
        };
        runRefresh();
        poll = setInterval(runRefresh, deps.pollMs);
        poll.unref?.();
      }
    };

    sock.ev.on("connection.update", (update) => {
      if (update.qr && deps.authMode === "qr") deps.onQr(update.qr);
      if (update.qr) requestPairing();
      if (update.connection === "open") {
        const identities = botJidsFromUser(sock.user);
        if (identities.length > 0) deps.setBotJids(identities);
        deps.onReady(sock.user?.id ?? "");
        const issued = pairingIssuedAt.get(deps);
        const fresh = issued !== undefined && deps.now() - issued < FRESH_PAIR_WINDOW_MS;
        if (fresh && !quiet) {
          deps.onLog("info", `Freshly linked. Holding refresh and invites for ${FRESH_PAIR_QUIET_MS / 1000}s.`);
          quiet = setTimeout(() => {
            if (!settled) startWork();
          }, FRESH_PAIR_QUIET_MS);
          quiet.unref?.();
        } else if (!fresh) startWork();
      }
      if (update.connection === "close") {
        deps.onLog("info", `WhatsApp closed: ${describeDisconnect(update.lastDisconnect?.error)}`);
      }
      if (update.connection === "close") {
        const statusCode = statusCodeFrom(update.lastDisconnect?.error);
        const registered = sock.authState.creds.registered === true;
        if (deps.shouldStop()) {
          finish({ type: "stop", reason: "stopped" });
          return;
        }
        if (!shouldReconnect(statusCode) && registered) {
          finish({ type: "stop", reason: "logged-out" });
          return;
        }
        if (!shouldReconnect(statusCode)) {
          deps.onLog(
            "warn",
            "WhatsApp rejected an unfinished pairing. Starting a fresh code instead of treating this as a logout.",
          );
        }
        finish({ type: "retry", ...(statusCode === undefined ? {} : { statusCode }) });
      }
    });

    const communityCache = new Map<string, Promise<boolean>>();
    const seenInbound = new Map<string, number>();
    const claimInbound = (id: string): boolean => {
      if (!id) return true;
      const now = deps.now();
      const previous = seenInbound.get(id);
      if (previous !== undefined && now - previous < 10 * 60_000) return false;
      seenInbound.set(id, now);
      if (seenInbound.size > 500) {
        const oldest = seenInbound.keys().next().value;
        if (oldest !== undefined) seenInbound.delete(oldest);
      }
      return true;
    };
    const acceptInbound = (message: InboundMessage, raw?: RawInbound) => {
      if (raw?.key && (message.document || message.audio)) deps.onDocument?.(raw);
      void noteThenHandle(sock, deps, message, communityCache, deliver);
    };

    sock.ev.on("messages.upsert", (payload) => {
      if (payload.type !== "notify") return;
      for (const raw of payload.messages) {
        const id = raw.key?.id ?? "";
        if (id && !claimInbound(id)) continue;
        if (raw.key?.fromMe) {
          if (raw.key.id) deps.noteSent?.(raw.key.id);
          continue;
        }
        const vote = pollVoteInbound(raw, polls, pollVotes, deps, sock.user?.id ?? "", warnPoll);
        if (vote) {
          acceptInbound(vote);
          continue;
        }
        const inbound = normalizeMessage(raw, deps.now());
        if (!inbound) continue;
        // After a relink WhatsApp can hand over old messages again. Acting on them replays
        // finished confirms and stale prompts, so anything this old is ignored.
        if (inbound.timestamp > 0 && deps.now() - inbound.timestamp > STALE_INBOUND_MS) {
          deps.onLog("info", "Skipped an old message delivered after reconnect.");
          continue;
        }
        acceptInbound(inbound, raw);
      }
    });
  });
}

async function noteThenHandle(
  sock: WaSocket,
  deps: ConnectionDeps,
  message: InboundMessage,
  communityCache: Map<string, Promise<boolean>>,
  deliver: (replies: Reply[]) => Promise<void>,
): Promise<void> {
  try {
    if (deps.recordTraffic) {
      const community = message.isGroup ? await lookupCommunity(sock, message.chatJid, communityCache) : false;
      const hit: TrafficHit = {
        senderJid: message.senderJid,
        isGroup: message.isGroup,
        community: message.isGroup && community,
        at: message.timestamp > 0 ? message.timestamp : deps.now(),
      };
      deps.recordTraffic(hit);
    }
  } catch {
    deps.onLog("warn", "Traffic count failed.");
  }
  try {
    const replies = await deps.handleMessage(message, deps.botJids());
    await deliver(replies);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "handler failed";
    deps.onLog("error", `Message handler failed: ${detail}`);
  }
}

async function lookupCommunity(sock: WaSocket, chatJid: string, cache: Map<string, Promise<boolean>>): Promise<boolean> {
  const cached = cache.get(chatJid);
  if (cached) return cached;
  if (!sock.groupMetadata) return false;
  const pending = sock.groupMetadata(chatJid).then(
    (meta) => isCommunityGroup(meta),
    () => {
      cache.delete(chatJid);
      return false;
    },
  );
  cache.set(chatJid, pending);
  return pending;
}

async function sendReply(
  sock: WaSocket,
  deps: ConnectionDeps,
  reply: Reply,
  polls: Map<string, StoredPoll>,
): Promise<void> {
  if (reply.reaction) await sendReaction(sock, deps, reply);
  try {
    await sendBody(sock, deps, reply, polls);
  } finally {
    if (reply.event) await sendEvent(sock, deps, reply);
    if (reply.location) await sendLocation(sock, deps, reply);
  }
}

async function sendBody(
  sock: WaSocket,
  deps: ConnectionDeps,
  reply: Reply,
  polls: Map<string, StoredPoll>,
): Promise<void> {
  const surface = chooseSurface({
    mode: deps.interactiveMode ?? "off",
    isGroup: reply.jid.endsWith("@g.us"),
    prompt: reply.prompt,
    unsupported: deps.interactive?.isBlocked(reply.jid) ?? false,
    pollsEnabled: pollsAllowed(deps, reply.jid),
  });
  if (surface === "text") {
    await sendText(sock, deps, reply);
    return;
  }
  if (surface === "poll") {
    await sendNumberedPoll(sock, deps, reply, polls);
    return;
  }
  try {
    switch (surface) {
      case "buttons":
      case "list":
        await sendInteractive(sock, deps, reply, surface);
        return;
      default: {
        const unexpected: never = surface;
        return unexpected;
      }
    }
  } catch (error) {
    if (deps.interactive?.noteFailure(reply.jid)) {
      const message = error instanceof Error ? error.message : "send failed";
      deps.onLog("warn", `Interactive message failed (${message}). Sending numbered text.`);
    }
    await sendText(sock, deps, reply);
  }
}

async function sendEvent(sock: WaSocket, deps: ConnectionDeps, reply: Reply): Promise<void> {
  const event = reply.event;
  if (!event) return;
  try {
    await sock.sendMessage(reply.jid, {
      event: {
        name: event.name,
        description: event.description,
        startDate: new Date(event.startMs),
        endDate: new Date(event.endMs),
        extraGuestsAllowed: false,
        isCancelled: false,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "event failed";
    deps.onLog("warn", `Calendar card failed (${message}).`);
  }
}

async function sendLocation(sock: WaSocket, deps: ConnectionDeps, reply: Reply): Promise<void> {
  const location = reply.location;
  if (!location) return;
  try {
    await sock.sendMessage(reply.jid, {
      location: {
        degreesLatitude: location.latitude,
        degreesLongitude: location.longitude,
        name: location.name,
        address: location.address,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "location failed";
    deps.onLog("warn", `Location pin failed (${message}).`);
  }
}

async function sendReaction(sock: WaSocket, deps: ConnectionDeps, reply: Reply): Promise<void> {
  const reaction = reply.reaction;
  if (!reaction) return;
  const key: { remoteJid: string; id: string; fromMe: boolean; participant?: string } = {
    remoteJid: reaction.chatJid ?? reply.jid,
    id: reaction.messageId,
    fromMe: false,
  };
  if (reaction.participant) key.participant = reaction.participant;
  try {
    await sock.sendMessage(key.remoteJid, { react: { text: reaction.emoji, key } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "react failed";
    deps.onLog("warn", `Reaction failed (${message}).`);
  }
}

async function sendText(sock: WaSocket, deps: ConnectionDeps, reply: Reply): Promise<void> {
  if (reply.imagePath) await sendImage(sock, deps, reply);
  if (reply.stickerPath) await sendSticker(sock, deps, reply);
  if (reply.documentPath) await sendDocument(sock, deps, reply);
  if (!reply.text.trim()) return;
  const content: Extract<WaOutbound, { text: string }> = { text: reply.text, linkPreview: null };
  if (reply.mentions && reply.mentions.length > 0) content.mentions = reply.mentions;
  if (reply.previewUrl) content.linkPreview = await jobPreview(deps, reply.previewUrl);
  const result = await sock.sendMessage(reply.jid, content, reply.quote ? { quoted: quotedWire(reply.quote) } : undefined);
  rememberSend(deps, result, reply);
}

async function sendImage(sock: WaSocket, deps: ConnectionDeps, reply: Reply): Promise<void> {
  const path = reply.imagePath;
  if (!path) return;
  try {
    const bytes = readFileSync(path);
    await sock.sendMessage(reply.jid, { image: bytes, caption: reply.imageCaption || "" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "image failed";
    deps.onLog("warn", `Confirmation image failed (${message}).`);
  }
}

async function sendDocument(sock: WaSocket, deps: ConnectionDeps, reply: Reply): Promise<void> {
  const path = reply.documentPath;
  if (!path) return;
  try {
    const bytes = readFileSync(path);
    await sock.sendMessage(reply.jid, {
      document: bytes,
      mimetype: reply.documentMime || "application/pdf",
      fileName: reply.documentName || "cv.pdf",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "document failed";
    deps.onLog("warn", `CV file failed (${message}).`);
  }
}

async function sendSticker(sock: WaSocket, deps: ConnectionDeps, reply: Reply): Promise<void> {
  const path = reply.stickerPath;
  if (!path) return;
  try {
    const bytes = readFileSync(path);
    await sock.sendMessage(reply.jid, { sticker: bytes });
  } catch (error) {
    const message = error instanceof Error ? error.message : "sticker failed";
    deps.onLog("warn", `Sticker failed (${message}).`);
  }
}

async function jobPreview(deps: ConnectionDeps, url: string): Promise<Extract<WaOutbound, { text: string }>["linkPreview"]> {
  try {
    const preview = await (deps.linkPreview ?? loadLinkPreview)(url);
    if (!preview?.title) return null;
    return {
      "canonical-url": preview.url,
      "matched-text": preview.matchedText || url,
      title: preview.title,
      description: preview.description,
      ...(preview.jpegThumbnail ? { jpegThumbnail: preview.jpegThumbnail } : {}),
    };
  } catch {
    return null;
  }
}

function pollsAllowed(deps: ConnectionDeps, jid: string): boolean {
  if (deps.pollsEnabled === false) return false;
  if (deps.chatPolls?.(jid) === false) return false;
  return true;
}

async function sendNumberedPoll(
  sock: WaSocket,
  deps: ConnectionDeps,
  reply: Reply,
  polls: Map<string, StoredPoll>,
): Promise<void> {
  const noted = reply.jid.endsWith("@g.us") ? { ...reply, text: withPollNote(reply.text, true) } : reply;
  await sendText(sock, deps, noted);
  try {
    await sendPoll(sock, deps, reply, polls);
  } catch (error) {
    const message = error instanceof Error ? error.message : "send failed";
    deps.onLog("warn", `Poll failed (${message}). The numbered reply was already sent.`);
  }
}

async function sendPoll(sock: WaSocket, deps: ConnectionDeps, reply: Reply, polls: Map<string, StoredPoll>): Promise<void> {
  const payload = pollPayload(reply);
  const creatorJid = sock.user?.id ?? "";
  const creatorJids = creatorJidForms(sock.user);
  if (!payload || !creatorJid) throw new Error("poll unavailable");
  const mentions = reply.mentions && reply.mentions.length > 0 ? reply.mentions : undefined;
  const result = await sock.sendMessage(
    reply.jid,
    { poll: { name: payload.name, values: payload.values, selectableCount: payload.selectableCount, messageSecret: payload.messageSecret }, ...(mentions ? { mentions } : {}) },
    reply.quote ? { quoted: quotedWire(reply.quote) } : undefined,
  );
  const id = sentMessageId(result);
  if (!id) throw new Error("poll id missing");
  noteOutbound(deps, id, reply);
  const stored: StoredPoll = {
    id,
    chatJid: reply.jid,
    creatorJid,
    creatorJids: creatorJids.length > 0 ? creatorJids : [creatorJid],
    secret: payload.messageSecret,
    options: payload.options,
    createdAt: deps.now(),
    ...(payload.selectableCount === 0 ? { multi: true } : {}),
  };
  polls.set(id, stored);
  deps.pollStore?.savePoll(stored);
}

async function sendInteractive(sock: WaSocket, deps: ConnectionDeps, reply: Reply, surface: "buttons" | "list"): Promise<void> {
  if (!sock.relayMessage) throw new Error("buttons and lists are not on this client");
  const wire = interactiveWire(surface, reply);
  if (!wire) throw new Error("empty menu");
  const messageId = randomBytes(8).toString("hex").toUpperCase();
  await sock.relayMessage(reply.jid, wire, { messageId });
  noteOutbound(deps, messageId, reply);
}

function rememberSend(deps: ConnectionDeps, result: unknown, reply: Reply): void {
  const id = sentMessageId(result);
  if (id) noteOutbound(deps, id, reply);
}

function noteOutbound(deps: ConnectionDeps, id: string, reply: Reply): void {
  deps.noteSent?.(id);
  if (reply.bind) deps.noteBound?.(id, reply.jid, reply.bind);
}

function pollVoteInbound(
  raw: RawInbound,
  polls: Map<string, StoredPoll>,
  pollVotes: Map<string, string>,
  deps: ConnectionDeps,
  botJid: string,
  warnPoll: () => void,
): InboundMessage | null {
  if (raw.key?.fromMe) return null;
  const update = asRecord(raw.message?.pollUpdateMessage);
  if (!update) return null;
  const pollId = textField(asRecord(update.pollCreationMessageKey)?.id);
  const stored = pollId ? loadPoll(polls, deps, pollId) : undefined;
  if (!stored) return null;
  const vote = asRecord(update.vote);
  const encPayload = asBytes(vote?.encPayload);
  const encIv = asBytes(vote?.encIv);
  const chatJid = raw.key?.remoteJid ?? "";
  const id = raw.key?.id ?? "";
  const isGroup = chatJid.endsWith("@g.us");
  const senderJid = isGroup
    ? preferUserJid(raw.key?.participant, raw.key?.participantAlt)
    : preferUserJid(chatJid, raw.key?.remoteJidAlt);
  if (!encPayload || !encIv || !chatJid || !id || !senderJid) {
    warnPoll();
    return null;
  }
  const decoded = readPollVote(deps, stored, senderJid, raw, encPayload, encIv);
  if (!decoded) {
    warnPoll();
    return null;
  }
  const selectedId = decoded.selected.length === 0 ? "" : choiceIdForVote(decoded.selected, stored.options, stored.multi === true);
  if (selectedId === null) {
    warnPoll();
    return null;
  }
  const keys = voterKeys(decoded.voterJid, senderJid);
  if (keys.length === 0) {
    warnPoll();
    return null;
  }
  const action = nextPollAction(priorSelection(deps, pollVotes, stored.id, keys, selectedId), selectedId);
  switch (action) {
    case "ignore":
      return null;
    case "clear":
      rememberSelection(deps, pollVotes, stored.id, keys, "", deps.now());
      return null;
    case "act":
      rememberSelection(deps, pollVotes, stored.id, keys, selectedId, deps.now());
      break;
    default:
      return assertNever(action);
  }
  const author = botJid || stored.creatorJid;
  return {
    id,
    chatJid,
    senderJid,
    text: selectedId,
    mentionedJids: [],
    isGroup,
    fromMe: false,
    timestamp: deps.now(),
    document: null,
    audio: null,
    forwarded: false,
    replyTo: { id: stored.id, senderJid: author, text: "" },
  };
}

function loadPoll(polls: Map<string, StoredPoll>, deps: ConnectionDeps, id: string): StoredPoll | undefined {
  const cached = polls.get(id);
  if (cached) return cached;
  const stored = deps.pollStore?.getPoll(id) ?? null;
  if (!stored) return undefined;
  polls.set(id, stored);
  return stored;
}

function readPollVote(
  deps: ConnectionDeps,
  stored: StoredPoll,
  senderJid: string,
  raw: RawInbound,
  encPayload: Uint8Array,
  encIv: Uint8Array,
): { selected: readonly Uint8Array[]; voterJid: string } | null {
  if (deps.pollCipher) {
    try {
      return {
        selected: deps.pollCipher.decrypt({
          encPayload,
          encIv,
          pollCreatorJid: stored.creatorJid,
          pollMsgId: stored.id,
          pollEncKey: stored.secret,
          voterJid: senderJid,
        }),
        voterJid: senderJid,
      };
    } catch {
      return null;
    }
  }
  return decodePollVote({
    encPayload,
    encIv,
    pollMsgId: stored.id,
    pollEncKey: stored.secret,
    creatorJids: [stored.creatorJid, ...stored.creatorJids],
    voterJids: voterJidSeeds({
      chatJid: raw.key?.remoteJid ?? "",
      participant: raw.key?.participant,
      participantAlt: raw.key?.participantAlt,
      remoteJidAlt: raw.key?.remoteJidAlt,
    }),
  });
}

function voterKeys(voterJid: string, senderJid: string): string[] {
  const keys: string[] = [];
  for (const jid of [voterJid, senderJid]) {
    const key = jidUser(jid);
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

function priorSelection(
  deps: ConnectionDeps,
  pollVotes: Map<string, string>,
  pollId: string,
  keys: readonly string[],
  selectedId: string,
): string | null {
  let prior: string | null = null;
  for (const key of keys) {
    const value = readSelection(deps, pollVotes, pollId, key);
    if (value === null) continue;
    if (selectedId && value === selectedId) return selectedId;
    if (prior === null) prior = value;
  }
  return prior;
}

function readSelection(deps: ConnectionDeps, pollVotes: Map<string, string>, pollId: string, voterKey: string): string | null {
  const saved = deps.pollStore?.lastPollSelection(pollId, voterKey);
  if (typeof saved === "string") return saved;
  return pollVotes.get(`${pollId}\n${voterKey}`) ?? null;
}

function rememberSelection(
  deps: ConnectionDeps,
  pollVotes: Map<string, string>,
  pollId: string,
  keys: readonly string[],
  selection: string,
  now: number,
): void {
  for (const key of keys) {
    pollVotes.set(`${pollId}\n${key}`, selection);
    deps.pollStore?.rememberPollSelection(pollId, key, selection, now);
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function textField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  return null;
}

function quotedWire(quote: ReplyQuote): QuotedWire {
  return {
    key: {
      remoteJid: quote.chatJid,
      id: quote.id,
      fromMe: quote.fromMe,
      ...(quote.senderJid ? { participant: quote.senderJid } : {}),
    },
    message: { conversation: quote.preview },
  };
}

async function acceptStartupInvites(sock: WaSocket, deps: ConnectionDeps): Promise<void> {
  for (let index = 0; index < deps.startupInvites.length; index += 1) {
    const code = deps.startupInvites[index];
    if (!code) continue;
    if (index > 0 && deps.inviteDelayMs > 0) await deps.sleep(deps.inviteDelayMs);
    try {
      const groupJid = await sock.groupAcceptInvite(code);
      deps.onLog("info", `Joined group ${groupJid ?? code}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invite failed";
      deps.onLog("warn", `Could not join invite ${code}: ${message}`);
    }
  }
}
