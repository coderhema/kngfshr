import type { AudienceHint, IngestedPosting } from "../opportunities/types.js";

export function posting(
  partial: Partial<IngestedPosting> & Pick<IngestedPosting, "sourceId" | "externalId" | "title" | "url">,
): IngestedPosting {
  return {
    organisation: "",
    locationText: "",
    description: "",
    department: "",
    workplace: "",
    employmentType: "",
    educationText: "",
    experienceText: "",
    deadlineText: "",
    postedAt: null,
    audienceHint: "general",
    ...partial,
  };
}

export function hintOf(value: string | undefined): AudienceHint {
  switch (value) {
    case "nigeria-board":
    case "africa-opportunity":
    case "emea-board":
    case "general":
      return value;
    default:
      return "general";
  }
}
