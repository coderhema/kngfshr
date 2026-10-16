export function jidUser(jid: string): string {
  const withoutHost = jid.split("@")[0] ?? "";
  const user = withoutHost.split(":")[0] ?? "";
  return user;
}

export function sameUser(left: string, right: string): boolean {
  const a = jidUser(left);
  const b = jidUser(right);
  return a.length > 0 && a === b;
}

export function isGroupJid(jid: string): boolean {
  return jid.endsWith("@g.us");
}

export function isBroadcastJid(jid: string): boolean {
  return jid === "status@broadcast" || jid.endsWith("@broadcast") || jid.endsWith("@newsletter");
}

export function redactJid(jid: string): string {
  const digits = jidUser(jid).replace(/\D/g, "");
  if (digits.length < 4) return "user";
  return `***${digits.slice(-4)}`;
}

export function phoneDigits(value: string): string {
  return value.replace(/\D/g, "");
}

/** Prefer a phone JID over a linked-device id so DMs and groups share one profile. */
export function preferUserJid(primary: string | null | undefined, alternate: string | null | undefined): string {
  if (primary?.endsWith("@s.whatsapp.net")) return primary;
  if (alternate?.endsWith("@s.whatsapp.net")) return alternate;
  return primary || alternate || "";
}

/** Phone JID, device JID, and LID from the signed-in Baileys user. Newer groups mention the LID. */
export function botJidsFromUser(user: { id?: string; lid?: string; phoneNumber?: string } | null | undefined): string[] {
  if (!user) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of [user.phoneNumber, user.id, user.lid]) {
    const jid = value?.trim() ?? "";
    if (!jid || seen.has(jid)) continue;
    seen.add(jid);
    ids.push(jid);
  }
  return ids;
}

/**
 * Phone and LID jids seen together share one id. A later message from either
 * side uses every linked jid, so the 8s text dedupe treats them as one sender.
 */
export class SenderKeys {
  private readonly parent = new Map<string, string>();
  private readonly members = new Map<string, Set<string>>();

  cluster(primary: string, alternate: string | null): string[] {
    const seen = [primary, alternate ?? ""].filter((jid) => jid.includes("@"));
    if (seen.length === 0) return primary ? [primary] : [];
    this.link(seen);
    const root = this.find(seen[0] ?? primary);
    return [...(this.members.get(root) ?? new Set(seen))];
  }

  private link(jids: readonly string[]): void {
    const phone = jids.find((jid) => jid.endsWith("@s.whatsapp.net"));
    let root = this.find(phone ?? jids[0] ?? "");
    if (phone && root !== phone) {
      this.reparent(root, phone);
      root = phone;
    }
    for (const jid of jids) {
      const current = this.find(jid);
      if (current !== root) this.reparent(current, root);
      this.addMember(root, jid);
    }
  }

  private reparent(from: string, to: string): void {
    if (from === to) return;
    const moving = this.members.get(from);
    this.parent.set(from, to);
    this.addMember(to, from);
    if (!moving) return;
    for (const jid of moving) this.addMember(to, jid);
    this.members.delete(from);
  }

  private addMember(root: string, jid: string): void {
    const group = this.members.get(root) ?? new Set<string>();
    group.add(jid);
    this.members.set(root, group);
  }

  private find(jid: string): string {
    let current = jid;
    const seen = new Set<string>();
    while (this.parent.has(current) && !seen.has(current)) {
      seen.add(current);
      const next = this.parent.get(current);
      if (!next || next === current) break;
      current = next;
    }
    return current;
  }
}

export function isBotMentioned(
  text: string,
  mentionedJids: readonly string[],
  botJids: readonly string[],
): boolean {
  if (mentionedJids.some((mentioned) => botJids.some((bot) => sameUser(mentioned, bot)))) {
    return true;
  }
  return botJids.some((bot) => {
    const digits = jidUser(bot);
    return digits.length > 0 && text.includes(`@${digits}`);
  });
}
