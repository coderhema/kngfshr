import { describe, expect, it } from "vitest";

import type { Profile } from "../types.js";
import { acceptsCvReview, answersFrom, askForFields, blockerText, declinesCv, enteredLines, missingFields, wantsToApply } from "./form.js";

const profile = {
  userJid: "15550002222@s.whatsapp.net",
  name: "Ada Lovelace",
  email: "ada@university.edu",
  phone: "+2348012345678",
  cvUrl: "",
  skills: "python",
  education: "bsc",
  studyYear: null,
  field: "nursing",
  basedCountry: "NG",
  nationality: "NG",
  workAuth: "unknown",
  wantsRemote: null,
  experience: "",
  cvToken: "abc",
  cvFileName: "ada.pdf",
  cvMime: "application/pdf",
  school: "",
  graduationYear: null,
  city: "",
  updatedAt: 1,
} satisfies Profile;

describe("application form fields", () => {
  it("asks only for fields that are not already saved", () => {
    const fields = [
      { key: "name" as const, label: "name" },
      { key: "school" as const, label: "school" },
      { key: "graduation_year" as const, label: "graduation year" },
      { key: "cv" as const, label: "CV" },
    ];
    const missing = missingFields(profile, fields, {});
    expect(missing.map((field) => field.key)).toEqual(["school", "graduation_year"]);
    const asked = askForFields({ title: "Data intern", company: "Kuda" }, missing, "This wants more experience. I'll still apply if you say yes.");
    expect(asked).toContain("school");
    expect(asked).toContain("graduation year");
    expect(asked).not.toContain("name:");
    expect(asked).toContain("still apply");
  });

  it("reads one unlabeled answer and a login blocker", () => {
    expect(wantsToApply("please apply to this")).toBe(true);
    expect(wantsToApply("apply to the second one")).toBe(false);
    const missing = [{ key: "school" as const, label: "school" }];
    expect(answersFrom("Unilag", missing).draft.school).toBe("Unilag");
    const blocked = blockerText({
      title: "Data intern",
      blocker: "login",
      blockerNote: "The apply button goes to a sign-in page.",
      applyUrl: "https://jobs.example/apply",
      eligibilityNote: "",
    });
    expect(blocked).toContain("login");
    expect(blocked).toContain("https://jobs.example/apply");
  });

  it("treats a missing CV as a decline and a short ok as approval of the summary", () => {
    expect(declinesCv("I don't have a CV")).toBe(true);
    expect(declinesCv("no CV")).toBe(true);
    expect(declinesCv("I do not have a resume.")).toBe(true);
    expect(declinesCv("skip")).toBe(true);
    expect(declinesCv("*skip*")).toBe(true);
    expect(declinesCv("no")).toBe(false);
    expect(declinesCv("yes")).toBe(false);
    expect(acceptsCvReview("ok")).toBe(true);
    expect(acceptsCvReview("looks good")).toBe(true);
    expect(acceptsCvReview("correct the phone")).toBe(false);
  });

  it("reads a collapsed name and email, and does not ask for an email that is already saved", () => {
    const fields = [
      { key: "name" as const, label: "name" },
      { key: "email" as const, label: "email" },
    ];
    const collapsed = "name: Tolulope Olugbemi email: olugbemiopedepo@gmail.com";
    const answered = answersFrom(collapsed, fields);
    expect(answered.draft.name).toBe("Tolulope Olugbemi");
    expect(answered.draft.email).toBe("olugbemiopedepo@gmail.com");
    expect(answersFrom("name: Tolulope Olugbemi\nemail: olugbemiopedepo@gmail.com", fields).draft).toMatchObject({
      name: "Tolulope Olugbemi",
      email: "olugbemiopedepo@gmail.com",
    });
    const saved = { ...profile, name: "Tolulope Olugbemi", email: "olugbemiopedepo@gmail.com" };
    expect(missingFields(saved, fields, {})).toEqual([]);
    const glued = {
      ...saved,
      name: "Tolulope Olugbemi email: olugbemiopedepo@gmail.com",
    };
    expect(enteredLines(glued, fields, {})).toEqual([
      "name: Tolulope Olugbemi",
      "email: olugbemiopedepo@gmail.com",
    ]);
  });
});
