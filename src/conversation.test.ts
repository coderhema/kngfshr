import { describe, expect, it } from "vitest";

import { clarifyOpportunity } from "./messages.js";
import { BOT, NOW, USER, message, saveProfile, setup } from "./testing/bot-harness.js";
import type { InboundMessage, Reply, SearchHit } from "./types.js";

const REFUSAL = /can'?t (?:pull|help|search)|without a specific function|one moment|unable to/i;
const PLACEHOLDER = /undefined|\bnull\b|\[object|Posted: unknown|default student profile|lorem|TODO|\{\{|\}\}/i;
const QUESTIONS = [clarifyOpportunity("en"), clarifyOpportunity("fr"), clarifyOpportunity("pcm")];

/** Replays one student's turns and checks every reply against the conversation rules. */
function conversation(bot: ReturnType<typeof setup>["bot"], jid = USER) {
  const transcript: string[] = [];
  let turn = 0;
  return {
    transcript,
    async say(text: string, extra: Partial<InboundMessage> = {}): Promise<Reply[]> {
      turn += 1;
      const replies = await bot.handle(message({ id: `${jid}-${turn}`, text, chatJid: jid, senderJid: jid, ...extra }), BOT);
      const toStudent = replies.filter((reply) => reply.jid === jid && reply.text.trim());
      expect(toStudent, `one reply to "${text}"`).toHaveLength(1);
      const body = toStudent[0]?.text ?? "";
      expect(body, `refusal after "${text}"`).not.toMatch(REFUSAL);
      expect(body, `placeholder after "${text}"`).not.toMatch(PLACEHOLDER);
      const links = body.match(/https?:\/\/\S+/g) ?? [];
      expect(new Set(links).size, `duplicate links after "${text}"`).toBe(links.length);
      transcript.push(body);
      return replies;
    },
    questionsAsked(): number {
      return transcript.filter((body) => QUESTIONS.some((question) => body.includes(question))).length;
    },
  };
}

function hit(title: string, url: string, snippet: string, siteName = ""): SearchHit {
  return { title, siteName: siteName || new URL(url).hostname, url, snippet };
}

describe("conversation replays", () => {
  it("replays the Goldman Sachs transcript to one list from the company's own site", async () => {
    const chats: string[] = [];
    const { bot, tinyfish } = setup({}, {
      chat: {
        async reply(_userJid, text) {
          chats.push(text);
          return { text: "I can't pull a list without a specific function. One moment…", privateNotes: [], searched: false };
        },
      },
    });
    tinyfish.hits = [
      hit("Data Analytics Intern - All Locations Dashboard", "https://ring.com/all-locations", "Internship. Data analytics. Apply now.", "Goldman Sachs"),
      hit("Data Analytics Intern Pilot", "https://pilotflyingj.com/locations", "Internship. Data analytics store locator.", "Goldman Sachs"),
      hit("Data Analytics Intern", "https://higher.gs.com/roles/data-analytics-intern", "Internship. Data analytics. Apply now.", "Goldman Sachs"),
      hit("Data Analytics Intern", "https://www.linkedin.com/jobs/view/123", "Goldman Sachs. Internship. Data analytics.", "LinkedIn"),
    ];
    const chat = conversation(bot);
    for (const line of ["internships at Goldman Sachs", "Any role", "Just pick all that match", "Okay do that", "1", "Search all locations"]) {
      await chat.say(line);
    }

    expect(chats).toEqual([]);
    expect(chat.transcript[3]).toMatch(/1\.\s*Data analytics/i);
    const last = chat.transcript.at(-1) ?? "";
    expect(last).toContain("https://higher.gs.com/roles/data-analytics-intern");
    expect(last).not.toContain("linkedin.com/jobs/view/123");
    const whole = chat.transcript.join("\n");
    for (const junk of ["ring.com", "pilotflyingj.com"]) expect(whole).not.toContain(junk);
    expect(whole.match(/Set your level and field/g) ?? []).toHaveLength(1);
    expect(chat.questionsAsked()).toBeLessThanOrEqual(1);
    const query = tinyfish.searches.at(-1)?.query ?? "";
    expect(query).toMatch(/goldman sachs/i);
    expect(query).toMatch(/data analytics/i);
    expect(query).not.toMatch(/all locations|any role/i);
    expect(tinyfish.searches.at(-1)?.countryCode).toBeUndefined();
  });

  it("replays the Bloomberg frontend transcript: Lagos, then remote on yes, then a fresh search", async () => {
    const { bot, store, tinyfish } = setup();
    tinyfish.hits = [
      hit("Frontend Developer Intern 2026", "https://bloomberg.avature.net/careers/JobDetail/Frontend-Intern/1", "Internship. Frontend developer. Remote. Apply now.", "Bloomberg"),
      hit("Frontend Developer Intern 2026", "https://www.linkedin.com/jobs/view/999", "Bloomberg. Internship. Frontend developer. Remote.", "LinkedIn"),
    ];
    const chat = conversation(bot);

    await chat.say("i am looking for a frontend developer internship in lagos");
    expect(chat.transcript[0]).toContain("a frontend developer internship in lagos");
    expect(chat.transcript[0]).toContain("Want remote?");
    expect(chat.transcript[0]).not.toMatch(/i am|Bloomberg/i);

    await chat.say("yes");
    expect(chat.transcript[1]).not.toContain("Nothing is waiting for confirm");
    expect(store.getSearchDraft(USER, NOW)?.remote).toBe(true);
    expect(store.getSearchDraft(USER, NOW)?.role).toMatch(/frontend/i);
    const remote = chat.transcript[1] ?? "";
    expect(remote).toContain("bloomberg.avature.net");
    expect(remote).not.toContain("linkedin.com/jobs/view/999");

    await chat.say("look for new jobs");
    expect(chat.transcript[2]).toMatch(/frontend/i);
    expect(chat.transcript[2]).not.toMatch(/at new|i am/i);
    expect(chat.questionsAsked()).toBe(0);
  });
});

describe("slot memory across turns", () => {
  it("clears only the slot a wildcard names", async () => {
    const { bot, store } = setup();
    const chat = conversation(bot);
    await chat.say("data analyst internships at Goldman Sachs in London");
    const first = store.getSearchDraft(USER, NOW);
    expect(first).toMatchObject({ company: "Goldman Sachs", locationOpen: false });
    expect(first?.role).toMatch(/data analyst/i);

    await chat.say("any location");
    const placeOpen = store.getSearchDraft(USER, NOW);
    expect(placeOpen).toMatchObject({ company: "Goldman Sachs", location: "", locationOpen: true, roleOpen: false });
    expect(placeOpen?.role).toMatch(/data analyst/i);
    expect(placeOpen?.type).toBe("internship");

    await chat.say("any role");
    const roleOpen = store.getSearchDraft(USER, NOW);
    expect(roleOpen).toMatchObject({ company: "Goldman Sachs", role: "", roleOpen: true, locationOpen: true });
    expect(roleOpen?.type).toBe("internship");
  });

  it("asks at most one clarifying question, then searches what it knows", async () => {
    const { bot, tinyfish } = setup();
    const chat = conversation(bot);
    await chat.say("any jobs?");
    expect(chat.transcript[0]).toContain(clarifyOpportunity("en"));
    expect(tinyfish.searches).toEqual([]);

    await chat.say("anything");
    await chat.say("any opportunities?");
    expect(chat.questionsAsked()).toBe(1);
  });

  it("fills the slot the question asked for and searches on the answer", async () => {
    const { bot } = setup();
    const chat = conversation(bot);
    await chat.say("any jobs?");
    await chat.say("nurse in Lagos");
    expect(chat.transcript[1]).toContain("Ward nurse");
    expect(chat.questionsAsked()).toBe(1);
  });

  it("shows the profile tip once across a whole conversation", async () => {
    const { bot } = setup();
    const chat = conversation(bot);
    await chat.say("nurse jobs in Lagos");
    await chat.say("nurse internships in Lagos");
    await chat.say("look for new jobs");
    const tips = chat.transcript.join("\n").match(/Set your level and field/g) ?? [];
    expect(tips).toHaveLength(1);
  });

  it("answers in the student's language", async () => {
    const { bot } = setup();
    const chat = conversation(bot);
    await chat.say("je cherche un stage");
    expect(chat.transcript[0]).toContain(clarifyOpportunity("fr"));
  });

  it("feeds a quoted list reply into the same apply path with confirm before submit", async () => {
    const { bot, store, tinyfish } = setup();
    await saveProfile(bot);
    const chat = conversation(bot);
    await chat.say("nurse jobs in Lagos");
    const search = store.latestSearch(USER, NOW);
    expect(search).not.toBeNull();
    store.rememberOutbound({ messageId: "list-1", chatJid: USER, kind: "results", searchId: search?.id ?? "", applicationId: "", now: NOW });

    await chat.say("apply to this", { replyTo: { id: "list-1", senderJid: "", text: "• *1. Ward nurse* — Kuda, Lagos" } });
    expect(chat.transcript[1]).toContain("confirm");
    expect(tinyfish.started).toEqual([]);

    await chat.say("confirm");
    expect(tinyfish.started).toHaveLength(1);
  });

  it("counts the 2 a day in the student's own time zone", async () => {
    const tokyo = "819012345678@s.whatsapp.net";
    const { bot, store } = setup();
    await bot.handle(
      message({
        id: "jp-profile",
        chatJid: tokyo,
        senderJid: tokyo,
        text: "!profile name: Aiko Sato | email: aiko@university.jp | phone: +819012345678 | cv: https://example.com/aiko.pdf | skills: python",
      }),
      BOT,
    );
    // 23:00 in Tokyo yesterday, but 15:00 today in Lagos.
    store.noteApplyUse(tokyo, "earlier", NOW - 8 * 60 * 60 * 1000 - 13 * 60 * 1000);
    const chat = conversation(bot, tokyo);
    await chat.say("nurse jobs in Lagos");
    await chat.say("apply 1");
    await chat.say("cancel");
    expect(chat.transcript[2]).toContain("2 of 2 left today");

    const lagos = "2348012345678@s.whatsapp.net";
    await bot.handle(
      message({
        id: "ng-profile",
        chatJid: lagos,
        senderJid: lagos,
        text: "!profile name: Ada Obi | email: ada@unilag.edu.ng | phone: +2348012345678 | cv: https://example.com/ada.pdf | skills: python",
      }),
      BOT,
    );
    store.noteApplyUse(lagos, "earlier-ng", NOW - 8 * 60 * 60 * 1000 - 13 * 60 * 1000);
    const home = conversation(bot, lagos);
    await home.say("nurse jobs in Lagos");
    await home.say("apply 1");
    await home.say("cancel");
    expect(home.transcript[2]).toContain("1 of 2 left today");
  });
});
