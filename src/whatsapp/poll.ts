import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";

import { decryptPollVote, proto } from "@whiskeysockets/baileys";

/**
 * Baileys 7.0.0-rc14 decrypts a poll vote with HMAC-SHA256 (not HKDF) and AES-256-GCM.
 * `decryptPollVote` in `lib/Utils/process-message.js` is the decoder. The matching
 * encrypt below is only for tests: a wrong creator or voter JID fails the auth tag.
 */
const POLL_VOTE_INFO = Buffer.from("Poll Vote");
const POLL_VOTE_VERSION = new Uint8Array([1]);

export interface EncryptedPollVote {
  encPayload: Uint8Array;
  encIv: Uint8Array;
}

export interface DecodedPollVote {
  selected: Uint8Array[];
  voterJid: string;
}

export type PollAct = "ignore" | "clear" | "act";

export function encryptPollVote(input: {
  optionNames: readonly string[];
  pollCreatorJid: string;
  pollMsgId: string;
  pollEncKey: Uint8Array;
  voterJid: string;
  iv?: Uint8Array;
}): EncryptedPollVote {
  const selectedOptions = input.optionNames.map((name) => createHash("sha256").update(Buffer.from(name)).digest());
  const plaintext = proto.Message.PollVoteMessage.encode({ selectedOptions }).finish();
  const sign = Buffer.concat([
    Buffer.from(input.pollMsgId),
    Buffer.from(input.pollCreatorJid),
    Buffer.from(input.voterJid),
    POLL_VOTE_INFO,
    POLL_VOTE_VERSION,
  ]);
  const key0 = createHmac("sha256", Buffer.alloc(32)).update(input.pollEncKey).digest();
  const key = createHmac("sha256", key0).update(sign).digest();
  const iv = input.iv ?? randomBytes(12);
  const aad = Buffer.from(`${input.pollMsgId}\u0000${input.voterJid}`);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const encPayload = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { encPayload, encIv: iv };
}

/** First creator/voter JID form whose auth tag matches. A wrong key throws inside Baileys and is skipped. */
export function decodePollVote(input: {
  encPayload: Uint8Array;
  encIv: Uint8Array;
  pollMsgId: string;
  pollEncKey: Uint8Array;
  creatorJids: readonly string[];
  voterJids: readonly string[];
}): DecodedPollVote | null {
  const creators = uniqueJidForms(input.creatorJids);
  const voters = uniqueJidForms(input.voterJids);
  for (const pollCreatorJid of creators) {
    for (const voterJid of voters) {
      try {
        const vote = decryptPollVote(
          { encPayload: input.encPayload, encIv: input.encIv },
          {
            pollCreatorJid,
            pollMsgId: input.pollMsgId,
            pollEncKey: input.pollEncKey,
            voterJid,
          },
        );
        return { selected: [...(vote.selectedOptions ?? [])], voterJid };
      } catch {
        continue;
      }
    }
  }
  return null;
}

/**
 * Same selection again is one delivery. An empty selection is an untap.
 * A later different selection, including the same option after an untap, acts again.
 */
export function nextPollAction(last: string | null, selectedId: string): PollAct {
  if (!selectedId) return "clear";
  if (last === selectedId) return "ignore";
  return "act";
}

/** Phone JID, LID, and the same user with and without a device suffix. */
export function jidForms(jid: string): string[] {
  const trimmed = jid.trim();
  if (!trimmed) return [];
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return [trimmed];
  const host = trimmed.slice(at + 1);
  const userPart = trimmed.slice(0, at);
  const colon = userPart.indexOf(":");
  const user = colon === -1 ? userPart : userPart.slice(0, colon);
  const device = colon === -1 ? "" : userPart.slice(colon + 1);
  const forms = new Set<string>([trimmed]);
  if (user && host) {
    forms.add(`${user}@${host}`);
    forms.add(`${user}:0@${host}`);
    if (device) forms.add(`${user}:${device}@${host}`);
  }
  return [...forms];
}

export function uniqueJidForms(jids: readonly string[]): string[] {
  const seen = new Set<string>();
  const forms: string[] = [];
  for (const jid of jids) {
    for (const form of jidForms(jid)) {
      if (seen.has(form)) continue;
      seen.add(form);
      forms.push(form);
    }
  }
  return forms;
}

export function creatorJidForms(user: { id?: string; lid?: string; phoneNumber?: string } | null | undefined): string[] {
  if (!user) return [];
  const seeds: string[] = [];
  if (user.id?.trim()) seeds.push(user.id.trim());
  if (user.lid?.trim()) seeds.push(user.lid.trim());
  const phone = user.phoneNumber?.trim() ?? "";
  if (phone.includes("@")) seeds.push(phone);
  else if (phone.replace(/\D/g, "")) seeds.push(`${phone.replace(/\D/g, "")}@s.whatsapp.net`);
  return uniqueJidForms(seeds);
}

/** Voter JIDs carried on the vote. A group id is the chat, not the person. */
export function voterJidSeeds(input: {
  chatJid: string;
  participant?: string | null;
  participantAlt?: string | null;
  remoteJidAlt?: string | null;
}): string[] {
  const seeds: string[] = [];
  const add = (jid: string | null | undefined) => {
    const value = jid?.trim() ?? "";
    if (!value || value.endsWith("@g.us")) return;
    seeds.push(value);
  };
  add(input.participant);
  add(input.participantAlt);
  if (!input.chatJid.endsWith("@g.us")) add(input.chatJid);
  add(input.remoteJidAlt);
  return seeds;
}
