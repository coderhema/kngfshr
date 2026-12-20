import { describe, expect, it } from "vitest";

import { commandFingerprint, decideInbound, isApproval, parseCommand, parseProfileFields, type JobsCommand } from "./parse.js";

function jobs(overrides: Partial<JobsCommand> = {}): JobsCommand {
  return {
    type: "jobs",
    role: "",
    location: "",
    opportunityType: null,
    country: null,
    level: null,
    remoteOnly: false,
    company: "",
    programme: null,
    roleWaived: false,
    locationWaived: false,
    ...overrides,
  };
}

describe("parseCommand", () => {
  it("parses role and location from 'in' and from a pipe", () => {
    expect(parseCommand("jobs software engineer in Lagos")).toEqual(
      jobs({ role: "software engineer", location: "Lagos", country: "NG" }),
    );
    expect(parseCommand("jobs engineer in training in Lagos")).toEqual(
      jobs({ role: "engineer in training", location: "Lagos", country: "NG" }),
    );
    expect(parseCommand("search data analyst | remote")).toEqual(
      jobs({ role: "data analyst", location: "remote", remoteOnly: true }),
    );
    expect(parseCommand("jobs nurse")).toEqual(jobs({ role: "nurse" }));
    expect(parseCommand("jobs in Lagos")).toEqual(jobs({ location: "Lagos", country: "NG" }));
  });

  it("parses type, country, and level filters", () => {
    expect(parseCommand("jobs type:internship country:uk level:hnd")).toEqual(
      jobs({ opportunityType: "internship", country: "GB", level: "hnd" }),
    );
    expect(parseCommand("jobs fellowships")).toEqual(jobs({ opportunityType: "opportunity" }));
    expect(parseCommand("jobs internships in Paris")).toEqual(
      jobs({ location: "Paris", country: "FR", opportunityType: "internship" }),
    );
    expect(parseCommand("jobs data analyst remote")).toEqual(
      jobs({ role: "data analyst", location: "remote", remoteOnly: true }),
    );
    expect(parseCommand("jobs frontend internship Lagos")).toEqual(
      jobs({ role: "frontend", location: "Lagos", country: "NG", opportunityType: "internship" }),
    );
    expect(parseCommand("jobs Paystack jobs")).toEqual(
      jobs({ company: "Paystack", opportunityType: "job" }),
    );
    expect(parseCommand("jobs NYSC in Abuja")).toEqual(
      jobs({ location: "Abuja", country: "NG", opportunityType: "internship", programme: "nysc" }),
    );
  });

  it("parses profile fields from pipes or new lines", () => {
    expect(
      parseProfileFields("name: Ada Lovelace | email: Ada@Uni.edu | phone: +234 801 234 5678\ncv: https://example.com/cv\nskills: python, sql"),
    ).toEqual({
      name: "Ada Lovelace",
      email: "Ada@Uni.edu",
      phone: "+234 801 234 5678",
      cvUrl: "https://example.com/cv",
      skills: "python, sql",
    });
    expect(parseProfileFields("name: Tolulope Olugbemi email: olugbemiopedepo@gmail.com")).toEqual({
      name: "Tolulope Olugbemi",
      email: "olugbemiopedepo@gmail.com",
    });
    expect(parseProfileFields("name: Tolulope Olugbemi\nemail: olugbemiopedepo@gmail.com")).toEqual({
      name: "Tolulope Olugbemi",
      email: "olugbemiopedepo@gmail.com",
    });
    expect(parseProfileFields("name: Tolulope Olugbemi\\nemail: olugbemiopedepo@gmail.com")).toEqual({
      name: "Tolulope Olugbemi",
      email: "olugbemiopedepo@gmail.com",
    });
    expect(parseProfileFields("name: Tolulope Olugbemi | email: olugbemiopedepo@gmail.com")).toEqual({
      name: "Tolulope Olugbemi",
      email: "olugbemiopedepo@gmail.com",
    });
    expect(parseProfileFields("Tolulope Olugbemi email: olugbemiopedepo@gmail.com")).toEqual({
      name: "Tolulope Olugbemi",
      email: "olugbemiopedepo@gmail.com",
    });
    expect(parseProfileFields("Tolulope Olugbemi email：olugbemiopedepo@gmail.com phone: +2348012345678")).toEqual({
      name: "Tolulope Olugbemi",
      email: "olugbemiopedepo@gmail.com",
      phone: "+2348012345678",
    });
    expect(parseCommand("profile")).toEqual({ type: "profile_show" });
    expect(parseCommand("profile show")).toEqual({ type: "profile_show" });
  });

  it("parses apply, confirm, cancel, status, and join", () => {
    expect(parseCommand("apply #2")).toEqual({ type: "apply", rank: 2 });
    expect(parseCommand("apply to 1")).toEqual({ type: "apply", rank: 1 });
    expect(parseCommand("apply 0")).toEqual({ type: "unknown", raw: "apply 0" });
    expect(parseCommand("yes")).toEqual({ type: "confirm" });
    expect(parseCommand("confirm later")).toEqual({ type: "unknown", raw: "confirm later" });
    expect(parseCommand("stop")).toEqual({ type: "unknown", raw: "stop" });
    expect(parseCommand("no")).toEqual({ type: "unknown", raw: "no" });
    expect(parseCommand("cancel")).toEqual({ type: "cancel" });
    expect(parseCommand("status abc123")).toEqual({ type: "status", applicationId: "abc123" });
    expect(parseCommand("join https://chat.whatsapp.com/AbCdEfGh12")).toEqual({
      type: "join",
      invite: "https://chat.whatsapp.com/AbCdEfGh12",
    });
    expect(parseCommand("HELP")).toEqual({ type: "help" });
    expect(parseCommand("cv")).toEqual({ type: "cv" });
    expect(parseCommand("resume")).toEqual({ type: "cv" });
    expect(parseCommand("cv Ada Lovelace")).toEqual({ type: "unknown", raw: "cv Ada Lovelace" });
    expect(parseCommand("delete")).toEqual({ type: "delete", confirm: false });
    expect(parseCommand("forget")).toEqual({ type: "delete", confirm: false });
    expect(parseCommand("delete confirm")).toEqual({ type: "delete", confirm: true });
    expect(parseCommand("DELETE CONFIRM")).toEqual({ type: "delete", confirm: true });
    expect(parseCommand("delete later")).toEqual({ type: "unknown", raw: "delete later" });
    expect(parseCommand("check Paid internship at City Hospital")).toEqual({
      type: "check",
      text: "Paid internship at City Hospital",
    });
  });
});

describe("commands", () => {
  const heads = ["help", "jobs", "filters", "results", "submit", "profile", "cv", "status", "check", "cancel", "delete"];

  it("accepts every command in any case, with extra spaces, and after a mention", () => {
    expect(parseCommand("  HELP  ")).toEqual({ type: "help" });
    expect(parseCommand("!jobs   nurse   in   Lagos")).toMatchObject({ type: "jobs", role: "nurse", location: "Lagos" });
    expect(parseCommand("FILTERS")).toMatchObject({ type: "filters", show: true });
    expect(parseCommand("filters country:uk level:hnd remote")).toMatchObject({
      type: "filters",
      show: false,
      country: "GB",
      level: "hnd",
      remote: true,
    });
    expect(parseCommand("RESULTS")).toEqual({ type: "results" });
    expect(parseCommand("APPLY  2")).toEqual({ type: "apply", rank: 2 });
    expect(parseCommand("Submit")).toEqual({ type: "confirm" });
    expect(parseCommand("PROFILE")).toEqual({ type: "profile_show" });
    expect(parseCommand("CV")).toEqual({ type: "cv" });
    expect(parseCommand("STATUS")).toEqual({ type: "status" });
    expect(parseCommand("CHECK this post is long enough")).toMatchObject({ type: "check" });
    expect(parseCommand("CANCEL")).toEqual({ type: "cancel" });
    expect(parseCommand("DELETE")).toEqual({ type: "delete", confirm: false });
    expect(parseCommand("JOIN https://chat.whatsapp.com/AbCdEfGh12")).toMatchObject({ type: "join" });
    expect(parseCommand("polls off")).toEqual({ type: "polls", enabled: false });
    expect(parseCommand("POLLS on")).toEqual({ type: "polls", enabled: true });
    expect(parseCommand("polls")).toEqual({ type: "unknown", raw: "polls" });
    expect(commandFingerprint({ type: "polls", enabled: false })).toBe("polls:off");
    expect(parseCommand("reminders")).toEqual({ type: "reminders", action: "list" });
    expect(parseCommand("reminders off")).toEqual({ type: "reminders", action: "off" });
    expect(parseCommand("reminder done")).toEqual({ type: "reminders", action: "done" });
    expect(parseCommand("remind me later")).toEqual({ type: "reminders", action: "later" });
    expect(parseCommand("done")).toEqual({ type: "done" });
    expect(commandFingerprint({ type: "reminders", action: "later" })).toBe("reminders:later");
    expect(parseCommand("apply 2")).toEqual({ type: "apply", rank: 2 });
    expect(parseCommand("yes")).toEqual({ type: "confirm" });
    expect(parseCommand("cancel")).toEqual({ type: "cancel" });
    for (const head of heads) {
      expect(parseCommand(head).type).not.toBe("unknown");
      expect(parseCommand(head.toUpperCase()).type).not.toBe("unknown");
    }
  });

  it("runs a mentioned group command when the bang comes after the mention", () => {
    expect(
      decideInbound({
        text: "@15550001111 !JOBS nurse",
        isGroup: true,
        mentioned: true,
        prefix: "!",
        botDigits: ["15550001111"],
      }),
    ).toMatchObject({ action: "run", command: { type: "jobs", role: "nurse" } });
    expect(
      decideInbound({
        text: "@15550001111 jobs nurse",
        isGroup: true,
        mentioned: true,
        prefix: "!",
        botDigits: ["15550001111"],
      }),
    ).toMatchObject({ action: "run", command: { type: "jobs" } });
    expect(
      decideInbound({
        text: "jobs nurse",
        isGroup: false,
        mentioned: false,
        prefix: "!",
        botDigits: ["15550001111"],
      }),
    ).toMatchObject({ action: "run", command: { type: "jobs", role: "nurse" } });
  });
});

describe("decideInbound", () => {
  it("ignores group chatter unless the bot is mentioned or the prefix is used", () => {
    expect(
      decideInbound({
        text: "jobs nurse in Lagos",
        isGroup: true,
        mentioned: false,
        prefix: "!",
        botDigits: ["15550001111"],
      }),
    ).toEqual({ action: "ignore" });

    expect(
      decideInbound({
        text: "!jobs nurse in Lagos",
        isGroup: true,
        mentioned: false,
        prefix: "!",
        botDigits: [],
      }),
    ).toEqual({ action: "run", command: jobs({ role: "nurse", location: "Lagos", country: "NG" }) });

    expect(
      decideInbound({
        text: "@15550001111 jobs nurse in Accra",
        isGroup: true,
        mentioned: true,
        prefix: "!",
        botDigits: ["15550001111"],
      }),
    ).toEqual({ action: "run", command: jobs({ role: "nurse", location: "Accra", country: "GH" }) });

    expect(
      decideInbound({
        text: "@15550001111",
        isGroup: true,
        mentioned: true,
        prefix: "!",
        botDigits: ["15550001111"],
      }),
    ).toEqual({ action: "run", command: { type: "help" } });
  });

  it("treats a reply to the bot as addressed and ignores a reply to someone else", () => {
    expect(
      decideInbound({
        text: "jobs nurse",
        isGroup: true,
        mentioned: false,
        replyToBot: true,
        prefix: "!",
        botDigits: ["15550001111"],
      }),
    ).toEqual({ action: "run", command: jobs({ role: "nurse" }) });
    expect(
      decideInbound({
        text: "jobs nurse",
        isGroup: true,
        mentioned: false,
        replyToBot: false,
        prefix: "!",
        botDigits: ["15550001111"],
      }),
    ).toEqual({ action: "ignore" });
  });

  it("treats a numbered menu reply as addressed in a group", () => {
    expect(
      decideInbound({
        text: "apply 1",
        isGroup: true,
        mentioned: false,
        choiceHit: true,
        prefix: "!",
        botDigits: [],
      }),
    ).toEqual({ action: "run", command: { type: "apply", rank: 1 } });
  });

  it("treats a direct message as a command and ignores a blank one", () => {
    expect(
      decideInbound({ text: "help", isGroup: false, mentioned: false, prefix: "!", botDigits: [] }),
    ).toEqual({ action: "run", command: { type: "help" } });
    expect(
      decideInbound({ text: "   ", isGroup: false, mentioned: false, prefix: "!", botDigits: [] }),
    ).toEqual({ action: "ignore" });
  });
});

describe("isApproval", () => {
  it("accepts the consent words a student uses for a checkbox", () => {
    for (const text of ["yes", "confirm", "good", "accept", "I accept", "agree", "I agree", "✅", "☑️", "👍"]) {
      expect(isApproval(text), text).toBe(true);
    }
    for (const text of ["hello", "no", "cancel", "accept the job"]) {
      expect(isApproval(text), text).toBe(false);
    }
  });
});
