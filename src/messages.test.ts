import { describe, expect, it } from "vitest";

import { emptyCvFields } from "./cv/extract.js";
import { cvSavedMessage, formatJobDetails, formatListingEntry, formatListingMessages, guidedApplyMessage, LISTINGS_PER_MESSAGE, PREVIEW_CARD_LIMIT, previewCards, signInMessage } from "./messages.js";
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

describe("formatJobDetails", () => {
  it("expands one quoted job and does not submit it", () => {
    const text = formatJobDetails(listing(2, { summary: "Ward shifts for students", deadline: "June" }));
    expect(text).toContain("*2.* *Role 2* — Kuda");
    expect(text).toContain("Posted date unknown · Deadline June");
    expect(text).toContain("Pay not listed");
    expect(text).toContain("Ward shifts for students");
    expect(text).toContain("https://jobs.example/role-2");
    expect(text).toContain("Nothing is submitted until you confirm.");
  });
});

describe("formatListingMessages", () => {
  it("puts the index, place, deadline, and full URL on a bullet", () => {
    const [page] = formatListingMessages([listing(1), listing(2)]);
    expect(page).toMatch(/• \*1\.\* Posted date unknown · Deadline Nov 12[^\n]*\n  \*Role 1\* — Kuda, Lagos, Nigeria\n  Pay not listed\n/);
    expect(page).not.toContain("Posted: unknown");
    const jobFacts = formatListingEntry(listing(3, { commitment: "job", workplace: "on-site", deadline: "" }));
    expect(jobFacts).not.toContain("Posted:");
    expect(jobFacts).not.toMatch(/(?:^|\n)\s+job(?:\s|·|$)/);
    expect(jobFacts).toContain("on-site");
    expect(page).toContain("  https://jobs.example/role-1");
    expect(page).toContain("• *2.* Posted date unknown\n  *Role 2* — Kuda, Remote");
    const remoteBlock = page?.split("• *2.*")[1] ?? "";
    expect(remoteBlock).not.toContain("Deadline");
    expect(page?.trim().endsWith("Reply with a number to apply")).toBe(true);
    expect(page?.split("https://jobs.example/role-1")[0]?.endsWith("\n  ")).toBe(true);
  });

  it("splits a long list into messages of about 10 and keeps every URL", () => {
    const listings = Array.from({ length: 12 }, (_item, index) => listing(index + 1));
    const pages = formatListingMessages(listings);
    expect(pages).toHaveLength(2);
    expect(pages[0]?.match(/^• \*\d+\.\* /gm)).toHaveLength(LISTINGS_PER_MESSAGE);
    expect(pages[1]?.match(/^• \*\d+\.\* /gm)).toHaveLength(2);
    expect(pages[0]).not.toContain("Reply with a number to apply");
    expect(pages[1]).toContain("Reply with a number to apply");
    expect(pages[1]).toContain("• *12.* Posted date unknown\n  *Role 12* — Kuda, Remote");
    const repeated = formatListingMessages([
      ...listings,
      listing(13, { title: "Role  1", siteName: " kuda ", url: "https://www.jobberman.com/listings/role-1" }),
    ]);
    const repeatedBody = repeated.join("\n");
    expect(repeatedBody.match(/\*Role {1,2}1\* —/g)).toHaveLength(1);
    expect(repeatedBody).not.toContain("jobberman.com");
    expect(repeated[1]).not.toContain("jobberman.com");
    const body = pages.join("\n");
    for (const item of listings) expect(body).toContain(item.url);
    const cards = previewCards(listings);
    expect(cards).toHaveLength(PREVIEW_CARD_LIMIT);
    expect(cards[0]?.text.startsWith("https://jobs.example/role-1\n")).toBe(true);
    expect(cards[0]?.text).toContain("*Role 1* — Kuda, Lagos, Nigeria");
    expect(cards[0]?.text).toContain("Deadline Nov 12");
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
        "• *1.* Posted 3 days ago · Deadline Nov 12 (29 days left)",
        "  *Frontend Intern* — Paystack, Lagos",
        "  Pay not listed · internship · on-site",
        "  Build React features for the checkout team",
        "  https://jobs.example/role-1",
      ].join("\n"),
    );
    const [card] = previewCards([listing(1, { postedAt: Date.UTC(2026, 9, 11), commitment: "internship", workplace: "remote" })], now);
    expect(card?.text.startsWith("https://jobs.example/role-1\n")).toBe(true);
    expect(card?.text).toContain("Posted 3 days ago");
    const paid = formatListingEntry(listing(4, { pay: "₦300k–₦450k/month", postedAt: now - 2 * 60_000 }), now);
    expect(paid.split("\n").slice(0, 3)).toEqual(["• *4.* Posted 2 min ago", "  *Role 4* — Kuda, Remote", "  ₦300k–₦450k/month"]);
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

describe("login wall messages", () => {
  it("asks the student to sign in on the live page and never includes a password", () => {
    const text = signInMessage("Ward nurse", "https://api.steel.dev/v1/sessions/debug?sessionId=live-1&interactive=true");
    expect(text).toBe(
      "*Ward nurse* needs an account. Tap here to sign in or create one (use your own email): https://api.steel.dev/v1/sessions/debug?sessionId=live-1&interactive=true. I'll notice when you're in and keep filling. Reply *done* if I don't.",
    );
    expect(text.toLowerCase()).not.toContain("password");
  });

  it("copies the saved answers and says whether the CV file is attached", () => {
    const text = guidedApplyMessage(
      "Ward nurse",
      "https://apply.workable.com/j/nurse",
      profile(),
      { "Right to work": "Nigeria" },
      true,
      "closed",
    );
    expect(text).toContain("I closed the sign-in page for *Ward nurse*");
    expect(text).toContain("https://apply.workable.com/j/nurse");
    expect(text).toContain("Name: Ada Lovelace");
    expect(text).toContain("Email: ada@university.edu");
    expect(text).toContain("Phone: +2348012345678");
    expect(text).toContain("School: Unilag");
    expect(text).toContain("Course: nursing");
    expect(text).toContain("Graduation year: 2026");
    expect(text).toContain("Location: Lagos");
    expect(text).toContain("Right to work: Nigeria");
    expect(text).toContain("Your CV is attached.");
    expect(text).toContain("Nothing was submitted.");
    expect(guidedApplyMessage("Ward nurse", "https://jobs.example", profile(), {}, false, "failed")).toContain("couldn't open a sign-in page");
    const blocked = guidedApplyMessage("Software Engineer", "https://nvidia.wd5.myworkdayjobs.com/job/1", profile(), {}, false, "blocked");
    expect(blocked).toContain("Steel was blocked (HTTP 403)");
    expect(blocked).toContain("https://nvidia.wd5.myworkdayjobs.com/job/1");
    expect(blocked).toContain("Nothing was submitted.");
    expect(blocked).not.toMatch(/api[_-]?key|steel_test|secret/i);
    const linkedIn = guidedApplyMessage("Software Engineer Intern", "https://www.linkedin.com/jobs/view/1", profile(), {}, false, "linkedin");
    expect(linkedIn).toContain("This posting needs a LinkedIn login");
    expect(linkedIn).not.toContain("couldn't open a sign-in page");
    const glued = guidedApplyMessage(
      "Business Analyst",
      "https://ie.linkedin.com/jobs/view/1",
      { ...profile(), name: "Tolulope Olugbemi email: olugbemiopedepo@gmail.com", email: "", phone: "" },
      {},
      false,
      "offsite",
    );
    expect(glued).toContain("This posting applies on the company's site");
    expect(glued).toContain("Name: Tolulope Olugbemi");
    expect(glued).toContain("Email: olugbemiopedepo@gmail.com");
    expect(glued).toContain("Reply with your phone number");
    expect(glued).not.toContain("+2348012345678");
    expect(glued).not.toContain("Olugbemi email");
    expect(glued).not.toContain("needs a LinkedIn login");
  });
});

function profile(): Profile {
  return {
    userJid: "u",
    name: "Ada Lovelace",
    email: "ada@university.edu",
    phone: "+2348012345678",
    cvUrl: "",
    skills: "python, sql",
    education: "bsc",
    studyYear: null,
    field: "nursing",
    basedCountry: "NG",
    nationality: "NG",
    workAuth: "unknown",
    wantsRemote: null,
    experience: "",
    cvToken: "",
    cvFileName: "Ada.pdf",
    cvMime: "application/pdf",
    school: "Unilag",
    graduationYear: 2026,
    city: "Lagos",
    links: "",
    updatedAt: 0,
  };
}
