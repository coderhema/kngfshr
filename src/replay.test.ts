import { describe, expect, it } from "vitest";

import { CareerGuide } from "./chat/converse.js";
import { runStudentTool } from "./chat/tools.js";
import type { ChatClient, ChatCompletion, ChatWireMessage } from "./chat/types.js";
import { configForTests } from "./config.js";
import { startOfLagosDay } from "./jobs/apply-queue.js";
import { emptyDraft } from "./jobs/search-draft.js";
import { toCatalogListing } from "./opportunities/normalize.js";
import { RateLimiter } from "./rate-limit.js";
import { RuleRanker } from "./rank/rule-ranker.js";
import { posting } from "./sources/posting.js";
import type { Store } from "./store.js";
import type { TinyFish } from "./tinyfish/client.js";
import { BOT, NOW, USER, message, saveRichProfile, setup, signInBrowser } from "./testing/bot-harness.js";
import type { Reply } from "./types.js";

const HOUR = 60 * 60_000;
const OTHER = "15550003333@s.whatsapp.net";

/**
 * A chat model that behaves the way the live one did: it asks several slot questions, announces a
 * search it never runs, and fills search_jobs with an old role and the profile's country.
 */
class TranscriptModel implements ChatClient {
  calls = 0;

  async complete(input: { messages: ChatWireMessage[] }): Promise<ChatCompletion> {
    this.calls += 1;
    const last = input.messages.at(-1);
    if (last?.role === "tool") return { content: "Here you go ✨", toolCalls: [] };
    const said = (last?.content ?? "").toLowerCase();
    if (said.includes("still waiting")) {
      return {
        content: "",
        toolCalls: [
          {
            id: "call-1",
            name: "search_jobs",
            arguments: JSON.stringify({ role: "frontend in Lagos", location: "Lagos", type: "job", country: "UK", level: "", remote: false }),
          },
        ],
      };
    }
    if (said.includes("look again")) return { content: "Got it! Searching worldwide for Software Engineer roles (jobs + internships) now. ✨", toolCalls: [] };
    return {
      content: "Great! Software Engineer it is. Any city or country? Do you want full-time jobs, internships, or both? And any remote preference?",
      toolCalls: [],
    };
  }
}

function seedSoftware(store: Store): void {
  const listing = (externalId: string, title: string, organisation: string, place: string, kind: string) =>
    toCatalogListing(
      posting({
        sourceId: `greenhouse:${organisation.toLowerCase()}`,
        externalId,
        title,
        organisation,
        url: `https://boards.greenhouse.io/${organisation.toLowerCase()}/jobs/${externalId}`,
        locationText: place,
        description: `${title} for students and new graduates. TypeScript and Python.`,
        employmentType: kind,
        educationText: "BSc",
      }),
      NOW,
    );
  store.upsertCatalog([
    listing("swe-intern-ldn", "Software Engineer Intern", "Monzo", "London, United Kingdom", "internship"),
    listing("swe-ber", "Software Engineer", "Delivery", "Berlin, Germany", "full-time"),
    listing("swe-nbo", "Software Engineer", "Safari", "Nairobi, Kenya", "full-time"),
  ]);
}

function harness() {
  let now = NOW;
  const model = new TranscriptModel();
  const late: Reply[][] = [];
  const holder: { store: Store | null; tinyfish: TinyFish | null } = { store: null, tinyfish: null };
  const guide = new CareerGuide({
    client: model,
    system: "persona",
    now: () => now,
    runTool: (userJid, name, rawArguments, turn) => {
      if (!holder.store) throw new Error("store not ready");
      return runStudentTool(name, rawArguments, {
        userJid,
        store: holder.store,
        ranker: new RuleRanker(),
        limiter: new RateLimiter(),
        config: configForTests(),
        now,
        tinyfish: holder.tinyfish,
        audience: turn.audience,
        allowSubmit: turn.allowSubmit,
        allowDelete: turn.allowDelete,
        privateNotes: turn.privateNotes,
        language: turn.language,
        utterance: turn.utterance,
        onLateSearch: turn.onLateSearch,
        fetchImpl: async () => new Response("", { status: 200, headers: { "content-type": "text/html" } }),
      });
    },
  });
  const built = setup({}, { chat: guide, now: () => now, deliverNow: (replies) => void late.push(replies) });
  holder.store = built.store;
  holder.tinyfish = built.tinyfish;
  seedSoftware(built.store);
  let turn = 0;
  async function say(text: string, from = USER): Promise<string> {
    turn += 1;
    now += 30_000;
    const replies = await built.bot.handle(message({ id: `${from}-${turn}`, text, senderJid: from, chatJid: from, timestamp: now }), BOT);
    return replies.map((reply) => reply.text).join("\n");
  }
  return {
    ...built,
    model,
    late,
    say,
    wait: (ms: number) => {
      now += ms;
    },
  };
}

function expectClean(reply: string): void {
  expect(reply.trim(), "every turn gets a reply").not.toBe("");
  expect(reply).not.toMatch(/catalog/i);
  expect(reply).not.toMatch(/frontend|Lagos/i);
  expect(reply).not.toMatch(/at SWE|SWE in/);
  expect(reply).not.toMatch(/Searching .* now/i);
  expect((reply.match(/\?/g) ?? []).length, reply).toBeLessThanOrEqual(1);
}

describe("live transcript replay", () => {
  it("SWE, world-wide, both, still waiting, hello, SWE job, the UK", async () => {
    const chat = harness();
    await saveRichProfile(chat.bot);
    chat.store.saveSearchDraft(USER, { ...emptyDraft(NOW), role: "frontend in Lagos", location: "Lagos", country: "NG", type: "job", asked: true }, NOW - 3 * HOUR);
    chat.store.saveChatFilters(USER, { type: "job", country: "GB", level: null, location: "", remote: false }, NOW - 3 * HOUR);

    const swe = await chat.say("SWE");
    expectClean(swe);
    expect(swe).toContain("Looking for: Software engineer");
    expect(swe).not.toContain("· UK");
    expect(swe).toContain("https://boards.greenhouse.io/");
    expect(swe).not.toMatch(/Any city|full-time jobs, internships, or both/);

    const worldwide = await chat.say("world-wide");
    expectClean(worldwide);
    expect(worldwide).toContain("Software engineer · worldwide");
    expect(worldwide).toContain("Berlin");
    expect(worldwide).toContain("Nairobi");

    const both = await chat.say("Both");
    expectClean(both);
    expect(both).toContain("Software engineer · worldwide");
    expect(both).toContain("Software Engineer Intern");

    const waiting = await chat.say("Still waiting?");
    expectClean(waiting);
    expect(waiting).toContain("Software engineer · worldwide");
    expect(waiting).not.toContain("· job");

    const announced = await chat.say("can you look again for me");
    expectClean(announced);
    expect(announced).toContain("https://boards.greenhouse.io/");

    chat.wait(5 * 60_000);
    const hello = await chat.say("Hello");
    expectClean(hello);
    expect(hello).toContain("Software engineer · worldwide");
    expect(hello).not.toMatch(/What role and city/);

    const job = await chat.say("SWE job");
    expectClean(job);
    expect(job).toContain("Software engineer · worldwide · job");
    expect(job).not.toContain("Software Engineer Intern");

    const uk = await chat.say("I want a role in The UK");
    expectClean(uk);
    expect(uk).not.toBe(job);
    expect(uk).toContain("software engineer job in the UK");

    const ukBoth = await chat.say("Both");
    expectClean(ukBoth);
    expect(ukBoth).toContain("Looking for: Software engineer · UK");
    expect(ukBoth).toContain("Software Engineer Intern");
    expect(ukBoth).not.toContain("Berlin");
    expect(chat.late).toEqual([]);
  });

  it("says still searching while a search runs, then sends the list", async () => {
    const chat = harness();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    chat.tinyfish.search = async () => {
      await gate;
      return [];
    };
    const pending = chat.say("data scientist internship in Lisbon");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const waiting = await chat.say("Still waiting?");
    expect(waiting).toMatch(/still on it/i);
    release();
    const first = await pending;
    expect(first).toMatch(/couldn't find a data scientist internship in Lisbon/);
    expect(await chat.say("Still waiting?")).not.toMatch(/still on it/i);
  });

  it("keeps one student's slots and filters away from another", async () => {
    const chat = harness();
    await chat.say("SWE internship at Monzo in London");
    const other = await chat.say("Hello", OTHER);
    expect(other).not.toMatch(/Software engineer|Monzo|London/);
    const otherSearch = await chat.say("software engineer jobs", OTHER);
    expect(otherSearch).toContain("Looking for: Software engineer · worldwide · job");
    expect(otherSearch).not.toMatch(/Monzo · |· London/);
    expect(chat.store.getSearchDraft(OTHER, NOW + HOUR)?.company ?? "").toBe("");
    expect(chat.store.getSearchDraft(USER, NOW + HOUR)?.company).toBe("Monzo");
  });

  it("replays a remembered search, a LinkedIn intern list, and a name plus email handoff", async () => {
    const session = signInBrowser();
    const { bot, store, tinyfish } = setup({}, { catalog: false, browser: session.browser });
    const client: TinyFish = tinyfish;
    const linkedIn = "https://www.linkedin.com/jobs/view/software-engineer-intern-1001";
    store.upsertCatalog([
      toCatalogListing(
        posting({
          sourceId: "board:linkedin",
          externalId: "swe-intern-1001",
          title: "Software Engineer Intern",
          organisation: "Monzo",
          url: linkedIn,
          locationText: "London, United Kingdom",
          description: "Software engineer internship for students. TypeScript.",
          employmentType: "internship",
          educationText: "BSc",
        }),
        NOW,
      ),
      toCatalogListing(
        posting({
          sourceId: "board:linkedin",
          externalId: "swe-job-1002",
          title: "Software Engineer",
          organisation: "Monzo",
          url: "https://www.linkedin.com/jobs/view/software-engineer-1002",
          locationText: "London, United Kingdom",
          description: "Software engineer role for students and new graduates. TypeScript.",
          employmentType: "full-time",
          educationText: "BSc",
        }),
        NOW,
      ),
    ]);
    tinyfish.hits = [];
    client.readPosting = async () => null;
    store.saveSearchDraft(
      USER,
      {
        ...emptyDraft(NOW),
        role: "data scientist",
        location: "UK",
        country: "GB",
        company: "SWE",
        type: "job",
        asked: true,
      },
      NOW,
    );

    const hello = (await bot.handle(message({ id: "hi", text: "Hello" }), BOT)).map((reply) => reply.text).join("\n");
    expect(hello).toContain("Data scientist · UK · job");
    expect(hello).not.toMatch(/\bSWE\b/);

    const found = (await bot.handle(message({ id: "s1", text: "Search for any SWE role for interns" }), BOT))
      .map((reply) => reply.text)
      .join("\n");
    expect(found).toContain("Software engineer · UK · internship");
    expect(found).not.toContain("Data scientist");
    expect(found).toContain("I couldn't find the company's own apply page, so the LinkedIn link stays.");
    expect(found).toContain("https://linkedin.com/jobs/view/software-engineer-intern-1001");
    expect(found).toContain("Set your level and field");

    const again = (await bot.handle(message({ id: "s2", text: "look for new jobs" }), BOT)).map((reply) => reply.text).join("\n");
    expect(again).toContain("https://linkedin.com/jobs/view/software-engineer-1002");
    expect(again).not.toContain("Set your level and field");

    const device = "15550002222:84@s.whatsapp.net";
    const deviceList = (
      await bot.handle(
        message({
          id: "s3",
          text: "!jobs software engineer internship in the UK",
          senderJid: device,
          chatJid: device,
        }),
        BOT,
      )
    )
      .map((reply) => reply.text)
      .join("\n");
    expect(deviceList).toContain("https://linkedin.com/jobs/view/software-engineer-intern-1001");
    expect(deviceList).not.toContain("Set your level and field");

    const ask = (await bot.handle(message({ id: "a1", text: "!apply to 1" }), BOT)).map((reply) => reply.text).join("\n");
    expect(ask.toLowerCase()).toContain("name");
    expect(ask).toContain("I need 3 answers");
    expect(ask.toLowerCase()).not.toContain("phone");
    expect(ask).not.toContain("This posting needs a LinkedIn login");

    const phoneAsk = (
      await bot.handle(message({ id: "a2", text: "name: Tolulope Olugbemi\nemail: olugbemiopedepo@gmail.com" }), BOT)
    )
      .map((reply) => reply.text)
      .join("\n");
    expect(phoneAsk.toLowerCase()).toContain("phone");
    expect(phoneAsk).not.toContain("This posting needs a LinkedIn login");
    expect(phoneAsk).not.toContain("Olugbemi email");

    const handed = (await bot.handle(message({ id: "a3", text: "phone: +2348012345678" }), BOT))
      .map((reply) => reply.text)
      .join("\n");
    expect(handed).toContain("needs an account");
    expect(handed).toContain("https://api.steel.dev/v1/sessions/debug?sessionId=live-1&interactive=true");
    expect(handed.toLowerCase()).not.toContain("password");
    expect(handed).not.toContain("couldn't open a sign-in page");
    expect(handed).not.toMatch(/still need/i);
    expect(session.opened).toEqual(["https://linkedin.com/jobs/view/software-engineer-1002"]);
    expect(tinyfish.started).toEqual([]);
    expect(store.applyUsesSince(USER, startOfLagosDay(NOW))).toBe(0);
  });
});
