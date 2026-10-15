import { describe, expect, it } from "vitest";

import { GroupQueue } from "./group-queue.js";
import type { InboundMessage, Reply } from "./types.js";

const GROUP = "120363999@g.us";
const OTHER = "120363888@g.us";

describe("GroupQueue", () => {
  it("answers one group in arrival order and acks a long wait", async () => {
    const order: string[] = [];
    const acks: Array<{ id: string; position: number }> = [];
    let releaseFirst: () => void = () => {};
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const queue = new GroupQueue({
      ackAfterMs: 0,
      sleep: async () => {},
      onAck: (message, position) => acks.push({ id: message.id, position }),
    });

    const first = queue.enqueue({
      groupJid: GROUP,
      dedupeKey: "a|jobs",
      message: inbound("a", "15550001111@s.whatsapp.net"),
      run: async () => {
        order.push("a");
        await firstHeld;
        return [{ jid: GROUP, text: "a" }];
      },
    });
    const second = queue.enqueue({
      groupJid: GROUP,
      dedupeKey: "b|jobs",
      message: inbound("b", "15550002222@s.whatsapp.net"),
      run: async () => {
        order.push("b");
        return [{ jid: GROUP, text: "b" }];
      },
    });
    const duplicate = await queue.enqueue({
      groupJid: GROUP,
      dedupeKey: "b|jobs",
      message: inbound("b2", "15550002222@s.whatsapp.net"),
      run: async () => {
        order.push("dup");
        return [{ jid: GROUP, text: "dup" }];
      },
    });
    await flush();
    expect(duplicate).toEqual([]);
    expect(acks).toEqual([{ id: "b", position: 2 }]);
    expect(order).toEqual(["a"]);

    releaseFirst();
    const [firstReplies, secondReplies] = await Promise.all([first, second]);
    expect(order).toEqual(["a", "b"]);
    expect(firstReplies[0]?.text).toBe("a");
    expect(secondReplies[0]?.text).toBe("b");
  });

  it("runs different groups at the same time and skips the ack when the wait is short", async () => {
    const acks: string[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = new GroupQueue({
      ackAfterMs: 60_000,
      sleep: () => held,
      onAck: (message) => acks.push(message.id),
    });
    const started: string[] = [];
    const left = queue.enqueue({
      groupJid: GROUP,
      dedupeKey: "left",
      message: inbound("left", "15550001111@s.whatsapp.net"),
      run: async () => {
        started.push("left");
        return [{ jid: GROUP, text: "left" }];
      },
    });
    const right = queue.enqueue({
      groupJid: OTHER,
      dedupeKey: "right",
      message: inbound("right", "15550002222@s.whatsapp.net"),
      run: async () => {
        started.push("right");
        return [{ jid: OTHER, text: "right" }];
      },
    });
    const behind = queue.enqueue({
      groupJid: GROUP,
      dedupeKey: "behind",
      message: inbound("behind", "15550003333@s.whatsapp.net"),
      run: async () => {
        started.push("behind");
        return [{ jid: GROUP, text: "behind" }];
      },
    });
    await flush();
    expect(started.sort()).toEqual(["behind", "left", "right"]);
    expect(acks).toEqual([]);
    release();
    await flush();
    const replies = await Promise.all([left, right, behind]);
    expect(replies.map((item) => item[0]?.text).sort()).toEqual(["behind", "left", "right"]);
    expect(acks).toEqual([]);
  });
});

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function inbound(id: string, senderJid: string): InboundMessage {
  return {
    id,
    chatJid: GROUP,
    senderJid,
    text: "jobs",
    mentionedJids: [],
    isGroup: true,
    fromMe: false,
    timestamp: 0,
    document: null,
    audio: null,
    forwarded: false,
    replyTo: null,
  };
}
