const HIRED =
  /\b(i got the (job|offer|internship|role)|i got hired|i(?:'m| am) hired|they hired me|i got in)\b/i;
const INTERVIEW = /\b(interviews?|entretiens?)\b/i;

/** A student moment that can carry a sticker. Commands stay on their own path. */
export function momentMood(text: string): "interview" | "celebration" | null {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed || trimmed.startsWith("!")) return null;
  if (HIRED.test(trimmed)) return "celebration";
  if (INTERVIEW.test(trimmed)) return "interview";
  return null;
}
