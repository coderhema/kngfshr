import type { Listing, ReplyPrompt } from "./types.js";

export function helpPrompt(audience: "group" | "dm"): ReplyPrompt {
  if (audience === "group") {
    return {
      kind: "list",
      allowPoll: false,
      title: "kngfshr",
      buttonText: "Menu",
      footer: "Reply with a number if the menu does not show.",
      sections: [
        {
          title: "Menu",
          choices: [
            { id: "jobs", label: "Jobs", description: "Search openings" },
            { id: "results", label: "Results", description: "Show the last list" },
            { id: "filters", label: "Filters", description: "Country, level, remote" },
            { id: "status", label: "Status", description: "Your applications" },
            { id: "help", label: "Help", description: "What I can do" },
          ],
        },
      ],
    };
  }
  return {
    kind: "list",
    allowPoll: false,
    title: "kngfshr",
    buttonText: "Menu",
    footer: "Reply with a number if the menu does not show.",
    sections: [
      {
        title: "Search",
        choices: [
          { id: "jobs", label: "Jobs", description: "Search openings" },
          { id: "results", label: "Results", description: "Show the last list" },
          { id: "filters", label: "Filters", description: "Country, level, remote" },
        ],
      },
      {
        title: "You",
        choices: [
          { id: "profile", label: "Profile", description: "Private profile" },
          { id: "cv", label: "CV", description: "Send a PDF or DOCX" },
          { id: "status", label: "Status", description: "Your applications" },
          { id: "help", label: "Help", description: "What I can do" },
        ],
      },
    ],
  };
}

export function offerPrompt(options: readonly { text: string; label: string }[] | undefined): ReplyPrompt | undefined {
  if (!options || options.length === 0) return undefined;
  return {
    kind: "list",
    allowPoll: true,
    title: "Next search",
    buttonText: "Options",
    footer: "Reply with a number.",
    sections: [
      {
        title: "Options",
        choices: options.slice(0, 12).map((option) => ({ id: option.text, label: option.label })),
      },
    ],
  };
}

export function filterPrompt(): ReplyPrompt {
  return {
    kind: "list",
    allowPoll: true,
    title: "Filter the list",
    buttonText: "Filters",
    footer: "Reply with a number if the list does not show.",
    sections: [
      {
        title: "Type",
        choices: [
          { id: "jobs type:job", label: "Jobs", description: "Roles" },
          { id: "jobs type:internship", label: "Internships", description: "Placements" },
          { id: "jobs type:opportunity", label: "Fellowships", description: "Programmes" },
        ],
      },
      {
        title: "Country",
        choices: [
          { id: "jobs country:ng", label: "Nigeria", description: "Country" },
          { id: "jobs country:gb", label: "United Kingdom", description: "Country" },
          { id: "jobs remote", label: "Remote", description: "Remote only" },
        ],
      },
      {
        title: "Level",
        choices: [
          { id: "jobs level:ond", label: "OND", description: "Level" },
          { id: "jobs level:hnd", label: "HND", description: "Level" },
          { id: "jobs level:bsc", label: "BSc", description: "Level" },
          { id: "jobs level:fresh", label: "Fresh graduate", description: "Level" },
        ],
      },
    ],
  };
}

export function resultsPrompt(listings: readonly Listing[], founders: readonly Listing[] = []): ReplyPrompt {
  const founderChoices = founders.slice(0, 3).map((listing) => ({
    id: `founder ${listing.rank}`,
    label: founders.length === 1 ? "Email the founder" : `Email founder ${listing.rank}`,
    description: listing.siteName,
  }));
  return {
    kind: "list",
    allowPoll: true,
    title: "Results",
    buttonText: "Results",
    footer: "Reply with a number to apply. Nothing is submitted yet.",
    sections: [
      {
        title: "Apply",
        choices: listings.map((listing) => ({
          id: `apply ${listing.rank}`,
          label: `Apply ${listing.rank}`,
          description: listing.title,
        })),
      },
      ...(founderChoices.length > 0 ? [{ title: "Founder", choices: founderChoices }] : []),
      {
        title: "Next",
        choices: [
          { id: "more like this", label: "More like this" },
          { id: "new search", label: "New search" },
        ],
      },
    ],
  };
}

export function reminderPrompt(): ReplyPrompt {
  return {
    kind: "buttons",
    allowPoll: true,
    title: "Reminder",
    buttonText: "Reply",
    footer: "Reply with a number.",
    sections: [
      {
        title: "Reminder",
        choices: [
          { id: "reminder done", label: "Done" },
          { id: "remind me later", label: "Remind me later" },
          { id: "reminders off", label: "Stop reminders" },
        ],
      },
    ],
  };
}

/** One screening question. Options become a poll. A free-text question has no prompt. */
/**
 * A form question as a poll with the form's exact options. WhatsApp polls hold 12 options:
 * past that, the 11 best matches for the student's earlier words (else the first 11) plus Other.
 * A vote comes back as the exact option text, so it maps straight onto the form.
 */
export function questionPrompt(label: string, options: readonly string[], extra: { multi?: boolean; hint?: string } = {}): ReplyPrompt {
  const clean = [...new Set(options.map((option) => option.trim()).filter(Boolean))];
  const shown = clean.length <= POLL_MAX_OPTIONS ? clean : trimmedOptions(clean, extra.hint ?? "");
  const choices = shown.map((option) => ({ id: option, label: option }));
  return {
    kind: choices.length <= 3 ? "buttons" : "list",
    allowPoll: true,
    ...(extra.multi ? { multi: true } : {}),
    title: label.slice(0, 80) || "One question",
    buttonText: "Answer",
    footer: extra.multi ? "Pick every answer that applies." : "Reply with one answer.",
    sections: [{ title: "Answer", choices }],
  };
}

export const POLL_MAX_OPTIONS = 12;

function trimmedOptions(options: readonly string[], hint: string): string[] {
  const other = options.find((option) => /^other\b/i.test(option)) ?? "Other";
  const words = new Set(hint.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2));
  const scored = options
    .filter((option) => option !== other)
    .map((option, index) => ({
      option,
      index,
      score: option.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => words.has(word)).length,
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, POLL_MAX_OPTIONS - 1)
    .sort((left, right) => left.index - right.index)
    .map((item) => item.option);
  return [...scored, other];
}

export function confirmPrompt(): ReplyPrompt {
  return {
    kind: "buttons",
    allowPoll: true,
    title: "Submit this application?",
    buttonText: "Reply",
    footer: "Nothing is sent until you confirm.",
    sections: [
      {
        title: "Application",
        choices: [
          { id: "confirm", label: "Confirm" },
          { id: "cancel", label: "Cancel" },
        ],
      },
    ],
  };
}

export function deletePrompt(): ReplyPrompt {
  return {
    kind: "buttons",
    allowPoll: false,
    title: "Delete your data?",
    buttonText: "Reply",
    footer: "Yes erases your profile, CV, and applications.",
    sections: [
      {
        title: "Delete",
        choices: [
          { id: "delete confirm", label: "Yes" },
          { id: "keep", label: "No" },
        ],
      },
    ],
  };
}
