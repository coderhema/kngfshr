import type { InboundMessage, Reply } from "./types.js";

interface Waiting {
  dedupeKey: string;
  started: boolean;
  run: () => Promise<Reply[]>;
  resolve: (value: Reply[]) => void;
  reject: (error: unknown) => void;
}

interface Lane {
  activeKey: string | null;
  pumping: boolean;
  items: Waiting[];
}

/**
 * One FIFO lane per group. A repeat of a question that is already waiting
 * or being answered for that sender is dropped. An acknowledgement is sent
 * only when the new question is still waiting after ackAfterMs.
 */
export class GroupQueue {
  private readonly lanes = new Map<string, Lane>();

  constructor(
    private readonly options: {
      ackAfterMs: number;
      sleep: (ms: number) => Promise<void>;
      onAck: (message: InboundMessage, position: number) => void;
    },
  ) {}

  enqueue(input: {
    groupJid: string;
    dedupeKey: string;
    message: InboundMessage;
    run: () => Promise<Reply[]>;
  }): Promise<Reply[]> {
    const lane = this.lane(input.groupJid);
    if (lane.activeKey === input.dedupeKey || lane.items.some((item) => item.dedupeKey === input.dedupeKey)) {
      return Promise.resolve([]);
    }
    const position = (lane.activeKey ? 1 : 0) + lane.items.length + 1;
    return new Promise((resolve, reject) => {
      const entry: Waiting = {
        dedupeKey: input.dedupeKey,
        started: false,
        run: input.run,
        resolve,
        reject,
      };
      lane.items.push(entry);
      if (position >= 2) this.armAck(entry, input.message, position);
      if (!lane.pumping) void this.pump(lane);
    });
  }

  private lane(groupJid: string): Lane {
    const existing = this.lanes.get(groupJid);
    if (existing) return existing;
    const created: Lane = { activeKey: null, pumping: false, items: [] };
    this.lanes.set(groupJid, created);
    return created;
  }

  private armAck(entry: Waiting, message: InboundMessage, position: number): void {
    void this.options
      .sleep(this.options.ackAfterMs)
      .then(() => {
        if (entry.started) return;
        this.options.onAck(message, position);
      })
      .catch(() => {});
  }

  private async pump(lane: Lane): Promise<void> {
    lane.pumping = true;
    while (lane.items.length > 0) {
      const entry = lane.items.shift();
      if (!entry) break;
      entry.started = true;
      lane.activeKey = entry.dedupeKey;
      try {
        entry.resolve(await entry.run());
      } catch (error) {
        entry.reject(error);
      } finally {
        lane.activeKey = null;
      }
    }
    lane.pumping = false;
  }
}
