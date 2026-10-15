import { describe, expect, it } from "vitest";

import { PRESENCE_REFRESH_MS, PresenceController, readTarget } from "./presence.js";
import type { InboundMessage } from "./types.js";

const USER = "15550002222@s.whatsapp.net";
const GROUP = "120363999@g.us";

describe("PresenceController", () => {
  it("marks a handled message read, types while it runs, and pauses when it finishes", async () => {
    const reads: string[] = [];
    const updates: string[] = [];
    const refresh: { run: (() => void) | null } = { run: null };
    let refreshMs = 0;
    const presence = controller({
      markRead: async (message) => {
        reads.push(message.id);
      },
      update: async (jid, kind) => {
        updates.push(`${kind}:${jid}`);
      },
      schedule: (ms, run) => {
        refreshMs = ms;
        refresh.run = run;
        return { cancel: () => { refresh.run = null; } };
      },
    });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    expect(PRESENCE_REFRESH_MS).toBe(8_000);
    const pending = presence.withTyping(USER, async () => {
      await presence.markRead(dm("m1"));
      await held;
      return "done";
    });
    await flush();
    expect(updates).toEqual([`composing:${USER}`]);
    expect(refreshMs).toBe(PRESENCE_REFRESH_MS);
    refresh.run?.();
    expect(updates).toEqual([`composing:${USER}`, `composing:${USER}`]);
    release();
    await expect(pending).resolves.toBe("done");
    expect(updates.at(-1)).toBe(`paused:${USER}`);
    expect(refresh.run).toBeNull();
    expect(reads).toEqual(["m1"]);
    expect(readTarget(dm("m1"))).toEqual({ remoteJid: USER, id: "m1", fromMe: false });
    expect(readTarget(group("g1"))).toEqual({
      remoteJid: GROUP,
      id: "g1",
      fromMe: false,
      participant: USER,
    });
  });

  it("keeps typing until the last overlapping reply in that chat finishes", async () => {
    const updates: string[] = [];
    const presence = controller({
      update: async (_jid, kind) => {
        updates.push(kind);
      },
    });
    let releaseFirst: () => void = () => {};
    let releaseSecond: () => void = () => {};
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondHeld = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const first = presence.typing(USER, () => firstHeld);
    const second = presence.typing(USER, () => secondHeld);
    await flush();
    expect(updates).toEqual(["composing"]);
    releaseFirst();
    await first;
    expect(updates).toEqual(["composing"]);
    releaseSecond();
    await second;
    expect(updates).toEqual(["composing", "paused"]);
  });

  it("skips receipts and typing when the flags are off, and ignores a failed receipt", async () => {
    const updates: string[] = [];
    const quiet = new PresenceController({
      readReceipts: false,
      typingIndicator: false,
      markRead: async () => {
        throw new Error("should not be called");
      },
      update: async () => {
        throw new Error("should not be called");
      },
    });
    await quiet.markRead(dm("m1"));
    await expect(quiet.typing(USER, async () => "ok")).resolves.toBe("ok");
    expect(updates).toEqual([]);

    const flaky = controller({
      markRead: async () => {
        throw new Error("receipt failed");
      },
      update: async (_jid, kind) => {
        updates.push(kind);
      },
    });
    await flaky.markRead(dm("m2"));
    await expect(flaky.typing(USER, async () => "still")).resolves.toBe("still");
    expect(updates).toEqual(["composing", "paused"]);
  });
});

function controller(overrides: Partial<ConstructorParameters<typeof PresenceController>[0]>): PresenceController {
  return new PresenceController({
    readReceipts: true,
    typingIndicator: true,
    markRead: async () => {},
    update: async () => {},
    schedule: () => ({ cancel() {} }),
    ...overrides,
  });
}

function dm(id: string): InboundMessage {
  return message(id, USER, false);
}

function group(id: string): InboundMessage {
  return message(id, GROUP, true);
}

function message(id: string, chatJid: string, isGroup: boolean): InboundMessage {
  return {
    id,
    chatJid,
    senderJid: USER,
    text: "!help",
    mentionedJids: [],
    isGroup,
    fromMe: false,
    timestamp: 0,
    document: null,
    audio: null,
    forwarded: false,
    replyTo: null,
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}
