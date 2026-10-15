import { describe, expect, it } from "vitest";

import { emptyCvFields } from "./cv/extract.js";
import { cvSavedMessage, formatListingEntry, formatListingMessages, LISTINGS_PER_MESSAGE, PREVIEW_CARD_LIMIT, previewCards } from "./messages.js";
import type { Listing, Profile } from "./types.js";

function listing(rank: number, extra: Partial<Listing> = {}): Listing {
  return {
    id: `id-${rank}`,
    searchId: "search",
    rank,
    title: `Role ${rank}`,
    siteName: "Kuda",
    url: `https://jobs.example/role-${rank}`,
    snippet: "",
    place: rank % 2 === 0 ? "Remote" : "Lagos, Nigeria",
    deadline: rank === 1 ? "2026-11-12" : "",
    postedAt: null,
    commitment: "",
    workplace: "",
    summary: "",
    ...extra,
  };
}

describe("formatListingMessages", () => {
  it("puts the index, place, deadline, and full URL on a bullet", () => {
    const [page] = formatListingMessages([listing(1), listing(2)]);
    expect(page).toContain("• *1. Role 1* — Kuda, Lagos, Nigeria");
    expect(page).toContain("  Posted: unknown");
    expect(page).toContain("  Deadline: 2026-11-12");
    expect(page).toContain("  https://jobs.example/role-1");
    expect(page).toContain("• *2. Role 2* — Kuda, Remote");
    const remoteBlock = page?.split("• *2. Role 2*")[1] ?? "";
    expect(remoteBlock).not.toContain("Deadline:");
    expect(page?.trim().endsWith("Reply with a number to apply")).toBe(true);
    expect(page?.split("https://jobs.example/role-1")[0]?.endsWith("\n  ")).toBe(true);
  });

  it("splits a long list into messages of about 10 and keeps every URL", () => {
    const listings = Array.from({ length: 12 }, (_item, index) => listing(index + 1));
    const pages = formatListingMessages(listings);
    expect(pages).toHaveLength(2);
    expect(pages[0]?.match(/^• \*\d+\. /gm)).toHaveLength(LISTINGS_PER_MESSAGE);
    expect(pages[1]?.match(/^• \*\d+\. /gm)).toHaveLength(2);
    expect(pages[0]).not.toContain("Reply with a number to apply");
    expect(pages[1]).toContain("Reply with a number to apply");
    expect(pages[1]).toContain("• *12. Role 12* — Kuda, Remote");
    const repeated = formatListingMessages([
      ...listings,
      listing(13, { title: "Role  1", siteName: " kuda ", url: "https://www.jobberman.com/listings/role-1" }),
    ]);
    const repeatedBody = repeated.join("\n");
    expect(repeatedBody.match(/• \*1\. Role/g)).toHaveLength(1);
    expect(repeatedBody).not.toContain("jobberman.com");
    expect(repeated[1]).not.toContain("jobberman.com");
    const body = pages.join("\n");
    for (const item of listings) expect(body).toContain(item.url);
    const cards = previewCards(listings);
    expect(cards).toHaveLength(PREVIEW_CARD_LIMIT);
    expect(cards[0]?.text.startsWith("https://jobs.example/role-1\n")).toBe(true);
    expect(cards[0]?.text).toContain("• *1. Role 1* — Kuda, Lagos, Nigeria");
    expect(cards[0]?.text).toContain("  Deadline: 2026-11-12");
    expect(cards.map((card) => card.url)).not.toContain("https://jobs.example/role-6");
  });

  it("shows the posted age, type, workplace, and one-line summary when they are known", () => {
    const now = Date.UTC(2026, 9, 14);
    const text = formatListingEntry(
      listing(1, {
        title: "Frontend Intern",
        siteName: "Paystack",
        place: "Lagos",
        postedAt: Date.UTC(2026, 9, 11),
        commitment: "internship",
        workplace: "on-site",
        summary: "Build React features for the checkout team",
      }),
      now,
    );
    expect(text).toBe(
      [
        "• *1. Frontend Intern* — Paystack, Lagos",
        "  Posted 3 days ago (Oct 11)",
        "  Deadline: 2026-11-12",
        "  internship · on-site",
        "  Build React features for the checkout team",
        "  https://jobs.example/role-1",
      ].join("\n"),
    );
    const [card] = previewCards([listing(1, { postedAt: Date.UTC(2026, 9, 11), commitment: "internship", workplace: "remote" })], now);
    expect(card?.text.startsWith("https://jobs.example/role-1\n")).toBe(true);
    expect(card?.text).toContain("Posted 3 days ago (Oct 11)");
  });
});

describe("cvSavedMessage", () => {
  it("lists what was found, what is missing, and how to correct it", () => {
    const profile: Profile = {
      userJid: "u",
      name: "Ada Lovelace",
      email: "ada@university.edu",
      phone: "",
      cvUrl: "",
      skills: "python",
      education: "bsc",
      studyYear: null,
      field: "",
      basedCountry: "NG",
      nationality: "NG",
      workAuth: "unknown",
      wantsRemote: null,
      experience: "",
      cvToken: "a".repeat(32),
      cvFileName: "Ada.pdf",
      cvMime: "application/pdf",
      updatedAt: 0,
    };
    const text = cvSavedMessage(
      profile,
      "!",
      false,
      { ...emptyCvFields(), name: "Ada Lovelace", email: "ada@university.edu", skills: ["python"] },
    );
    expect(text).toContain("Found:");
    expect(text).toContain("Name: Ada Lovelace");
    expect(text).toContain("Email: ada@university.edu");
    expect(text).toContain("Missing:");
    expect(text).toContain("Phone");
    expect(text).toContain("School");
    expect(text).not.toContain("Level: BSc");
    expect(text).toContain("!profile phone: +2348012345678 | field: nursing | school: University of Lagos | city: Lagos | graduation: 2026");
    expect(text).toContain("confirm");
  });
});
