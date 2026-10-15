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
