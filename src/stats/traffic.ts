import { createHmac } from "node:crypto";

import type { JevLog, SearchReport } from "../jobs/diagnostics.js";

/** Signals Baileys puts on a group. Subject and JID are intentionally not part of this. */
export interface CommunitySignals {
  isCommunity?: boolean;
  isCommunityAnnounce?: boolean;
  linkedParent?: string | null;
}

export interface TrafficHit {
  senderJid: string;
  isGroup: boolean;
  community: boolean;
  at: number;
}

export interface TrafficCounts {
  messages: number;
  dms: number;
  groups: number;
  community: number;
}

export interface TrafficSnapshot {
  users: number;
  messages: number;
  dms: number;
  groups: number;
  community: number;
  today: TrafficCounts;
  week: TrafficCounts;
  /** Recent job searches. Absent on the public counts page. */
  searches?: readonly SearchReport[];
  /** Routed decisions. Absent on the public counts page. */
  decisions?: readonly JevLog[];
}

export const TRAFFIC_BUCKETS = ["messages", "dms", "groups", "community"] as const;
export type TrafficBucket = (typeof TRAFFIC_BUCKETS)[number];

const DAY_MS = 86_400_000;

/** Announcement groups and groups linked to a community. A normal group is not. */
export function isCommunityGroup(meta: CommunitySignals | null | undefined): boolean {
  if (!meta) return false;
  if (meta.isCommunity === true) return true;
  if (meta.isCommunityAnnounce === true) return true;
  return typeof meta.linkedParent === "string" && meta.linkedParent.trim().length > 0;
}

/** HMAC so the stored value cannot be looked up as a phone number without the salt. */
export function hashUser(jid: string, salt: string): string {
  return createHmac("sha256", salt).update(jid).digest("hex");
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Today and the six UTC days before it, oldest first. */
export function recentDays(nowMs: number, count = 7): string[] {
  const today = Date.parse(`${utcDay(nowMs)}T00:00:00.000Z`);
  const days: string[] = [];
  for (let ago = count - 1; ago >= 0; ago -= 1) {
    days.push(new Date(today - ago * DAY_MS).toISOString().slice(0, 10));
  }
  return days;
}

export function emptyCounts(): TrafficCounts {
  return { messages: 0, dms: 0, groups: 0, community: 0 };
}

export function addBucket(target: TrafficCounts, bucket: string, count: number): void {
  switch (bucket) {
    case "messages":
      target.messages += count;
      return;
    case "dms":
      target.dms += count;
      return;
    case "groups":
      target.groups += count;
      return;
    case "community":
      target.community += count;
      return;
    default:
      return;
  }
}
