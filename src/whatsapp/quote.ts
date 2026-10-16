/** A number, `apply`, or `apply 2` aimed at the message being quoted. */
export function wantsQuotedApply(text: string): boolean {
  const bare = bareText(text);
  if (!bare) return false;
  if (/^(?:#?\d{1,2}|number\s+#?\d{1,2})$/i.test(bare)) return true;
  return /^apply\b/i.test(bare);
}

/** `more details` on a quoted job bullet. */
export function wantsQuotedDetails(text: string): boolean {
  const bare = bareText(text);
  return /^(?:more details|tell me more|expand|details)(?:\s+(?:on|about|for)?\s*#?\d{1,2})?$/i.test(bare);
}

/**
 * Rank from the student's words first, then from a quote that names exactly
 * one job. Zero means the quote is a whole list and they did not pick a number.
 */
export function quotedRank(
  userText: string,
  quotedText: string,
  listings: readonly { rank: number; url: string }[],
): number {
  const spoken = spokenRank(userText);
  if (spoken) return spoken;
  const bullets = bulletRanks(quotedText);
  if (bullets.length === 1) return bullets[0] ?? 0;
  const urls = listings.filter((listing) => listing.url && quotedText.includes(listing.url));
  const ranks = [...new Set(urls.map((listing) => listing.rank))];
  if (ranks.length === 1) return ranks[0] ?? 0;
  return 0;
}

function spokenRank(text: string): number | null {
  const bare = bareText(text);
  const match =
    bare.match(/^(?:apply(?:\s+to)?\s+|number\s+|#)?(\d{1,2})$/i) ??
    bare.match(/^(?:more details|tell me more|expand|details)(?:\s+(?:on|about|for))?\s+#?(\d{1,2})\b/i);
  if (!match?.[1]) return null;
  const rank = Number(match[1]);
  return rank > 0 ? rank : null;
}

function bulletRanks(quoted: string): number[] {
  const ranks: number[] = [];
  for (const match of quoted.matchAll(/[•-]\s*\*(\d{1,2})\./g)) {
    const rank = Number(match[1]);
    if (rank > 0) ranks.push(rank);
  }
  return [...new Set(ranks)];
}

function bareText(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/^!+/, "").replace(/[.!?]+$/g, "").trim();
}
