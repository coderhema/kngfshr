/** TinyFish Browser API concurrent session limit. */
export const BROWSER_SESSION_LIMIT = 5;
const MAX_BACKOFF_MS = 30_000;
const MAX_RETRY_AFTER_MS = 60_000;

export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  const raw = header?.trim() ?? "";
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.round(seconds * 1000), MAX_RETRY_AFTER_MS);
  const date = Date.parse(raw);
  if (!Number.isFinite(date)) return null;
  return Math.min(Math.max(0, date - now), MAX_RETRY_AFTER_MS);
}

/** Wait used after a 429 when the server did not say how long. */
export function backoffMs(attempt: number): number {
  const step = Math.max(0, attempt);
  return Math.min(1000 * 2 ** step, MAX_BACKOFF_MS);
}

/**
 * Caps in-flight work. acquire waits in line. hold/finish pair a started id with one release.
 * abandon releases a slot that never received an id.
 */
export class SlotGate {
  private active = 0;
  private readonly held = new Set<string>();
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  hold(id: string): void {
    if (id) this.held.add(id);
  }

  /** Release the slot for a finished id. A second finish is a no-op. */
  finish(id: string): void {
    if (!id || !this.held.delete(id)) return;
    this.release();
  }

  abandon(): void {
    this.release();
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}
