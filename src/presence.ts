import type { InboundMessage } from "./types.js";

/** How often a long reply refreshes the typing indicator. WhatsApp drops it after about ten seconds. */
export const PRESENCE_REFRESH_MS = 8_000;

/** Longest a receipt or typing update may hold up a reply. */
export const PRESENCE_TIMEOUT_MS = 5_000;

/**
 * Presence this bot sends. `recording` is reserved for a future voice note and is never used.
 */
export type OutboundPresence = "composing" | "paused";

export interface ReadTarget {
  remoteJid: string;
  id: string;
  fromMe: false;
  participant?: string;
}

export function readTarget(message: InboundMessage): ReadTarget {
  return {
    remoteJid: message.chatJid,
    id: message.id,
    fromMe: false,
    ...(message.isGroup ? { participant: message.senderJid } : {}),
  };
}

interface Cancel {
  cancel(): void;
}

/**
 * Blue ticks and the typing indicator for a message the bot is answering.
 * Read receipts fire when the message is accepted. Typing starts only around
 * the work itself, so a group lane types for the current item and not the ones waiting.
 */
export class PresenceController {
  private readonly depth = new Map<string, number>();
  private readonly timers = new Map<string, Cancel>();
  private readonly generation = new Map<string, number>();

  constructor(
    private readonly options: {
      readReceipts: boolean;
      typingIndicator: boolean;
      markRead: (message: InboundMessage) => Promise<void>;
      update: (jid: string, presence: OutboundPresence) => Promise<void>;
      schedule?: (ms: number, run: () => void) => Cancel;
      refreshMs?: number;
    },
  ) {}

  private readonly readIds = new Set<string>();

  /** Blue ticks once per message; failures are swallowed. */
  async markRead(message: InboundMessage): Promise<void> {
    if (!this.options.readReceipts) return;
    const key = `${message.chatJid}|${message.id}`;
    if (this.readIds.has(key)) return;
    this.readIds.add(key);
    if (this.readIds.size > 2000) this.readIds.delete(this.readIds.values().next().value as string);
    await this.safe(() => this.options.markRead(message));
  }

  /**
   * Send `composing` now and again every {@link PRESENCE_REFRESH_MS} until `run` finishes, then `paused`.
   * Overlapping calls for the same chat share one indicator and pause only when the last one ends.
   */
  withTyping<T>(jid: string, run: () => Promise<T>): Promise<T> {
    if (!this.options.typingIndicator) return run();
    return this.held(jid, run);
  }

  /** Same as {@link withTyping}. */
  typing<T>(jid: string, run: () => Promise<T>): Promise<T> {
    return this.withTyping(jid, run);
  }

  private async held<T>(jid: string, run: () => Promise<T>): Promise<T> {
    await this.begin(jid);
    try {
      return await run();
    } finally {
      await this.end(jid);
    }
  }

  private async begin(jid: string): Promise<void> {
    const count = (this.depth.get(jid) ?? 0) + 1;
    this.depth.set(jid, count);
    if (count > 1) return;
    await this.safe(() => this.options.update(jid, "composing"));
    const generation = (this.generation.get(jid) ?? 0) + 1;
    this.generation.set(jid, generation);
    const timer = (this.options.schedule ?? interval)(this.options.refreshMs ?? PRESENCE_REFRESH_MS, () => {
      if (this.generation.get(jid) !== generation) return;
      void this.safe(() => this.options.update(jid, "composing"));
    });
    this.timers.set(jid, timer);
  }

  private async end(jid: string): Promise<void> {
    const count = (this.depth.get(jid) ?? 0) - 1;
    if (count > 0) {
      this.depth.set(jid, count);
      return;
    }
    this.depth.delete(jid);
    this.disarm(jid);
    await this.safe(() => this.options.update(jid, "paused"));
  }

  private disarm(jid: string): void {
    this.timers.get(jid)?.cancel();
    this.timers.delete(jid);
    this.generation.set(jid, (this.generation.get(jid) ?? 0) + 1);
  }

  private async safe(run: () => Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PRESENCE_TIMEOUT_MS);
      timer.unref?.();
    });
    try {
      await Promise.race([run(), stalled]);
    } catch {
      // A failed or stalled receipt or presence update must not drop the reply.
    } finally {
      clearTimeout(timer);
    }
  }
}

function interval(ms: number, run: () => void): Cancel {
  const timer = setInterval(run, ms);
  timer.unref?.();
  return { cancel: () => clearInterval(timer) };
}
