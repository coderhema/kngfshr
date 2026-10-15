import { describe, expect, it } from "vitest";

import type { Profile } from "../types.js";
import { mergeProfile } from "./profile.js";

const academic = {
  education: "bsc" as const,
  studyYear: null,
  field: "",
  basedCountry: "NG",
  nationality: "NG",
  workAuth: "unknown" as const,
  wantsRemote: null,
  experience: "",
  cvToken: "",
  cvFileName: "",
  cvMime: "",
};

const existing: Profile = {
  userJid: "15550002222@s.whatsapp.net",
  name: "Ada Lovelace",
  email: "ada@university.edu",
  phone: "+2348012345678",
  cvUrl: "https://example.com/ada.pdf",
  skills: "python, sql",
  updatedAt: 1,
  ...academic,
};

describe("mergeProfile", () => {
  it("requires every field for a new profile and normalizes them", () => {
    const merged = mergeProfile(null, {
      name: " Ada  Lovelace ",
      email: "Ada@University.edu",
      phone: "+234 801-234-5678",
      cvUrl: "https://example.com/ada.pdf",
      skills: "python, sql",
    });
    expect(merged).toEqual({
      ok: true,
      value: {
        name: "Ada Lovelace",
        email: "ada@university.edu",
        phone: "+2348012345678",
        cvUrl: "https://example.com/ada.pdf",
        skills: "python, sql",
        education: "bsc",
        studyYear: null,
        field: "",
        basedCountry: "NG",
        nationality: "NG",
        workAuth: "unknown",
        wantsRemote: null,
        school: "",
        graduationYear: null,
        city: "",
      },
    });
  });

  it("names the missing and invalid fields", () => {
    const merged = mergeProfile(null, { email: "not-an-email", cvUrl: "ftp://files.example/cv" });
    expect(merged.ok).toBe(false);
    if (!merged.ok) {
      expect(merged.message).toContain("Name is missing");
      expect(merged.message).toContain("Email");
      expect(merged.message).toContain("CV link");
    }
  });

  it("keeps stored fields when an update only changes skills", () => {
    const merged = mergeProfile(existing, { skills: "python, writing" });
    expect(merged).toMatchObject({
      ok: true,
      value: { name: "Ada Lovelace", email: "ada@university.edu", skills: "python, writing" },
    });
  });

  it("accepts a stored CV file in place of a link", () => {
    const held: Profile = {
      ...existing,
      cvUrl: "",
      cvToken: "ab".repeat(16),
      cvFileName: "ada.pdf",
      cvMime: "application/pdf",
    };
    const merged = mergeProfile(held, { skills: "python, writing" });
    expect(merged).toMatchObject({
      ok: true,
      value: { cvUrl: "", skills: "python, writing", name: "Ada Lovelace" },
    });
  });

  it("updates education without dropping contact details", () => {
    const merged = mergeProfile(existing, {
      education: "HND",
      studyYear: "2",
      field: "accounting",
      basedCountry: "Lagos",
      nationality: "Nigeria",
      workAuth: "needs sponsorship",
      wantsRemote: "yes",
    });
    expect(merged).toMatchObject({
      ok: true,
      value: {
        email: "ada@university.edu",
        education: "hnd",
        studyYear: 2,
        field: "accounting",
        basedCountry: "NG",
        nationality: "NG",
        workAuth: "needs_sponsorship",
        wantsRemote: true,
      },
    });
  });
});
