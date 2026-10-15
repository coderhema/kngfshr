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
            { id: "jobs", label: "Jobs", description: "Search the catalog" },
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
          { id: "jobs", label: "Jobs", description: "Search the catalog" },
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

export function filterPrompt(): ReplyPrompt {
  return {
    kind: "list",
    allowPoll: true,
    title: "Filter the catalog",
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

export function resultsPrompt(listings: readonly Listing[]): ReplyPrompt {
  return {
    kind: "list",
    allowPoll: false,
    title: "Results",
    buttonText: "Results",
    footer: "Reply with a number to apply. Nothing is submitted yet.",
    sections: [
      {
        title: "Apply",
        choices: listings.map((listing) => ({
          id: `apply ${listing.rank}`,
          label: listing.title,
          description: listing.siteName,
        })),
      },
    ],
  };
}

export function confirmPrompt(): ReplyPrompt {
  return {
    kind: "buttons",
    allowPoll: false,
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
