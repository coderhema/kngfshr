import { assertNever } from "../assert-never.js";
import type { ReplyPrompt } from "../types.js";
import type { MissingField } from "./schema.js";

export interface Clarification {
  text: string;
  options: readonly string[] | null;
}

/** One short question. A poll is used only when the field has a few fixed options. */
export function clarificationFor(missing: readonly MissingField[]): Clarification {
  const field = missing[0] ?? "title";
  switch (field) {
    case "title":
      return { text: "What role should I look for?", options: null };
    case "company":
      return { text: "Which company?", options: null };
    case "location":
      return { text: "Which city or country?", options: null };
    case "work_mode":
      return { text: "Remote, hybrid, or on-site?", options: ["Remote", "Hybrid", "On-site"] };
    case "seniority":
      return { text: "Internship, new grad, or experienced?", options: ["Internship", "New grad", "Experienced"] };
    default:
      return assertNever(field);
  }
}

export function clarificationPrompt(options: readonly string[]): ReplyPrompt {
  return {
    kind: "buttons",
    allowPoll: true,
    title: "Search",
    buttonText: "Choose",
    sections: [
      {
        title: "Choose",
        choices: options.map((label) => ({ id: label, label: label.slice(0, 20) })),
      },
    ],
  };
}

export function conflictPrompt(question: string, options: readonly [string, string]): ReplyPrompt {
  const labels = [options[0], options[1], "Both"];
  const ids = ["pick 0", "pick 1", "pick both"];
  return {
    kind: "buttons",
    allowPoll: true,
    title: "Which one?",
    buttonText: "Choose",
    footer: question,
    sections: [
      {
        title: "Choose",
        choices: labels.map((label, index) => ({
          id: ids[index] ?? "pick both",
          label: label.slice(0, 20),
        })),
      },
    ],
  };
}
