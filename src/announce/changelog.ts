export const INACTIVE_MS = 60 * 24 * 60 * 60 * 1000;

export interface Announcement {
  version: string;
  text: string;
}

export interface SeenChat {
  jid: string;
  kind: "dm" | "group";
  lastSeen: number;
  updatesOff: boolean;
}

export function latestAnnouncement(markdown: string): Announcement | null {
  const matches = [...markdown.matchAll(/^##\s+(.+)\s*$/gm)];
  const last = matches[matches.length - 1];
  if (!last) return null;
  const version = (last[1] ?? "").trim();
  const start = (last.index ?? 0) + last[0].length;
  const text = markdown.slice(start).trim();
  if (!version || !text) return null;
  return { version, text: clip(text) };
}

export function announcementBody(announcement: Announcement): string {
  return `What's new (${announcement.version})\n${announcement.text}\n\nReply !updates off if you don't want these.`;
}

export function announcementAudience(chats: readonly SeenChat[], now: number): { send: SeenChat[]; skipped: number } {
  const send: SeenChat[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  for (const chat of chats) {
    if (seen.has(chat.jid)) continue;
    seen.add(chat.jid);
    if (chat.updatesOff || now - chat.lastSeen >= INACTIVE_MS) {
      skipped += 1;
      continue;
    }
    send.push(chat);
  }
  return { send, skipped };
}

/** Random pause between chats, from 3s through 8s. */
export function announceGapMs(unitRandom: number): number {
  const unit = Math.min(1, Math.max(0, unitRandom));
  return 3_000 + Math.floor(unit * 5_000);
}

function clip(text: string): string {
  const flat = text.replace(/\r\n/g, "\n").trim();
  return flat.length <= 700 ? flat : `${flat.slice(0, 697)}...`;
}
