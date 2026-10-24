/** Pure text parsing for people lookups. No imports so the command parser stays light. */

export type PeopleAsk = { rank: number; company: ""; place: string } | { rank: null; company: string; place: string };

const QUOTES = /[\u2018\u2019\u02bc`]/g;

/** Reads "who's hiring at Paystack?", "who's hiring 2", "find the recruiter for #2", "who can I reach out to at Flutterwave". */
export function parsePeopleAsk(raw: string): PeopleAsk | null {
  const text = raw.replace(QUOTES, "'").replace(/\s+/g, " ").trim().replace(/^!+/, "").replace(/[?.!]+$/g, "").trim();
  if (!text || text.length > 120) return null;
  const target = (value: string | undefined): PeopleAsk | null => {
    const [head = "", place = ""] = (value ?? "").trim().split(/\s+in\s+/i);
    const cleaned = head.trim().replace(/^(?:the\s+)?(?:job|role|result|number|no\.?)\s*/i, "");
    const rank = cleaned.match(/^#?(\d{1,2})$/);
    if (rank) {
      const n = Number(rank[1]);
      return n > 0 ? { rank: n, company: "", place: place.trim() } : null;
    }
    const company = cleaned.replace(/^(?:the\s+)/i, "").trim();
    if (!company || company.length > 60 || /^(?:me|you|it|them|this|that|here|there)$/i.test(company)) return null;
    return { rank: null, company, place: place.trim() };
  };
  const who = text.match(/^who(?:'s| is| are)\s+(?:hiring|recruiting|the recruiter|the hiring manager)\s+(?:at|for|in)?\s*(.+)$/i);
  if (who) {
    // "who's hiring in Lagos" or "who's hiring for designers" is a job search, not a people lookup.
    const rest = who[1] ?? "";
    const preposition = text.match(/\s(at|for|in)\s/i)?.[1]?.toLowerCase();
    if (preposition === "in") return null;
    const hit = target(rest);
    if (!hit) return null;
    if (hit.rank === null && preposition !== "at") return null;
    return hit;
  }
  const find = text.match(
    /^(?:find|show|get)(?:\s+me)?\s+(?:the\s+|a\s+)?(?:recruiters?|hiring managers?|talent (?:acquisition|team)|people|contacts?|someone)\s+(?:at|for)\s+(.+)$/i,
  );
  if (find) return target(find[1]);
  const reach = text.match(/^who\s+(?:can|should|do)\s+i\s+(?:reach out to|contact|message|talk to|dm)\s+(?:at|for)\s+(.+)$/i);
  if (reach) return target(reach[1]);
  const short = text.match(/^(?:recruiter|recruiters|people)\s+(?:at|for)?\s*(#?\d{1,2})$/i);
  if (short) return target(short[1]);
  return null;
}

/** "note 2" / "draft note 2" / "draft a linkedin note for 2". */
export function parseNoteAsk(raw: string): number | null {
  const text = raw.replace(/\s+/g, " ").trim().replace(/^!+/, "").replace(/[?.!]+$/g, "");
  const match = text.match(/^(?:draft\s+)?(?:a\s+)?(?:linkedin\s+)?note\s+(?:for\s+|to\s+)?#?(\d)$/i);
  if (!match) return null;
  const n = Number(match[1]);
  return n > 0 ? n : null;
}
