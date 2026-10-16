import type { NormalizedSearch, SearchConflict } from "../pipeline/normalize.js";

export interface PendingPick {
  spec: NormalizedSearch;
  conflict: SearchConflict;
}

/** The current search, an unanswered A/B poll, and how many saved rows were already shown. */
export class SpecBook {
  private readonly specs = new Map<string, NormalizedSearch>();
  private readonly picks = new Map<string, PendingPick>();
  private readonly shown = new Map<string, number>();

  get(userJid: string): NormalizedSearch | null {
    return this.specs.get(userJid) ?? null;
  }

  set(userJid: string, spec: NormalizedSearch): void {
    this.specs.set(userJid, spec);
  }

  clear(userJid: string): void {
    this.specs.delete(userJid);
    this.picks.delete(userJid);
    this.shown.delete(userJid);
  }

  setPick(userJid: string, pick: PendingPick): void {
    this.picks.set(userJid, pick);
  }

  takePick(userJid: string): PendingPick | null {
    return this.picks.get(userJid) ?? null;
  }

  clearPick(userJid: string): void {
    this.picks.delete(userJid);
  }

  shownCount(userJid: string): number {
    return this.shown.get(userJid) ?? 0;
  }

  setShown(userJid: string, count: number): void {
    this.shown.set(userJid, count);
  }
}

export type PollBypass = "show" | "new" | { pick: 0 | 1 | "both" };

/** Poll votes and the results menu. These never go to Jev. */
export function pollBypass(text: string): PollBypass | null {
  const trimmed = text.trim().toLowerCase();
  if (trimmed === "more like this") return "show";
  if (trimmed === "new search") return "new";
  const pick = /^pick (0|1|both)$/.exec(trimmed);
  const which = pick?.[1];
  if (which === "both") return { pick: "both" };
  if (which === "0") return { pick: 0 };
  if (which === "1") return { pick: 1 };
  return null;
}
