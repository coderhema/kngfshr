const LINK = /(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{8,32})\/?/i;
const BARE = /^[A-Za-z0-9]{10,32}$/;

export function extractInviteCode(input: string): string | null {
  const trimmed = input.trim();
  const linked = trimmed.match(LINK);
  if (linked?.[1]) return linked[1];
  if (BARE.test(trimmed)) return trimmed;
  return null;
}
