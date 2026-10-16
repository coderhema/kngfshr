/** TinyFish search allows 28 calls a minute. X-domain searches use this same budget. */
export const SEARCH_LIMIT_PER_MINUTE = 28;
export const PIPELINE_BUDGET_MS = 25_000;
export const BROWSER_SESSION_CAP = 5;
export const PAGE_SIZE = 5;

export interface SearchMeter {
  take(source: string): boolean;
  readonly used: number;
  count(source: string): number;
}

export function createSearchMeter(limit = SEARCH_LIMIT_PER_MINUTE): SearchMeter {
  const counts = new Map<string, number>();
  let used = 0;
  return {
    take(source: string): boolean {
      if (used >= limit) return false;
      used += 1;
      counts.set(source, (counts.get(source) ?? 0) + 1);
      return true;
    },
    get used() {
      return used;
    },
    count(source: string): number {
      return counts.get(source) ?? 0;
    },
  };
}
