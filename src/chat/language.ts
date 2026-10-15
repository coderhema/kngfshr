import { assertNever } from "../assert-never.js";

export type StudentLanguage = "en" | "pcm" | "fr" | "other";

const PIDGIN = /\b(how far|wetin|abeg|dey|wan|na so|no be|i dey|make i|una)\b/i;
const FRENCH = /\b(je|bonjour|salut|cherche|stage|merci|pour|une|des|suis|voudrais)\b/i;

export function detectLanguage(text: string): StudentLanguage {
  if (PIDGIN.test(text)) return "pcm";
  if (FRENCH.test(text)) return "fr";
  if (/[^\u0000-\u024f]/.test(text) && !/[a-z]/i.test(text)) return "other";
  return "en";
}

export function languageLabel(language: StudentLanguage): string {
  switch (language) {
    case "en":
      return "English";
    case "pcm":
      return "Nigerian Pidgin";
    case "fr":
      return "French";
    case "other":
      return "the same language the student used";
    default:
      return assertNever(language);
  }
}
