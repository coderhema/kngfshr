const THANKS = /\b(thanks|thank you|thank u|merci|daalu|nagode|shukran)\b/i;
const GOOD_NEWS = /\b(i got the (job|offer|internship|role)|i got in|they offered|offer letter|i('m| am) in)\b/i;
const WORK =
  /(?:^|\s)!(?:jobs|search|apply|filters|filter)\b|\b(?:jobs|search|apply|filters|filter)\b|\bapply(?:\s+to|\s+for)?\s+(?:this|that|it|here)\b|\bcheck (?:this|that|the) job\b|https?:\/\//i;
const CONFIRM_ONLY = /^(?:yes|confirm|submit|ok|okay|cancel|stop|no)$/i;

/** One reaction for a student message, or null when none fits. */
export function reactionFor(text: string): "👀" | "✅" | "🎉" | "❤️" | null {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  if (THANKS.test(trimmed) && !CONFIRM_ONLY.test(trimmed)) return "❤️";
  if (GOOD_NEWS.test(trimmed)) return "🎉";
  if (CONFIRM_ONLY.test(trimmed.replace(/^!+/, ""))) return null;
  if (WORK.test(trimmed)) return "👀";
  return null;
}
