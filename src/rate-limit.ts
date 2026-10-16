export type RateDecision = "allow" | "warn" | "silent";

/**
 * Sliding-window limiter. The first excess event warns once; later excess
 * events in the same window stay silent so the bot does not spam a slow-down.
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly warnedAt = new Map<string, number>();

  check(key: string, limit: number, windowMs: number, now: number): RateDecision {
    const windowStart = now - windowMs;
    const recent = (this.hits.get(key) ?? []).filter((stamp) => stamp > windowStart);
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      const warned = this.warnedAt.get(key);
      if (warned === undefined || warned <= windowStart) {
        this.warnedAt.set(key, now);
        return "warn";
      }
      return "silent";
    }
    recent.push(now);
    this.hits.set(key, recent);
    return "allow";
  }
}

/** Drops duplicate WhatsApp message ids and identical commands fired back to back. */
export class DuplicateFilter {
  private readonly ids = new Map<string, number>();
  private readonly texts = new Map<string, number>();

  rememberId(id: string, now: number): boolean {
    return this.remember(this.ids, id, now, 10 * 60_000, 500);
  }

  rememberText(key: string, now: number, windowMs: number): boolean {
    return this.remember(this.texts, key, now, windowMs, 500);
  }

  /** True when this text key was stored inside the window. Does not record a new one. */
  seenText(key: string, now: number, windowMs: number): boolean {
    const previous = this.texts.get(key);
    return previous !== undefined && now - previous < windowMs;
  }

  private remember(
    store: Map<string, number>,
    key: string,
    now: number,
    windowMs: number,
    cap: number,
  ): boolean {
    const previous = store.get(key);
    if (previous !== undefined && now - previous < windowMs) return false;
    store.set(key, now);
    if (store.size > cap) {
      const oldest = store.keys().next().value;
      if (oldest !== undefined) store.delete(oldest);
    }
    return true;
  }
}

/**
 * Spaces outbound WhatsApp sends. Callers should wait until the returned
 * timestamp before sending, so a burst of replies cannot look like spam.
 */
export class OutboundGate {
  private stamps: number[] = [];

  constructor(
    private readonly minGapMs: number,
    private readonly maxPerWindow: number,
    private readonly windowMs: number,
  ) {}

  reserve(now: number): number {
    const windowStart = now - this.windowMs;
    this.stamps = this.stamps.filter((stamp) => stamp > windowStart);
    let at = now;
    const last = this.stamps[this.stamps.length - 1];
    if (last !== undefined && last + this.minGapMs > at) {
      at = last + this.minGapMs;
    }
    if (this.stamps.length >= this.maxPerWindow) {
      const oldest = this.stamps[0];
      if (oldest !== undefined && oldest + this.windowMs > at) {
        at = oldest + this.windowMs;
      }
    }
    this.stamps.push(at);
    return at;
  }
}
