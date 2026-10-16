import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { OutboundGate } from "../rate-limit.js";
import { Store } from "../store.js";
import type { TrafficHit } from "../stats/traffic.js";
import type { InboundMessage, Reply, ReplyPrompt, ReplyQuote } from "../types.js";
import { reminderPrompt } from "../prompts.js";
import { describeDisconnect, runConnection, type ConnectionDeps, type WaSocket } from "./connection.js";
import { RenderBook } from "./interactive.js";
import type { RawInbound } from "./normalize.js";
import { encryptPollVote } from "./poll.js";

interface SentMessage {
  jid: string;
  text: string;
  mentions?: string[];
  linkPreview?: { title?: string } | null;
  image?: Uint8Array;
  caption?: string;
  document?: Uint8Array;
  fileName?: string;
  mimetype?: string;
  poll?: string[];
  event?: { name: string; startMs: number; endMs?: number };
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  quoted?: {
    key: { remoteJid: string; id: string; fromMe: boolean; participant?: string };
    message: { conversation: string };
  };
}

class FakeSocket implements WaSocket {
  readonly sent: SentMessage[] = [];
  readonly relayed: Array<{ jid: string; message: Record<string, unknown> }> = [];
  readonly reads: Array<{ remoteJid: string; id: string; fromMe: false; participant?: string }> = [];
  readonly presenceUpdates: Array<{ presence: string; jid: string }> = [];
  failRelay = false;
  failPoll = false;
  failEvent = false;
  readonly invites: string[] = [];
  readonly pairing: string[] = [];
  private readonly listeners = new Map<string, Array<(payload: never) => void>>();

  hasListener(event: string): boolean {
    return this.listeners.has(event);
  }
  authState = { creds: { registered: false } };
  user: { id: string; lid?: string; phoneNumber?: string } | undefined = { id: "15550001111:1@s.whatsapp.net" };
  groupMetadata?: (jid: string) => Promise<{
    isCommunity?: boolean;
    isCommunityAnnounce?: boolean;
    linkedParent?: string | null;
  }>;

  ev = {
    on: (event: "connection.update" | "messages.upsert", listener: (payload: never) => void) => {
      const list = this.listeners.get(event) ?? [];
      list.push(listener);
      this.listeners.set(event, list);
    },
  };

  emit(event: string, payload: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload as never);
  }

  readonly reactions: Array<{ jid: string; emoji: string; messageId: string }> = [];

  async sendMessage(
    jid: string,
    content: {
      text?: string;
      mentions?: string[];
      linkPreview?: { title?: string } | null;
      poll?: { name: string; values: string[] };
      react?: { text: string; key: { id: string } };
      sticker?: Uint8Array;
      image?: Uint8Array;
      caption?: string;
      document?: Uint8Array;
      mimetype?: string;
      fileName?: string;
      event?: { name: string; description?: string; startDate: Date; endDate?: Date };
      location?: { degreesLatitude: number; degreesLongitude: number; name?: string; address?: string };
    },
    options?: { quoted?: SentMessage["quoted"] },
  ): Promise<{ key: { id: string } } | void> {
    if (content.react) {
      this.reactions.push({ jid, emoji: content.react.text, messageId: content.react.key.id });
      return;
    }
    if (content.image) {
      this.sent.push({ jid, text: "", image: content.image, caption: content.caption });
      return { key: { id: "img1" } };
    }
    if (content.document) {
      this.sent.push({
        jid,
        text: "",
        document: content.document,
        fileName: content.fileName,
        mimetype: content.mimetype,
      });
      return { key: { id: "doc1" } };
    }
    if (content.event) {
      if (this.failEvent) throw new Error("event rejected");
      this.sent.push({
        jid,
        text: "",
        event: {
          name: content.event.name,
          startMs: content.event.startDate.getTime(),
          endMs: content.event.endDate?.getTime(),
        },
      });
      return { key: { id: "event1" } };
    }
    if (content.location) {
      this.sent.push({
        jid,
        text: "",
        location: {
          latitude: content.location.degreesLatitude,
          longitude: content.location.degreesLongitude,
          name: content.location.name,
          address: content.location.address,
        },
      });
      return { key: { id: "loc1" } };
    }
    if (content.poll) {
      if (this.failPoll) throw new Error("poll rejected");
      const record: SentMessage = { jid, text: content.poll.name, poll: content.poll.values };
      if (content.mentions && content.mentions.length > 0) record.mentions = content.mentions;
      if (options?.quoted) record.quoted = options.quoted;
      this.sent.push(record);
      return { key: { id: "poll1" } };
    }
    const record: SentMessage = { jid, text: content.text ?? "" };
    if ("linkPreview" in content) record.linkPreview = content.linkPreview ?? null;
    if (content.mentions && content.mentions.length > 0) record.mentions = content.mentions;
    if (options?.quoted) record.quoted = options.quoted;
    this.sent.push(record);
    return { key: { id: `text${this.sent.length}` } };
  }

  async readMessages(keys: Array<{ remoteJid: string; id: string; fromMe: false; participant?: string }>): Promise<void> {
    this.reads.push(...keys);
  }

  async sendPresenceUpdate(presence: "composing" | "paused", jid: string): Promise<void> {
    this.presenceUpdates.push({ presence, jid });
  }

  async relayMessage(jid: string, message: Record<string, unknown>): Promise<void> {
    this.relayed.push({ jid, message });
    if (this.failRelay) throw new Error("relay rejected");
  }

  async groupAcceptInvite(code: string): Promise<string> {
    this.invites.push(code);
    return "120363@g.us";
  }

  pairingError: Error | null = null;

  async requestPairingCode(phone: string): Promise<string> {
    this.pairing.push(phone);
    if (this.pairingError) throw this.pairingError;
    return "ABCD-EFGH";
  }

  end(): void {}
}

function deps(overrides: Partial<ConnectionDeps> = {}): ConnectionDeps {
  return {
    createSocket: async () => new FakeSocket(),
    handleMessage: async () => [],
    refresh: async () => [],
    authMode: "qr",
    pairingPhone: "",
    startupInvites: [],
    inviteDelayMs: 0,
    pollMs: 0,
    gate: new OutboundGate(0, 100, 60_000),
    reconnectBaseMs: 1_000,
    reconnectMaxMs: 5_000,
    sleep: async () => {},
    now: () => 1_000,
    shouldStop: () => false,
    onQr: () => {},
    onPairingCode: () => {},
    onReady: () => {},
    onLog: () => {},
    botJids: () => [],
    setBotJids: () => {},
    onSocket: () => {},
    ...overrides,
  };
}

const rawHelp: RawInbound = {
  key: { id: "m1", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
  message: { conversation: "!help" },
  messageTimestamp: 1,
};

describe("runConnection", () => {
  it("prints a QR, joins startup invites, and delivers a reply", async () => {
    const sock = new FakeSocket();
    const qrs: string[] = [];
    const seen: InboundMessage[] = [];
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        startupInvites: ["AbCdEfGh12"],
        onQr: (qr) => qrs.push(qr),
        handleMessage: async (message) => {
          seen.push(message);
          return [{ jid: message.chatJid, text: "help text" }];
        },
      }),
    );
    await waitFor(() => sock.hasListener("messages.upsert"));
    sock.emit("connection.update", { qr: "qr-payload" });
    sock.emit("connection.update", { connection: "open" });
    sock.emit("messages.upsert", { type: "append", messages: [rawHelp] });
    sock.emit("messages.upsert", { type: "notify", messages: [rawHelp] });
    await waitFor(() => sock.sent.length === 1 && sock.invites.length === 1);
    expect(qrs).toEqual(["qr-payload"]);
    expect(sock.invites).toEqual(["AbCdEfGh12"]);
    expect(seen).toHaveLength(1);
    expect(sock.sent).toEqual([{ jid: "15550002222@s.whatsapp.net", text: "help text", linkPreview: null }]);
    sock.emit("messages.upsert", { type: "notify", messages: [rawHelp] });
    await waitFor(() => sock.sent.length === 1);
    expect(seen).toHaveLength(1);
    sock.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
  });

  it("registers the phone jid and the lid, and ignores the bot's own group messages", async () => {
    const sock = new FakeSocket();
    sock.user = {
      id: "15550001111:1@s.whatsapp.net",
      lid: "999888777@lid",
      phoneNumber: "15550001111@s.whatsapp.net",
    };
    const identities: string[][] = [];
    const sent: string[] = [];
    const seen: string[] = [];
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        setBotJids: (jids) => {
          identities.push([...jids]);
        },
        noteSent: (id) => {
          sent.push(id);
        },
        handleMessage: async (message) => {
          seen.push(message.id);
          return [];
        },
      }),
    );
    await waitFor(() => sock.hasListener("connection.update"));
    sock.emit("connection.update", { connection: "open" });
    sock.emit("messages.upsert", {
      type: "notify",
      messages: [{ key: { id: "mine", remoteJid: "120363999@g.us", fromMe: true }, message: { conversation: "hello" } }],
    });
    sock.emit("messages.upsert", { type: "notify", messages: [rawHelp] });
    await waitFor(() => seen.length === 1);
    expect(identities[0]).toEqual([
      "15550001111@s.whatsapp.net",
      "15550001111:1@s.whatsapp.net",
      "999888777@lid",
    ]);
    expect(sent).toEqual(["mine"]);
    expect(seen).toEqual(["m1"]);
    sock.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
  });

  it("stores the WhatsApp id of a sent results list", async () => {
    const sock = new FakeSocket();
    const bound: Array<{ id: string; chatJid: string; searchId: string }> = [];
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        noteBound: (id, chatJid, bind) => {
          bound.push({ id, chatJid, searchId: bind.searchId });
        },
        handleMessage: async (message) => [
          {
            jid: message.chatJid,
            text: "• *1. Ward nurse*",
            bind: { kind: "results", searchId: "search-1", applicationId: "" },
          },
        ],
      }),
    );
    await waitFor(() => sock.hasListener("messages.upsert"));
    sock.emit("messages.upsert", { type: "notify", messages: [rawHelp] });
    await waitFor(() => bound.length === 1);
    expect(bound).toEqual([{ id: "text1", chatJid: "15550002222@s.whatsapp.net", searchId: "search-1" }]);
    sock.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
  });

  it("sends a group reply with a mention and a quote of the original message", async () => {
    const sock = new FakeSocket();
    const quote: ReplyQuote = {
      id: "m1",
      chatJid: "120363999@g.us",
      senderJid: "15550002222@s.whatsapp.net",
      fromMe: false,
      preview: "!jobs",
    };
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        handleMessage: async () => [
          {
            jid: "120363999@g.us",
            text: "@15550002222 here",
            mentions: ["15550002222@s.whatsapp.net"],
            quote,
          },
        ],
      }),
    );
    await waitFor(() => sock.hasListener("messages.upsert"));
    sock.emit("messages.upsert", { type: "notify", messages: [rawHelp] });
    await waitFor(() => sock.sent.length === 1);
    expect(sock.sent[0]).toEqual({
      jid: "120363999@g.us",
      text: "@15550002222 here",
      linkPreview: null,
      mentions: ["15550002222@s.whatsapp.net"],
      quoted: {
        key: {
          remoteJid: "120363999@g.us",
          id: "m1",
          fromMe: false,
          participant: "15550002222@s.whatsapp.net",
        },
        message: { conversation: "!jobs" },
      },
    });
    sock.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
  });

  it("sends one Baileys reaction for the inbound message", async () => {
    const sock = new FakeSocket();
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        handleMessage: async () => [
          {
            jid: "15550002222@s.whatsapp.net",
            text: "On it",
            reaction: { emoji: "👀", messageId: "m-react" },
          },
        ],
      }),
    );
    await waitFor(() => sock.hasListener("messages.upsert"));
    sock.emit("messages.upsert", { type: "notify", messages: [rawHelp] });
    await waitFor(() => sock.reactions.length === 1 && sock.sent.length === 1);
    expect(sock.reactions[0]).toEqual({ jid: "15550002222@s.whatsapp.net", emoji: "👀", messageId: "m-react" });
    expect(sock.sent[0]?.text).toBe("On it");
    sock.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
  });

  it("requests a pairing code instead of rendering the QR", async () => {
    const sock = new FakeSocket();
    const qrs: string[] = [];
    const codes: string[] = [];
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        authMode: "pairing",
        pairingPhone: "2348012345678",
        onQr: (qr) => qrs.push(qr),
        onPairingCode: (code) => codes.push(code),
      }),
    );
    await waitFor(() => sock.hasListener("connection.update"));
    sock.emit("connection.update", { connection: "connecting" });
    expect(sock.pairing).toEqual([]);
    sock.emit("connection.update", { qr: "qr-payload" });
    sock.emit("connection.update", { qr: "qr-again" });
    await waitFor(() => codes.length === 1);
    expect(qrs).toEqual([]);
    expect(codes).toEqual(["ABCD-EFGH"]);
    expect(sock.pairing).toEqual(["2348012345678"]);
    // A QR refresh must not replace the code the user may be typing.
    sock.emit("connection.update", { qr: "qr-expired" });
    await new Promise((done) => setTimeout(done, 2_100));
    expect(codes).toEqual(["ABCD-EFGH"]);
    expect(sock.pairing).toEqual(["2348012345678"]);
    sock.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
  });

  it("stops asking for codes while WhatsApp rate-limits the number", async () => {
    const sockets: FakeSocket[] = [];
    const logs: string[] = [];
    let clock = 1_000;
    let stop = false;
    const pending = runConnection(
      deps({
        createSocket: async () => {
          const sock = new FakeSocket();
          sock.pairingError = new Error("rate-overlimit");
          sockets.push(sock);
          return sock;
        },
        authMode: "pairing",
        pairingPhone: "2348012345678",
        now: () => clock,
        shouldStop: () => stop,
        onLog: (_level, message) => logs.push(message),
      }),
    );
    await waitFor(() => sockets.length === 1 && sockets[0]!.hasListener("connection.update"));
    sockets[0]!.emit("connection.update", { qr: "one" });
    await waitFor(() => logs.some((line) => line.includes("rate-limiting")));
    sockets[0]!.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
    await waitFor(() => sockets.length === 2 && sockets[1]!.hasListener("connection.update"));
    sockets[1]!.emit("connection.update", { qr: "two" });
    await new Promise((done) => setTimeout(done, 2_100));
    expect(sockets[1]!.pairing).toEqual([]);
    clock += 31 * 60_000;
    sockets[1]!.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
    await waitFor(() => sockets.length === 3 && sockets[2]!.hasListener("connection.update"));
    sockets[2]!.emit("connection.update", { qr: "three" });
    await waitFor(() => sockets[2]!.pairing.length === 1);
    stop = true;
    sockets[2]!.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
    await pending;
  }, 15_000);

  it("after pair-success (515) reconnects with the same creds and holds refresh on the fresh link", async () => {
    const sockets: FakeSocket[] = [];
    let refreshes = 0;
    let loggedOut = 0;
    let stop = false;
    const pending = runConnection(
      deps({
        createSocket: async () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
        authMode: "pairing",
        pairingPhone: "2348012345678",
        pollMs: 60_000,
        refresh: async () => {
          refreshes += 1;
          return [];
        },
        onLoggedOut: async () => {
          loggedOut += 1;
        },
        shouldStop: () => stop,
      }),
    );
    await waitFor(() => sockets.length === 1 && sockets[0]!.hasListener("connection.update"));
    sockets[0]!.emit("connection.update", { qr: "one" });
    await waitFor(() => sockets[0]!.pairing.length === 1);
    sockets[0]!.authState.creds.registered = true;
    sockets[0]!.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 515 } } } });
    await waitFor(() => sockets.length === 2 && sockets[1]!.hasListener("connection.update"));
    sockets[1]!.authState.creds.registered = true;
    sockets[1]!.emit("connection.update", { connection: "open" });
    await new Promise((done) => setTimeout(done, 50));
    expect(refreshes).toBe(0);
    expect(loggedOut).toBe(0);
    expect(sockets[1]!.pairing).toEqual([]);
    stop = true;
    sockets[1]!.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
    await pending;
  }, 15_000);

  it("skips messages that WhatsApp re-delivers long after they were sent", async () => {
    const sock = new FakeSocket();
    const handled: string[] = [];
    let stop = false;
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        now: () => 1_700_000_000_000 + 60 * 60_000,
        shouldStop: () => stop,
        handleMessage: async (inbound) => {
          handled.push(inbound.text);
          return [];
        },
      }),
    );
    await waitFor(() => sock.hasListener("messages.upsert"));
    sock.emit("messages.upsert", {
      type: "notify",
      messages: [
        { key: { id: "old", remoteJid: "2348000000000@s.whatsapp.net", fromMe: false }, message: { conversation: "yes" }, messageTimestamp: 1_700_000_000 },
        { key: { id: "new", remoteJid: "2348000000000@s.whatsapp.net", fromMe: false }, message: { conversation: "hello" }, messageTimestamp: 1_700_003_500 },
      ],
    });
    await waitFor(() => handled.length === 1);
    await new Promise((done) => setTimeout(done, 30));
    expect(handled).toEqual(["hello"]);
    stop = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
    await pending;
  });

  it("describes a close reason without secrets", () => {
    const error = Object.assign(new Error("Stream Errored (conflict)"), {
      data: { tag: "stream:error", attrs: { code: "401" }, content: [{ tag: "conflict", attrs: { type: "device_removed" } }] },
    });
    expect(describeDisconnect(error)).toBe("Stream Errored (conflict) tag=stream:error code=401 children=conflict");
    expect(describeDisconnect(undefined)).toBe("no detail");
  });

  it("normalizes a trunk zero and retries when an unfinished pair is rejected", async () => {
    const sockets: FakeSocket[] = [];
    const codes: string[] = [];
    const logs: string[] = [];
    const pending = runConnection(
      deps({
        createSocket: async () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
        authMode: "pairing",
        pairingPhone: "23408023008587",
        onPairingCode: (code) => codes.push(code),
        onLog: (_level, message) => logs.push(message),
      }),
    );
    await waitFor(() => sockets.length === 1);
    sockets[0]?.emit("connection.update", { qr: "qr-payload" });
    await waitFor(() => codes.length === 1);
    expect(sockets[0]?.pairing).toEqual(["2348023008587"]);
    sockets[0]?.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    });
    await waitFor(() => sockets.length === 2);
    expect(logs.some((line) => line.includes("unfinished pairing"))).toBe(true);
    sockets[1]!.authState.creds.registered = true;
    sockets[1]?.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    });
    await pending;
  });

  it("stays up after logout, then asks for a new pairing code", async () => {
    let stopped = false;
    const sockets: FakeSocket[] = [];
    const logs: string[] = [];
    let cleared = 0;
    const pending = runConnection(
      deps({
        createSocket: async () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
        authMode: "qr",
        pairingPhone: "2348023008587",
        shouldStop: () => stopped,
        onLoggedOut: async () => {
          cleared += 1;
        },
        onLog: (_level, message) => logs.push(message),
      }),
    );
    await waitFor(() => sockets.length === 1);
    sockets[0]!.authState.creds.registered = true;
    sockets[0]?.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    });
    await waitFor(() => sockets.length === 2 && cleared === 1);
    expect(logs).toContain("Needs pairing: open /pair");
    sockets[1]?.emit("connection.update", { qr: "fresh-qr" });
    await waitFor(() => (sockets[1]?.pairing.length ?? 0) === 1);
    expect(sockets[1]?.pairing).toEqual(["2348023008587"]);
    stopped = true;
    sockets[1]?.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: new Error("shutdown") },
    });
    await pending;
  });

  it("reconnects after a dropped socket and stops after logout", async () => {
    const sockets: FakeSocket[] = [];
    const delays: number[] = [];
    const pending = runConnection(
      deps({
        createSocket: async () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
        sleep: async (ms) => {
          delays.push(ms);
        },
      }),
    );
    await waitFor(() => sockets.length === 1);
    sockets[0]?.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 408 } } },
    });
    await waitFor(() => sockets.length === 2);
    expect(delays.reduce((sum, ms) => sum + ms, 0)).toBe(1_000);
    expect(delays.every((ms) => ms <= 200)).toBe(true);
    if (sockets[1]) sockets[1].authState.creds.registered = true;
    sockets[1]?.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    });
    await pending;
  });

  it("stops an open socket on shutdown and does not open another during the reconnect wait", async () => {
    let stopped = false;
    const opened: { sock: FakeSocket | null } = { sock: null };
    const live = runConnection(
      deps({
        createSocket: async () => {
          const sock = new FakeSocket();
          sock.end = () => {
            sock.emit("connection.update", {
              connection: "close",
              lastDisconnect: { error: new Error("shutdown") },
            });
          };
          return sock;
        },
        shouldStop: () => stopped,
        onSocket: (sock) => {
          opened.sock = sock instanceof FakeSocket ? sock : null;
        },
      }),
    );
    await waitFor(() => opened.sock?.hasListener("connection.update") === true);
    stopped = true;
    opened.sock?.end();
    await live;

    stopped = false;
    const sockets: FakeSocket[] = [];
    const waiting = runConnection(
      deps({
        createSocket: async () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
        reconnectBaseMs: 5_000,
        shouldStop: () => stopped,
        sleep: async () => {
          stopped = true;
        },
      }),
    );
    await waitFor(() => sockets.length === 1);
    sockets[0]?.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 408 } } },
    });
    await waiting;
    expect(sockets).toHaveLength(1);
  });

  it("sends a group poll and turns the vote into the same command", async () => {
    const sock = new FakeSocket();
    const seen: InboundMessage[] = [];
    const menu: ReplyPrompt = {
      kind: "list",
      allowPoll: true,
      title: "Filter the list",
      buttonText: "Filters",
      sections: [{ title: "Type", choices: [{ id: "jobs type:internship", label: "Internships" }] }],
    };
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        interactiveMode: "auto",
        interactive: new RenderBook(),
        pollCipher: {
          decrypt: () => [createHash("sha256").update(Buffer.from("Internships")).digest()],
        },
        handleMessage: async (message) => {
          seen.push(message);
          if (message.text !== "!jobs") return [];
          return [
            {
              jid: "120363999@g.us",
              text: "@15550002222 Filter the list",
              mentions: ["15550002222@s.whatsapp.net"],
              prompt: menu,
            },
          ];
        },
      }),
    );
    await waitFor(() => sock.hasListener("messages.upsert"));
    sock.emit("messages.upsert", {
      type: "notify",
      messages: [
        {
          key: { id: "ask", remoteJid: "120363999@g.us", participant: "15550002222@s.whatsapp.net", fromMe: false },
          message: { conversation: "!jobs" },
          messageTimestamp: 1,
        },
      ],
    });
    await waitFor(() => sock.sent.length === 2);
    expect(sock.sent[0]).toMatchObject({
      jid: "120363999@g.us",
      text: "@15550002222 Filter the list\n\nVotes on this poll are visible to everyone in this chat.",
      mentions: ["15550002222@s.whatsapp.net"],
    });
    expect(sock.sent[0]?.poll).toBeUndefined();
    expect(sock.sent[1]).toMatchObject({
      jid: "120363999@g.us",
      poll: ["Internships"],
      mentions: ["15550002222@s.whatsapp.net"],
    });
    sock.emit("messages.upsert", {
      type: "notify",
      messages: [
        {
          key: { id: "vote", remoteJid: "120363999@g.us", participant: "15550002222@s.whatsapp.net", fromMe: false },
          message: {
            pollUpdateMessage: {
              pollCreationMessageKey: { id: "poll1" },
              vote: { encPayload: new Uint8Array([1]), encIv: new Uint8Array([2]) },
            },
          },
          messageTimestamp: 2,
        },
      ],
    });
    await waitFor(() => seen.length === 2);
    expect(seen[1]).toMatchObject({
      text: "jobs type:internship",
      senderJid: "15550002222@s.whatsapp.net",
      isGroup: true,
      replyTo: { id: "poll1", senderJid: "15550001111:1@s.whatsapp.net" },
    });
    sock.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
  });

  it("keeps a poll vote across restart, acts once, and acts again after an untap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-poll-"));
    const store = Store.open(join(dir, "polls.sqlite"));
    const menu: ReplyPrompt = {
      kind: "list",
      allowPoll: true,
      title: "Results",
      buttonText: "Results",
      sections: [{ title: "Apply", choices: [{ id: "apply 2", label: "Apply 2" }] }],
    };
    const seen: string[] = [];
    const first = new FakeSocket();
    const opened = runConnection(
      deps({
        createSocket: async () => first,
        interactiveMode: "off",
        pollStore: store,
        handleMessage: async (message) => {
          seen.push(message.text);
          if (message.text !== "!jobs") return [];
          return [{ jid: "120363999@g.us", text: "Reply with a number to apply", prompt: menu }];
        },
      }),
    );
    await waitFor(() => first.hasListener("messages.upsert"));
    first.emit("messages.upsert", {
      type: "notify",
      messages: [
        {
          key: { id: "ask", remoteJid: "120363999@g.us", participant: "15550002222@s.whatsapp.net", fromMe: false },
          message: { conversation: "!jobs" },
          messageTimestamp: 1,
        },
      ],
    });
    await waitFor(() => first.sent.some((item) => item.poll));
    first.authState.creds.registered = true;
    first.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await opened;

    const saved = store.getPoll("poll1");
    expect(saved?.secret).toHaveLength(32);
    expect(saved?.options.map((option) => option.name)).toEqual(["Apply 2"]);
    const creator = saved?.creatorJid ?? "";
    const secret = saved?.secret ?? new Uint8Array(32);
    const vote = (voterJid: string, names: readonly string[]) =>
      encryptPollVote({
        optionNames: names,
        pollCreatorJid: creator,
        pollMsgId: "poll1",
        pollEncKey: secret,
        voterJid,
      });
    const second = new FakeSocket();
    const restarted = runConnection(
      deps({
        createSocket: async () => second,
        interactiveMode: "off",
        pollStore: store,
        handleMessage: async (message) => {
          seen.push(message.text);
          return [];
        },
      }),
    );
    await waitFor(() => second.hasListener("messages.upsert"));
    const deliver = (id: string, names: readonly string[], voterJid = "15550002222@lid") => {
      const encrypted = vote(voterJid, names);
      second.emit("messages.upsert", {
        type: "notify",
        messages: [
          {
            key: {
              id,
              remoteJid: "120363999@g.us",
              participant: "15550002222@s.whatsapp.net",
              participantAlt: "15550002222@lid",
              fromMe: false,
            },
            message: {
              pollUpdateMessage: {
                pollCreationMessageKey: { id: "poll1" },
                vote: { encPayload: encrypted.encPayload, encIv: encrypted.encIv },
              },
            },
            messageTimestamp: 2,
          },
        ],
      });
    };
    deliver("vote-1", ["Apply 2"]);
    await waitFor(() => seen.includes("apply 2"));
    deliver("vote-2", ["Apply 2"]);
    deliver("vote-3", []);
    deliver("vote-4", ["Apply 2"]);
    await waitFor(() => seen.filter((text) => text === "apply 2").length === 2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen.filter((text) => text === "apply 2")).toEqual(["apply 2", "apply 2"]);
    second.authState.creds.registered = true;
    second.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await restarted;
    store.close();
  });

  it("does not send the numbered text twice when the poll send fails", async () => {
    const sock = new FakeSocket();
    sock.failPoll = true;
    const logs: string[] = [];
    const holder: { deliver: ((replies: Reply[]) => Promise<void>) | null } = { deliver: null };
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        interactiveMode: "off",
        onLog: (_level, message) => logs.push(message),
        bindDeliver: (fn) => {
          holder.deliver = fn;
        },
      }),
    );
    await waitFor(() => holder.deliver !== null);
    await holder.deliver?.([
      {
        jid: "120363999@g.us",
        text: "Reply with a number to apply",
        prompt: {
          kind: "list",
          allowPoll: true,
          title: "Results",
          buttonText: "Results",
          sections: [{ title: "Apply", choices: [{ id: "apply 1", label: "Apply 1" }] }],
        },
      },
    ]);
    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0]?.text).toContain("Reply with a number to apply");
    expect(sock.sent[0]?.poll).toBeUndefined();
    expect(logs.join(" ")).toContain("numbered reply was already sent");
    sock.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
  });

  it("relays quick-reply chips and falls back to numbered text when the send fails", async () => {
    const sock = new FakeSocket();
    sock.failRelay = true;
    const logs: string[] = [];
    const book = new RenderBook();
    const holder: { deliver: ((replies: Reply[]) => Promise<void>) | null } = { deliver: null };
    const prompt: ReplyPrompt = {
      kind: "buttons",
      allowPoll: false,
      title: "Submit this application?",
      buttonText: "Reply",
      sections: [{ title: "Application", choices: [{ id: "confirm", label: "Confirm" }, { id: "cancel", label: "Cancel" }] }],
    };
    const reply: Reply = {
      jid: "15550002222@s.whatsapp.net",
      text: "I'll apply.\n\n- *1. Confirm*\n- *2. Cancel*\nReply with a number or a keyword.",
      prompt,
    };
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        interactiveMode: "auto",
        interactive: book,
        onLog: (_level, message) => logs.push(message),
        bindDeliver: (fn) => {
          holder.deliver = fn;
        },
      }),
    );
    await waitFor(() => holder.deliver !== null);
    await holder.deliver?.([reply]);
    expect(sock.relayed).toHaveLength(1);
    expect(JSON.stringify(sock.relayed[0]?.message)).toContain("quick_reply");
    expect(sock.sent.map((item) => item.text)).toEqual([reply.text]);
    expect(book.isBlocked(reply.jid)).toBe(true);
    expect(logs.join(" ")).toContain("numbered text");
    sock.sent.length = 0;
    sock.relayed.length = 0;
    await holder.deliver?.([reply]);
    expect(sock.relayed).toHaveLength(0);
    expect(sock.sent.map((item) => item.text)).toEqual([reply.text]);

    const plain = new FakeSocket();
    const plainHolder: { deliver: ((replies: Reply[]) => Promise<void>) | null } = { deliver: null };
    const plainRun = runConnection(
      deps({
        createSocket: async () => plain,
        interactiveMode: "off",
        bindDeliver: (fn) => {
          plainHolder.deliver = fn;
        },
      }),
    );
    await waitFor(() => plainHolder.deliver !== null);
    await plainHolder.deliver?.([reply]);
    expect(plain.relayed).toHaveLength(0);
    expect(plain.sent.map((item) => item.text)).toEqual([reply.text]);

    const present = new FakeSocket();
    let bound = false;
    let presenceActions: {
      markRead: (message: InboundMessage) => Promise<void>;
      update: (jid: string, presence: "composing" | "paused") => Promise<void>;
    } = {
      markRead: async () => {},
      update: async () => {},
    };
    const presenceRun = runConnection(
      deps({
        createSocket: async () => present,
        bindPresence: (actions) => {
          presenceActions = actions;
          bound = true;
        },
      }),
    );
    await waitFor(() => bound);
    await presenceActions.markRead({
      id: "m1",
      chatJid: "120363999@g.us",
      senderJid: "15550002222@s.whatsapp.net",
      text: "!help",
      mentionedJids: [],
      isGroup: true,
      fromMe: false,
      timestamp: 1,
      document: null,
      audio: null,
      forwarded: false,
      replyTo: null,
    });
    await presenceActions.update("120363999@g.us", "composing");
    await presenceActions.update("120363999@g.us", "paused");
    expect(present.reads).toEqual([
      {
        remoteJid: "120363999@g.us",
        id: "m1",
        fromMe: false,
        participant: "15550002222@s.whatsapp.net",
      },
    ]);
    expect(present.presenceUpdates).toEqual([
      { presence: "composing", jid: "120363999@g.us" },
      { presence: "paused", jid: "120363999@g.us" },
    ]);
    present.authState.creds.registered = true;
    present.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await presenceRun;
    present.reads.length = 0;
    await presenceActions.markRead({
      id: "late",
      chatJid: "15550002222@s.whatsapp.net",
      senderJid: "15550002222@s.whatsapp.net",
      text: "hi",
      mentionedJids: [],
      isGroup: false,
      fromMe: false,
      timestamp: 1,
      document: null,
      audio: null,
      forwarded: false,
      replyTo: null,
    });
    expect(present.reads).toEqual([]);
    sock.authState.creds.registered = true;
    plain.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    plain.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
    await plainRun;
  });

  it("counts live group chatter, including a community, and skips the bot's own messages", async () => {
    const sock = new FakeSocket();
    const hits: TrafficHit[] = [];
    const lookups: string[] = [];
    sock.groupMetadata = async (jid) => {
      lookups.push(jid);
      return { isCommunityAnnounce: true, linkedParent: "120363000@g.us" };
    };
    const pending = runConnection(
      deps({
        createSocket: async () => sock,
        handleMessage: async () => [],
        recordTraffic: (hit) => {
          hits.push(hit);
        },
      }),
    );
    await waitFor(() => sock.hasListener("messages.upsert"));
    const group = (id: string): RawInbound => ({
      key: { id, remoteJid: "120363999@g.us", participant: "15550002222@s.whatsapp.net", fromMe: false },
      message: { conversation: "just chatting about 2348023008587" },
      messageTimestamp: 1_700_000_000,
    });
    sock.emit("messages.upsert", { type: "append", messages: [group("old")] });
    sock.emit("messages.upsert", {
      type: "notify",
      messages: [{ key: { id: "mine", remoteJid: "120363999@g.us", fromMe: true }, message: { conversation: "hello from me" } }],
    });
    sock.emit("messages.upsert", { type: "notify", messages: [group("g1"), group("g2")] });
    sock.emit("messages.upsert", { type: "notify", messages: [rawHelp] });
    await waitFor(() => hits.length === 3);
    expect(lookups).toEqual(["120363999@g.us"]);
    expect(hits.filter((hit) => hit.isGroup)).toEqual([
      { senderJid: "15550002222@s.whatsapp.net", isGroup: true, community: true, at: 1_700_000_000_000 },
      { senderJid: "15550002222@s.whatsapp.net", isGroup: true, community: true, at: 1_700_000_000_000 },
    ]);
    expect(hits.filter((hit) => !hit.isGroup)).toEqual([
      { senderJid: "15550002222@s.whatsapp.net", isGroup: false, community: false, at: 1000 },
    ]);
    expect(JSON.stringify(hits)).not.toContain("just chatting");
    expect(JSON.stringify(hits)).not.toContain("2348023008587");
    sock.authState.creds.registered = true;
    sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await pending;
  });
});

it("sends a job link preview and plain text when the page cannot be read", async () => {
  const sock = new FakeSocket();
  const holder: { deliver: ((replies: Reply[]) => Promise<void>) | null } = { deliver: null };
  const pending = runConnection(
    deps({
      createSocket: async () => sock,
      linkPreview: async (url) =>
        url.endsWith("/1") ? { url, matchedText: url, title: "Ward nurse", description: "Lagos" } : null,
      bindDeliver: (deliver) => {
        holder.deliver = deliver;
      },
    }),
  );
  await waitFor(() => holder.deliver !== null);
  await holder.deliver?.([
    { jid: "15550002222@s.whatsapp.net", text: "- *1. Ward nurse* — Kuda\n  https://jobs.example/1" },
    {
      jid: "15550002222@s.whatsapp.net",
      text: "https://jobs.example/1\n- *1. Ward nurse* — Kuda",
      previewUrl: "https://jobs.example/1",
    },
    {
      jid: "15550002222@s.whatsapp.net",
      text: "https://jobs.example/2\n- *2. Other* — Kuda",
      previewUrl: "https://jobs.example/2",
    },
  ]);
  expect(sock.sent[0]?.linkPreview).toBeNull();
  expect(sock.sent[0]?.text).toContain("https://jobs.example/1");
  expect(sock.sent[1]?.linkPreview).toMatchObject({ title: "Ward nurse" });
  expect(sock.sent[1]?.text.startsWith("https://jobs.example/1")).toBe(true);
  expect(sock.sent[2]?.linkPreview).toBeNull();
  expect(sock.sent[2]?.text).toContain("https://jobs.example/2");
  sock.authState.creds.registered = true;
  sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
  await pending;
});

it("sends a confirmation image before the text, and still sends the text if the file is missing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kngfshr-shot-"));
  const path = join(dir, "proof.jpg");
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  writeFileSync(path, jpeg);
  const sock = new FakeSocket();
  const logs: string[] = [];
  const holder: { deliver: ((replies: Reply[]) => Promise<void>) | null } = { deliver: null };
  const pending = runConnection(
    deps({
      createSocket: async () => sock,
      onLog: (_level, message) => logs.push(message),
      bindDeliver: (deliver) => {
        holder.deliver = deliver;
      },
    }),
  );
  await waitFor(() => holder.deliver !== null);
  await holder.deliver?.([
    {
      jid: "15550002222@s.whatsapp.net",
      text: "Submitted: Ward nurse\n1 of 2 left today",
      imagePath: path,
      imageCaption: "Ward nurse\nKuda\n14 Nov 2023, 23:13",
    },
  ]);
  expect(Buffer.from(sock.sent[0]?.image ?? [])).toEqual(Buffer.from(jpeg));
  expect(sock.sent[0]?.caption).toContain("Ward nurse");
  expect(sock.sent[0]?.caption).toContain("Kuda");
  expect(sock.sent[1]?.text).toContain("1 of 2 left today");
  sock.sent.length = 0;
  await holder.deliver?.([
    { jid: "15550002222@s.whatsapp.net", text: "Submitted anyway", imagePath: join(dir, "missing.jpg") },
  ]);
  expect(sock.sent.map((item) => item.text)).toEqual(["Submitted anyway"]);
  expect(logs.join(" ")).toContain("Confirmation image failed");
  const cvPath = join(dir, "Ada.pdf");
  const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46]);
  writeFileSync(cvPath, pdf);
  sock.sent.length = 0;
  await holder.deliver?.([
    {
      jid: "15550002222@s.whatsapp.net",
      text: "Copy these answers:\nName: Ada Lovelace",
      documentPath: cvPath,
      documentName: "Ada.pdf",
      documentMime: "application/pdf",
    },
  ]);
  expect(Buffer.from(sock.sent[0]?.document ?? [])).toEqual(Buffer.from(pdf));
  expect(sock.sent[0]?.fileName).toBe("Ada.pdf");
  expect(sock.sent[0]?.mimetype).toBe("application/pdf");
  expect(sock.sent[1]?.text).toContain("Ada Lovelace");
  sock.sent.length = 0;
  await holder.deliver?.([
    { jid: "15550002222@s.whatsapp.net", text: "Apply here", documentPath: join(dir, "missing.pdf") },
  ]);
  expect(sock.sent.map((item) => item.text)).toEqual(["Apply here"]);
  expect(logs.join(" ")).toContain("CV file failed");
  sock.authState.creds.registered = true;
  sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
  await pending;
});

it("sends a calendar card after the text, and still sends the text if the card fails", async () => {
  const sock = new FakeSocket();
  const logs: string[] = [];
  const holder: { deliver: ((replies: Reply[]) => Promise<void>) | null } = { deliver: null };
  const pending = runConnection(
    deps({
      createSocket: async () => sock,
      onLog: (_level, message) => logs.push(message),
      bindDeliver: (deliver) => {
        holder.deliver = deliver;
      },
    }),
  );
  await waitFor(() => holder.deliver !== null);
  await holder.deliver?.([
    {
      jid: "15550002222@s.whatsapp.net",
      text: "Calendar card for Ward nurse.",
      event: {
        name: "Deadline: Ward nurse at Kuda",
        description: "Lagos\nhttps://jobs.example/ward",
        startMs: 1_000,
        endMs: 3_600_000 + 1_000,
      },
    },
  ]);
  expect(sock.sent[0]?.text).toContain("Calendar card for Ward nurse");
  expect(sock.sent[1]?.event).toEqual({
    name: "Deadline: Ward nurse at Kuda",
    startMs: 1_000,
    endMs: 3_600_000 + 1_000,
  });
  sock.sent.length = 0;
  sock.failEvent = true;
  await holder.deliver?.([
    {
      jid: "15550002222@s.whatsapp.net",
      text: "Calendar card for Ward nurse.",
      event: { name: "Deadline: Ward nurse", description: "", startMs: 1_000, endMs: 2_000 },
    },
  ]);
  expect(sock.sent.map((item) => item.text)).toEqual(["Calendar card for Ward nurse."]);
  expect(logs.join(" ")).toContain("Calendar card failed");
  sock.authState.creds.registered = true;
  sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
  await pending;
});

it("sends one office pin and keeps reminder numbers when polls are off", async () => {
  const sock = new FakeSocket();
  const holder: { deliver: ((replies: Reply[]) => Promise<void>) | null } = { deliver: null };
  const pending = runConnection(
    deps({
      createSocket: async () => sock,
      pollsEnabled: false,
      bindDeliver: (deliver) => {
        holder.deliver = deliver;
      },
    }),
  );
  await waitFor(() => holder.deliver !== null);
  await holder.deliver?.([
    {
      jid: "15550002222@s.whatsapp.net",
      text: "",
      location: { latitude: 6.45, longitude: 3.4, name: "Kuda", address: "Lagos, Nigeria" },
    },
  ]);
  expect(sock.sent).toEqual([
    {
      jid: "15550002222@s.whatsapp.net",
      text: "",
      location: { latitude: 6.45, longitude: 3.4, name: "Kuda", address: "Lagos, Nigeria" },
    },
  ]);
  sock.sent.length = 0;
  await holder.deliver?.([
    {
      jid: "15550002222@s.whatsapp.net",
      text: "Reminder: Ward nurse closes tomorrow.\n\n• *1. Done*\n• *2. Remind me later*\n• *3. Stop reminders*\nReply with a number or a keyword.",
      prompt: reminderPrompt(),
    },
  ]);
  expect(sock.sent.some((item) => item.poll)).toBe(false);
  expect(sock.sent.map((item) => item.text).join("\n")).toContain("1. Done");
  expect(sock.sent.map((item) => item.text).join("\n")).toContain("Stop reminders");
  sock.authState.creds.registered = true;
  sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
  await pending;
});

it("refreshes pending work as soon as WhatsApp connects", async () => {
  const sock = new FakeSocket();
  let refreshes = 0;
  const pending = runConnection(
    deps({
      createSocket: async () => sock,
      pollMs: 60_000,
      refresh: async () => {
        refreshes += 1;
        return [{ jid: "15550002222@s.whatsapp.net", text: "due reminder" }];
      },
    }),
  );
  await waitFor(() => sock.hasListener("connection.update"));
  sock.emit("connection.update", { connection: "open" });
  await waitFor(() => sock.sent.some((item) => item.text === "due reminder"));
  expect(refreshes).toBe(1);
  sock.authState.creds.registered = true;
  sock.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
  await pending;
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > 2_000) throw new Error("timed out waiting for connection");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
