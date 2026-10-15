import { describe, expect, it } from "vitest";

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startOfLagosDay } from "./jobs/apply-queue.js";
import { KngfshrBot } from "./bot.js";
import type { BrowserApplyClient } from "./steel/client.js";
import { loadStickerPack } from "./stickers/pack.js";
import { emptyCvFields } from "./cv/extract.js";
import { PresenceController } from "./presence.js";
import { configForTests } from "./config.js";
import { CvVault } from "./cv/files.js";
import type { JobSearchRequest } from "./jobs/search.js";
import { toCatalogListing } from "./opportunities/normalize.js";
import { RuleRanker } from "./rank/rule-ranker.js";
import { RateLimiter } from "./rate-limit.js";
import { posting } from "./sources/posting.js";
import { Store } from "./store.js";
import { TinyFishError, type ApplicationForm, type InspectHooks, type JobPage, type TinyFish } from "./tinyfish/client.js";
import { silentLogger, type InboundMessage, type Logger, type Reply, type RunSnapshot, type SearchHit } from "./types.js";

const NOW = 1_700_000_000_000;
const USER = "15550002222@s.whatsapp.net";
const GROUP = "120363999@g.us";
const BOT = ["15550001111:1@s.whatsapp.net"];

class FakeTinyFish implements TinyFish {
  searches: JobSearchRequest[] = [];
  started: Array<{ url: string; goal: string }> = [];
  cancelled: string[] = [];
  inspected: string[] = [];
  inspectWait: Promise<void> | null = null;
  job: JobPage = {
    title: "Data intern",
    company: "Kuda",
    location: "Lagos, Nigeria",
    remote: "hybrid",
    deadline: "30 June",
    requirements: "Excel and a student ID",
    eligibility: "OND to BSc. Open to applicants in Nigeria and the rest of EMEA.",
    salary: "",
    applyUrl: "https://jobs.example/data-intern/apply",
    pageUrl: "https://jobs.example/data-intern",
  };
  hits: SearchHit[] = [
    {
      title: "Ward nurse",
      siteName: "greenhouse",
      url: "https://boards.greenhouse.io/acme/jobs/9",
      snippet: "Ward nurse. Apply today in Lagos",
    },
  ];
  runId = "run-1";
  snapshot: RunSnapshot = { runId: "run-1", status: "RUNNING" };
  failInspect: TinyFishError | null = null;
  failStart: TinyFishError | null = null;
  failGet: TinyFishError | null = null;
  onInspect: ((hooks?: InspectHooks) => Promise<void> | void) | null = null;

  async search(request: JobSearchRequest): Promise<SearchHit[]> {
    this.searches.push(request);
    return this.hits;
  }

  async fetchPage(): Promise<string> {
    return "";
  }

  async scrapeListings(): Promise<string> {
    return "";
  }

  async inspectJob(url: string): Promise<JobPage> {
    this.inspected.push(url);
    if (this.inspectWait) await this.inspectWait;
    return { ...this.job, pageUrl: url };
  }

  form: ApplicationForm = {
    title: "Data intern",
    company: "Kuda",
    location: "Lagos, Nigeria",
    remote: "hybrid",
    deadline: "30 June",
    requirements: "Excel and a student ID",
    eligibility: "OND to BSc. Open to applicants in Nigeria and the rest of EMEA.",
    salary: "",
    applyUrl: "https://jobs.example/data-intern/apply",
    pageUrl: "https://jobs.example/data-intern",
    blocker: "none",
    blockerNote: "",
    fields: [
      { key: "name", label: "name" },
      { key: "email", label: "email" },
      { key: "phone", label: "phone" },
      { key: "cv", label: "CV" },
    ],
  };

  async inspectApplication(url: string, hooks?: InspectHooks): Promise<ApplicationForm> {
    this.inspected.push(url);
    if (this.onInspect) await this.onInspect(hooks);
    if (this.failInspect) throw this.failInspect;
    if (this.inspectWait) await this.inspectWait;
    return { ...this.form, pageUrl: url, applyUrl: this.form.applyUrl || `${url}/apply` };
  }

  async startApplication(input: { url: string; goal: string }): Promise<{ runId: string }> {
    this.started.push(input);
    if (this.failStart) throw this.failStart;
    return { runId: this.runId };
  }

  async getRun(): Promise<RunSnapshot> {
    if (this.failGet) throw this.failGet;
    return this.snapshot;
  }

  async cancelRun(runId: string): Promise<void> {
    this.cancelled.push(runId);
  }

  proof: Uint8Array | null = null;

  async confirmationImage(): Promise<Uint8Array | null> {
    return this.proof;
  }
}

function message(overrides: Partial<InboundMessage> & Pick<InboundMessage, "id" | "text">): InboundMessage {
  return {
    chatJid: USER,
    senderJid: USER,
    mentionedJids: [],
    isGroup: false,
    fromMe: false,
    timestamp: NOW,
    document: null,
    audio: null,
    forwarded: false,
    replyTo: null,
    ...overrides,
  };
}

function browserFiller(initial: RunSnapshot | null = { runId: "browser-1", status: "RUNNING" }): {
  browser: BrowserApplyClient;
  tasks: string[];
  files: Array<{ bytes: number; name: string } | null>;
  cancelled: string[];
  setRun: (next: RunSnapshot | null) => void;
} {
  let run = initial;
  const tasks: string[] = [];
  const files: Array<{ bytes: number; name: string } | null> = [];
  const cancelled: string[] = [];
  const browser: BrowserApplyClient = {
    async startApplication(input) {
      tasks.push(input.task);
      files.push(input.cv ? { bytes: input.cv.bytes.byteLength, name: input.cv.fileName } : null);
      return { taskId: "browser-1" };
    },
    async applicationRun() {
      return run;
    },
    async cancelApplication(taskId) {
      cancelled.push(taskId);
    },
  };
  return {
    browser,
    tasks,
    files,
    cancelled,
    setRun(next) {
      run = next;
    },
  };
}

function seedCatalog(store: Store): void {
  store.upsertCatalog([
    toCatalogListing(
      posting({
        sourceId: "workable:kuda",
        externalId: "nurse-1",
        title: "Ward nurse",
        organisation: "Kuda",
        url: "https://apply.workable.com/j/nurse",
        locationText: "Lagos, Nigeria",
        description: "Entry-level ward nurse. Bachelor degree.",
        department: "Health",
        educationText: "BSc",
      }),
      NOW,
    ),
  ]);
}

function setup(
  overrides: Parameters<typeof configForTests>[0] = {},
  options: {
    catalog?: boolean;
    cvText?: string;
    failDownload?: boolean;
    decisions?: ConstructorParameters<typeof KngfshrBot>[0]["decisions"];
    chat?: ConstructorParameters<typeof KngfshrBot>[0]["chat"];
    router?: ConstructorParameters<typeof KngfshrBot>[0]["router"];
    deliverNow?: (replies: Reply[]) => void | Promise<void>;
    sleep?: (ms: number) => Promise<void>;
    presence?: PresenceController;
    log?: Logger;
    fetchImpl?: typeof fetch;
    extractCv?: ConstructorParameters<typeof KngfshrBot>[0]["extractCv"];
    browser?: BrowserApplyClient | null;
    transcribeVoice?: ConstructorParameters<typeof KngfshrBot>[0]["transcribeVoice"];
    stickers?: ConstructorParameters<typeof KngfshrBot>[0]["stickers"];
    random?: () => number;
    now?: () => number;
  } = {},
) {
  const tinyfish = new FakeTinyFish();
  const store = Store.open(":memory:");
  if (options.catalog !== false) seedCatalog(store);
  const joined: string[] = [];
  const downloads: string[] = [];
  const vault = new CvVault(mkdtempSync(join(tmpdir(), "kngfshr-cv-")));
  const bot = new KngfshrBot({
    store,
    tinyfish,
    ranker: new RuleRanker(),
    limiter: new RateLimiter(),
    clock: { now: options.now ?? (() => NOW) },
    config: configForTests(overrides),
    log: options.log ?? silentLogger,
    acceptInvite: async (code) => {
      joined.push(code);
    },
    downloadDocument: async (messageId) => {
      downloads.push(messageId);
      if (options.failDownload) throw new Error("expired");
      return new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
    },
    browser: options.browser,
    transcribeVoice: options.transcribeVoice,
    stickers: options.stickers,
    random: options.random,
    readCvText: async () => options.cvText ?? SAMPLE_CV,
    extractCv: options.extractCv,
    vault,
    decisions: options.decisions,
    chat: options.chat,
    router: options.router,
    deliverNow: options.deliverNow,
    fetchImpl:
      options.fetchImpl ??
      (async () => {
        throw new Error("no network in tests");
      }),
    sleep: options.sleep,
    presence: options.presence,
  });
  return { bot, tinyfish, store, joined, downloads, vault };
}

const SAMPLE_CV = [
  "Ada Lovelace",
  "ada@university.edu",
  "+234 801 234 5678",
  "Education",
  "BSc Computer Science",
  "Skills",
  "Python, SQL",
  "Experience",
  "Intern, City Hospital",
  "Supported the ward team with patient records for a semester.",
].join("\n");

async function saveProfile(bot: KngfshrBot): Promise<void> {
  await bot.handle(
    message({
      id: "profile",
      text: "!profile name: Ada Lovelace | email: ada@university.edu | phone: +2348012345678 | cv: https://example.com/ada.pdf | skills: python, sql",
    }),
    BOT,
  );
}

describe("KngfshrBot", () => {
  it("ignores group chatter, self messages, and stale history", async () => {
    const { bot } = setup();
    expect(await bot.handle(message({ id: "g1", text: "jobs nurse", chatJid: GROUP, isGroup: true }), BOT)).toEqual([]);
    expect(await bot.handle(message({ id: "me", text: "!help", fromMe: true }), BOT)).toEqual([]);
    expect(
      await bot.handle(message({ id: "old", text: "!help", timestamp: NOW - 10 * 60_000 }), BOT),
    ).toEqual([]);
  });

  it("searches in the chat that asked and keeps the profile out of that reply", async () => {
    const { bot, tinyfish } = setup();
    const replies = await bot.handle(
      message({ id: "s1", text: "!jobs nurse in Lagos", chatJid: GROUP, senderJid: USER, isGroup: true }),
      BOT,
    );
    expect(tinyfish.searches).toHaveLength(1);
    expect(tinyfish.searches[0]?.query.toLowerCase()).toContain("nurse");
    expect(tinyfish.searches[0]?.countryCode).toBe("NG");
    expect(replies[0]?.jid).toBe(GROUP);
    expect(replies[0]?.text).toContain("@15550002222");
    expect(replies[0]?.text).toContain("- *1. Ward nurse* — Kuda, Lagos, Nigeria");
    expect(replies[0]?.text).toContain("Lagos, Nigeria");
    expect(replies[0]?.text).toContain("https://apply.workable.com/j/nurse");
    expect(replies[0]?.text).toContain("https://boards.greenhouse.io/acme/jobs/9");
    expect(replies[0]?.text).toContain("Reply with a number to apply");
    const cards = replies.filter((reply) => reply.previewUrl);
    expect(cards[0]?.previewUrl).toBe("https://apply.workable.com/j/nurse");
    expect(cards.at(-1)?.previewUrl).toBe("https://boards.greenhouse.io/acme/jobs/9");
    expect(cards.at(-1)?.text.startsWith("https://boards.greenhouse.io/acme/jobs/9")).toBe(true);
    expect(replies[0]?.mentions).toEqual([USER]);
    expect(replies[0]?.quote).toMatchObject({ id: "s1", senderJid: USER });
    expect(replies[0]?.text).not.toContain("ada@university.edu");
    expect(replies[0]?.text.toLowerCase()).not.toContain("sponsorship");
  });

  it("lists every internship across messages and applies the number", async () => {
    const { bot, store, tinyfish } = setup();
    store.upsertCatalog(
      Array.from({ length: 12 }, (_item, index) => {
        const n = index + 1;
        const remote = n === 2;
        return toCatalogListing(
          posting({
            sourceId: "workable:kuda",
            externalId: `intern-${n}`,
            title: `Intern ${String(n).padStart(2, "0")}`,
            organisation: "Kuda",
            url: `https://jobs.example/intern-${n}`,
            locationText: remote ? "Remote" : "Lagos, Nigeria",
            workplace: remote ? "remote" : "",
            description: "Entry-level internship. Bachelor degree.",
            educationText: "BSc",
            deadlineText: n === 1 ? "20 November 2026" : "",
          }),
          NOW,
        );
      }),
    );
    const replies = await bot.handle(message({ id: "many", text: "!jobs type:internship" }), BOT);
    expect(tinyfish.searches).toEqual([]);
    const body = replies.map((reply) => reply.text).join("\n");
    expect(replies.length).toBeGreaterThan(1);
    expect(replies[0]?.text.match(/^- \*\d+\. /gm)).toHaveLength(10);
    const cards = replies.filter((reply) => reply.previewUrl);
    expect(cards).toHaveLength(5);
    for (const card of cards) expect(card.text.startsWith(`${card.previewUrl}\n`)).toBe(true);
    expect(replies.slice(0, -cards.length).at(-1)?.text).toContain("Reply with a number to apply");
    expect(body).toContain("- *1. Intern 01* — Kuda, Lagos, Nigeria");
    expect(body).toContain("- *12. Intern 02* — Kuda, Remote");
    expect(body).toContain("Deadline: 2026-11-20");
    expect(body).toContain("Remote");
    for (let n = 1; n <= 12; n += 1) expect(body).toContain(`https://jobs.example/intern-${n}`);
    const rank = store.latestSearch(USER)?.listings.find((item) => item.title === "Intern 12")?.rank;
    expect(rank).toBeGreaterThan(10);
    const chosen = await bot.handle(message({ id: "pick", text: String(rank) }), BOT);
    expect(tinyfish.inspected).toEqual([]);
    expect(chosen.map((reply) => reply.text).join("\n")).toContain("PDF");
    const carried = await bot.handle(message({ id: "nocv", text: "I don't have a CV" }), BOT);
    expect(tinyfish.inspected).toContain("https://jobs.example/intern-12");
    const carriedText = carried.map((reply) => reply.text).join("\n");
    expect(carriedText.toLowerCase()).toContain("email");
    expect(carriedText.toLowerCase()).not.toContain("send your cv");
  });

  it("fills a thin catalog from TinyFish and still filters a miss", async () => {
    const { bot, tinyfish } = setup();
    const missed = await bot.handle(message({ id: "s2", text: "!jobs type:internship country:fr" }), BOT);
    expect(tinyfish.searches).toHaveLength(1);
    expect(tinyfish.searches[0]?.query.toLowerCase()).toContain("internship");
    expect(tinyfish.searches[0]?.countryCode).toBe("FR");
    expect(missed[0]?.text.toLowerCase()).toContain("nothing in the catalog");
    const empty = setup({}, { catalog: false });
    const waiting = await empty.bot.handle(message({ id: "s3", text: "!jobs nurse" }), BOT);
    expect(empty.tinyfish.searches).toHaveLength(1);
    const body = waiting.map((reply) => reply.text).join("\n");
    expect(body).toContain("*1. Ward nurse*");
    expect(body).toContain("https://boards.greenhouse.io/acme/jobs/9");
    expect(body).toContain("Reply with a number to apply");
    expect(waiting.some((reply) => reply.previewUrl === "https://boards.greenhouse.io/acme/jobs/9")).toBe(true);
    expect(body.toLowerCase()).not.toContain("empty right now");
  });

  it("hides Indeed search pages for a Lagos frontend query and keeps a live posting", async () => {
    const { bot, store, tinyfish } = setup();
    store.upsertCatalog([
      toCatalogListing(
        posting({
          sourceId: "tinyfish:discovery",
          externalId: "indeed",
          title: "Internships for international students",
          organisation: "Indeed",
          url: "https://www.indeed.com/q-internships-for-international-students-jobs.html",
          locationText: "Remote",
          workplace: "remote",
          description: "Entry-level. Open to international applicants.",
        }),
        NOW,
      ),
    ]);
    tinyfish.hits = [
      {
        title: "Internships for international students",
        siteName: "Indeed",
        url: "https://www.indeed.com/q-internships-for-international-students-jobs.html",
        snippet: "search results",
      },
      {
        title: "React developer",
        siteName: "Greenhouse",
        url: "https://boards.greenhouse.io/acme/jobs/react",
        snippet: "Frontend React role in Lagos",
      },
    ];
    const replies = await bot.handle(message({ id: "fe", text: "!jobs Opportunities for frontend in Lagos" }), BOT);
    const body = replies.map((reply) => reply.text).join("\n");
    expect(tinyfish.searches.length).toBeGreaterThan(0);
    expect(body).toContain("https://boards.greenhouse.io/acme/jobs/react");
    expect(body).toContain("Lagos");
    expect(body).not.toContain("indeed.com");
    expect(body).not.toContain("Ward nurse");
  });

  it("does not start apply on an Indeed search page", async () => {
    const { bot, store, tinyfish } = setup();
    store.saveSearch({
      userJid: USER,
      role: "frontend",
      location: "Lagos",
      query: "frontend Lagos",
      createdAt: NOW,
      listings: [
        {
          title: "Internships for international students",
          siteName: "Indeed",
          url: "https://www.indeed.com/q-internships-for-international-students-jobs.html",
          snippet: "",
          place: "Remote",
        },
      ],
    });
    const replies = await bot.handle(message({ id: "bad", text: "!apply 1" }), BOT);
    expect(tinyfish.inspected).toEqual([]);
    expect(replies.map((reply) => reply.text).join(" ").toLowerCase()).toContain("isn't one job posting");
  });

  it("logs the TinyFish error body when inspect fails", async () => {
    const warnings: string[] = [];
    const { bot, tinyfish } = setup({}, { log: { info() {}, warn(message) { warnings.push(message); }, error() {} } });
    tinyfish.failInspect = new TinyFishError(
      'output_schema field "additionalProperties" is not supported',
      "INVALID_INPUT",
      400,
      '{"error":{"code":"INVALID_INPUT","message":"output_schema field \\"additionalProperties\\" is not supported","details":[{"path":["output_schema"],"message":"not supported"}]}}',
    );
    await bot.handle(message({ id: "s", text: "!jobs nurse in Lagos" }), BOT);
    const asked = await bot.handle(message({ id: "a", text: "!apply 1" }), BOT);
    expect(asked.map((reply) => reply.text).join(" ")).toContain("PDF");
    expect(tinyfish.inspected).toEqual([]);
    const replies = await bot.handle(message({ id: "nocv", text: "I don't have a CV" }), BOT);
    expect(replies.map((reply) => reply.text).join(" ")).toContain("INVALID_INPUT");
    expect(warnings.some((warning) => warning.includes("INVALID_INPUT") && warning.includes("additionalProperties"))).toBe(true);
  });

  it("refuses to save a profile in a group and does not echo the email", async () => {
    const { bot, store } = setup();
    const replies = await bot.handle(
      message({
        id: "p1",
        text: "!profile name: Ada Lovelace | email: ada@university.edu | phone: +2348012345678 | cv: https://example.com/ada.pdf | skills: python",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
      }),
      BOT,
    );
    expect(store.getProfile(USER)).toBeNull();
    const groupReply = replies.find((reply) => reply.jid === GROUP);
    const dm = replies.find((reply) => reply.jid === USER);
    expect(groupReply?.text).toContain("@15550002222 check your DM");
    expect(groupReply?.mentions).toEqual([USER]);
    expect(groupReply?.text).not.toContain("ada@university.edu");
    expect(dm?.text.toLowerCase()).toContain("private");
  });

  it("confirms an application in DM and will not submit from the group", async () => {
    const { bot, tinyfish, store } = setup();
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse in Lagos" }), BOT);
    const preview = await bot.handle(
      message({ id: "a1", text: "!apply 1", chatJid: GROUP, senderJid: USER, isGroup: true }),
      BOT,
    );
    const groupReply = preview.find((reply) => reply.jid === GROUP);
    const dm = preview.find((reply) => reply.jid === USER);
    expect(groupReply?.text).not.toContain("ada@university.edu");
    expect(dm?.text).toContain("ada@university.edu");
    expect(dm?.text).toContain("confirm");

    const blocked = await bot.handle(
      message({ id: "c-group", text: "!confirm", chatJid: GROUP, senderJid: USER, isGroup: true }),
      BOT,
    );
    expect(tinyfish.started).toHaveLength(0);
    expect(blocked.find((reply) => reply.jid === GROUP)?.text).toContain("@15550002222 check your DM");
    expect(blocked.find((reply) => reply.jid === USER)?.text.toLowerCase()).toContain("private");

    const confirmed = await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    expect(tinyfish.started).toHaveLength(1);
    expect(tinyfish.started[0]?.goal).toContain("ada@university.edu");
    expect(tinyfish.started[0]?.goal.toLowerCase()).toContain("submit");
    expect(tinyfish.started[0]?.goal).not.toContain("test-key");
    expect(confirmed[0]?.text).toContain("Submitting");
    expect(store.latestByStatus(USER, "running")?.runId).toBe("run-1");

    const again = await bot.handle(message({ id: "c2", text: "confirm" }), BOT);
    expect(tinyfish.started).toHaveLength(1);
    expect(again[0]?.text).toContain("Nothing is waiting");
  });

  it("moves status to a DM and reports the TinyFish result later", async () => {
    const { bot, tinyfish } = setup();
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "jobs nurse in Lagos" }), BOT);
    await bot.handle(message({ id: "a1", text: "apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    const status = await bot.handle(
      message({ id: "st", text: "!status", chatJid: GROUP, senderJid: USER, isGroup: true }),
      BOT,
    );
    expect(status.find((reply) => reply.jid === GROUP)?.text).not.toContain("https://");
    expect(status.find((reply) => reply.jid === USER)?.text).toContain("Ward nurse");

    tinyfish.snapshot = {
      runId: "run-1",
      status: "COMPLETED",
      result: { submitted: true, confirmation: "Application received", notes: "" },
    };
    const updates = await bot.refreshApplications();
    expect(updates[0]?.text).toContain("Application received");
    expect(updates[0]?.jid).toBe(USER);
  });

  it("cancels a running submission through TinyFish", async () => {
    const { bot, tinyfish } = setup();
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    const replies = await bot.handle(message({ id: "x1", text: "cancel" }), BOT);
    expect(tinyfish.cancelled).toEqual(["run-1"]);
    expect(replies[0]?.text).toContain("stop");
  });

  it("joins a group from a DM invite and respects the owner lock", async () => {
    const open = setup();
    const joined = await open.bot.handle(message({ id: "j1", text: "!join https://chat.whatsapp.com/AbCdEfGh12" }), BOT);
    expect(open.joined).toEqual(["AbCdEfGh12"]);
    expect(joined[0]?.text).toContain("Joined");

    const locked = setup({ ownerPhone: "15559999999" });
    const refused = await locked.bot.handle(message({ id: "j2", text: "!join https://chat.whatsapp.com/AbCdEfGh12" }), BOT);
    expect(locked.joined).toEqual([]);
    expect(refused[0]?.text).toContain("owner");
  });

  it("warns once when a student sends commands too quickly", async () => {
    const { bot } = setup({ commandsPerWindow: 1, commandWindowMs: 60_000 });
    const first = await bot.handle(message({ id: "h1", text: "!help" }), BOT);
    const second = await bot.handle(message({ id: "h2", text: "!results" }), BOT);
    const third = await bot.handle(message({ id: "h3", text: "!status" }), BOT);
    expect(first[0]?.text).toContain("kngfshr");
    expect(second[0]?.text.toLowerCase()).toContain("wait");
    expect(third).toEqual([]);
  });

  it("reads a CV in a private chat and does not download one sent in a group", async () => {
    const { bot, store, downloads } = setup();
    const saved = await bot.handle(
      message({
        id: "cv1",
        text: "Ada Lovelace",
        document: { fileName: "Ada CV.pdf", mimetype: "application/pdf" },
      }),
      BOT,
    );
    expect(downloads).toEqual(["cv1"]);
    expect(saved[0]?.text).toContain("Found:");
    expect(saved[0]?.text).toContain("ada@university.edu");
    expect(saved[0]?.text).toContain("Missing:");
    expect(saved[0]?.text).toContain("!profile phone:");
    expect(saved[0]?.text.toLowerCase()).toContain("confirm");
    const profile = store.getProfile(USER);
    expect(profile?.name).toBe("Ada Lovelace");
    expect(profile?.education).toBe("bsc");
    expect(profile?.field).toBe("Computer Science");
    expect(profile?.skills).toContain("python");
    expect(profile?.cvToken).toMatch(/^[a-f0-9]{32}$/);
    const corrected = await bot.handle(message({ id: "p2", text: "!profile field: nursing" }), BOT);
    expect(corrected[0]?.text.toLowerCase()).toContain("saved");
    expect(store.getProfile(USER)?.field).toBe("nursing");
    expect(store.getProfile(USER)?.cvToken).toBe(profile?.cvToken);

    const group = await bot.handle(
      message({
        id: "gcv",
        text: "",
        chatJid: GROUP,
        isGroup: true,
        document: { fileName: "ada@university.edu.pdf", mimetype: "application/pdf" },
      }),
      BOT,
    );
    expect(downloads).toEqual(["cv1"]);
    expect(group.find((reply) => reply.jid === GROUP)?.text).toContain("@15550002222 check your DM");
    expect(group.find((reply) => reply.jid === GROUP)?.text).not.toContain("ada@university.edu");
    expect(group.find((reply) => reply.jid === USER)?.text.toLowerCase()).toContain("private");
  });

  it("keeps an unreadable CV file and asks for the missing details", async () => {
    const { bot, store, tinyfish } = setup({}, { cvText: "??" });
    const replies = await bot.handle(
      message({
        id: "bad",
        text: "Ada Lovelace",
        document: { fileName: "scan.pdf", mimetype: "application/pdf" },
      }),
      BOT,
    );
    expect(replies[0]?.text.toLowerCase()).toContain("couldn't read");
    expect(store.getProfile(USER)?.name).toBe("Ada Lovelace");
    expect(store.getProfile(USER)?.cvToken).toMatch(/^[a-f0-9]{32}$/);
    expect(store.getProfile(USER)?.email).toBe("");
    await bot.handle(message({ id: "s", text: "!jobs nurse" }), BOT);
    const blocked = await bot.handle(message({ id: "a", text: "!apply 1" }), BOT);
    expect(blocked[0]?.text.toLowerCase()).toContain("email");
    expect(tinyfish.started).toHaveLength(0);
  });

  it("replaces the stored CV and deletes personal data only after confirm", async () => {
    const { bot, store, vault } = setup();
    await bot.handle(
      message({ id: "cv1", text: "Ada Lovelace", document: { fileName: "a.pdf", mimetype: "application/pdf" } }),
      BOT,
    );
    const first = store.getProfile(USER)?.cvToken ?? "";
    await bot.handle(
      message({ id: "cv2", text: "Ada Lovelace", document: { fileName: "b.pdf", mimetype: "application/pdf" } }),
      BOT,
    );
    const second = store.getProfile(USER)?.cvToken ?? "";
    expect(second).not.toBe(first);
    expect(vault.fileFor(first)).toBeNull();
    expect(vault.fileFor(second)?.path.endsWith(".pdf")).toBe(true);

    const warned = await bot.handle(message({ id: "d1", text: "!delete" }), BOT);
    expect(warned[0]?.text).toContain("confirm");
    expect(store.getProfile(USER)?.cvToken).toBe(second);
    await bot.handle(message({ id: "d2", text: "!delete confirm" }), BOT);
    expect(store.getProfile(USER)).toBeNull();
    expect(vault.fileFor(second)).toBeNull();
  });

  it("tells TinyFish to upload the hosted CV and to fall back to that link", async () => {
    const { bot, tinyfish } = setup({ cvPublicBase: "https://cv.example.com" });
    await bot.handle(
      message({ id: "cv1", text: "Ada Lovelace", document: { fileName: "Ada.pdf", mimetype: "application/pdf" } }),
      BOT,
    );
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    const preview = await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    expect(preview[0]?.text).toContain("upload");
    expect(tinyfish.started).toHaveLength(0);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    expect(tinyfish.started[0]?.goal).toContain("https://cv.example.com/cv/");
    expect(tinyfish.started[0]?.goal.toLowerCase()).toContain("upload");
    expect(tinyfish.started[0]?.goal.toLowerCase()).toContain("paste that same url");
  });

  it("reports a failed download and rejects a file that is not a PDF or DOCX", async () => {
    const failed = setup({}, { failDownload: true });
    const down = await failed.bot.handle(
      message({ id: "cv1", text: "Ada Lovelace", document: { fileName: "a.pdf", mimetype: "application/pdf" } }),
      BOT,
    );
    expect(down[0]?.text.toLowerCase()).toContain("download");
    expect(failed.store.getProfile(USER)).toBeNull();

    const { bot, downloads, store } = setup();
    const photo = await bot.handle(
      message({ id: "img", text: "Ada Lovelace", document: { fileName: "photo.png", mimetype: "image/png" } }),
      BOT,
    );
    expect(downloads).toEqual(["img"]);
    expect(photo[0]?.text).toContain("ada@university.edu");
    expect(store.getProfile(USER)?.cvFileName).toBe("photo.png");
    const oldDoc = await bot.handle(
      message({ id: "doc", text: "Ada Lovelace", document: { fileName: "Ada.doc", mimetype: "application/msword" } }),
      BOT,
    );
    expect(downloads).toEqual(["img"]);
    expect(oldDoc[0]?.text).toContain(".doc");
    expect(oldDoc[0]?.text).toContain("PDF");

    const huge = setup({ maxCvBytes: 1 });
    const big = await huge.bot.handle(
      message({ id: "big", text: "Ada Lovelace", document: { fileName: "a.pdf", mimetype: "application/pdf" } }),
      BOT,
    );
    expect(big[0]?.text).toContain("8 MB");
    expect(huge.store.getProfile(USER)).toBeNull();

    const sniffed = await bot.handle(
      message({ id: "bin", text: "", document: { fileName: "CV", mimetype: "application/octet-stream" } }),
      BOT,
    );
    expect(downloads).toContain("bin");
    expect(sniffed[0]?.text).toContain("ada@university.edu");
  });

  it("logs the CV download and the field names without the CV text", async () => {
    const lines: string[] = [];
    const { bot } = setup(
      {},
      {
        log: {
          info(message: string) {
            lines.push(message);
          },
          warn(message: string) {
            lines.push(message);
          },
          error(message: string) {
            lines.push(message);
          },
        },
      },
    );
    await bot.handle(
      message({ id: "cv", text: "Ada Lovelace", document: { fileName: "Ada.pdf", mimetype: "application/pdf" } }),
      BOT,
    );
    const blob = lines.join("\n");
    expect(blob).toMatch(/CV download bytes=\d+ kind=pdf/);
    expect(blob).toMatch(/CV fields found=name,email/);
    expect(blob).toMatch(/missing=/);
    expect(blob).not.toContain("ada@university.edu");
    expect(blob).not.toContain("Ada Lovelace");
  });

  it("asks for a CV once, remembers a file, and on skip asks only for the form fields", async () => {
    const { bot, tinyfish, store } = setup();
    await bot.handle(message({ id: "s", text: "!jobs nurse in Lagos" }), BOT);
    const asked = await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    expect(asked[0]?.text).toBe(
      "📎 Send your CV here (PDF, Word or a photo works). No CV? Just reply *skip* and I'll ask a few quick questions.",
    );
    expect(tinyfish.inspected).toEqual([]);

    const again = await bot.handle(message({ id: "a2", text: "!apply 1" }), BOT);
    expect(again.map((reply) => reply.text).join("\n")).not.toContain("Send your CV here");
    expect(tinyfish.inspected).toEqual(["https://apply.workable.com/j/nurse"]);

    const fresh = setup();
    await fresh.bot.handle(message({ id: "s2", text: "!jobs nurse in Lagos" }), BOT);
    await fresh.bot.handle(message({ id: "a3", text: "!apply 1" }), BOT);
    const skipped = await fresh.bot.handle(message({ id: "skip", text: "*skip*" }), BOT);
    const skippedText = skipped.map((reply) => reply.text).join("\n");
    expect(skippedText.toLowerCase()).toContain("email");
    expect(skippedText).not.toContain("Send your CV");
    expect(fresh.tinyfish.inspected).toEqual(["https://apply.workable.com/j/nurse"]);

    await bot.handle(
      message({ id: "pic", text: "Ada Lovelace", document: { fileName: "photo.png", mimetype: "image/png" } }),
      BOT,
    );
    expect(store.getProfile(USER)?.cvToken).toMatch(/^[a-f0-9]{32}$/);
    const remembered = await bot.handle(message({ id: "a4", text: "!apply 1" }), BOT);
    expect(remembered.map((reply) => reply.text).join("\n")).not.toContain("Send your CV here");
  });

  it("shows the model summary of a CV and keeps a correction", async () => {
    const { bot, store } = setup(
      {},
      {
        extractCv: async () => ({
          ...emptyCvFields(),
          name: "Ada Lovelace",
          email: "ada@university.edu",
          phone: "+2348012345678",
          skills: ["figma"],
          education: "bsc",
          field: "Design",
        }),
      },
    );
    const saved = await bot.handle(
      message({ id: "cv", text: "Ada Lovelace", document: { fileName: "Ada.pdf", mimetype: "application/pdf" } }),
      BOT,
    );
    expect(saved[0]?.text).toContain("figma");
    expect(saved[0]?.text).toContain("Design");
    expect(saved[0]?.text.toLowerCase()).toContain("correct");
    const fixed = await bot.handle(message({ id: "fix", text: "!profile field: nursing" }), BOT);
    expect(fixed[0]?.text.toLowerCase()).toContain("saved");
    expect(store.getProfile(USER)?.field).toBe("nursing");
    expect(store.getProfile(USER)?.skills).toContain("figma");
  });

  it("does not list the same job twice when a board and the ATS both have it", async () => {
    const { bot, store, tinyfish } = setup();
    tinyfish.hits = [];
    store.upsertCatalog([
      toCatalogListing(
        posting({
          sourceId: "board:jobberman",
          externalId: "board-nurse",
          title: "Ward  nurse",
          organisation: " Kuda ",
          url: "https://www.jobberman.com/listings/ward-nurse",
          locationText: "Lagos, Nigeria",
          description: "Entry-level ward nurse. Bachelor degree.",
          educationText: "BSc",
        }),
        NOW,
      ),
    ]);
    const replies = await bot.handle(message({ id: "dup", text: "!jobs nurse in Lagos" }), BOT);
    const pages = replies.filter((reply) => !reply.previewUrl).map((reply) => reply.text).join("\n");
    const keptWorkable = pages.includes("https://apply.workable.com/j/nurse");
    const keptBoard = pages.includes("jobberman.com");
    expect(keptWorkable !== keptBoard).toBe(true);
    expect(pages.match(/Ward nurse/g)).toHaveLength(1);
  });

  it("classifies a forwarded post in a DM and retries one failed application", async () => {
    const { bot, tinyfish, store } = setup(
      {},
      {
        decisions: {
          async classifyText() {
            return { real: true, type: "internship", risk: "legit", confidence: 0.91 };
          },
          async steerRun() {
            return { action: "retry", confidence: 0.95 };
          },
        },
      },
    );
    const forwarded = await bot.handle(
      message({
        id: "fwd",
        text: "Paid internship at City Hospital. Send your CV to the ward office this week.",
        forwarded: true,
      }),
      BOT,
    );
    expect(forwarded[0]?.text.toLowerCase()).toContain("internship");

    const group = await bot.handle(
      message({
        id: "gcheck",
        text: "!check Paid internship at City Hospital for nursing students",
        chatJid: GROUP,
        isGroup: true,
      }),
      BOT,
    );
    expect(group.find((reply) => reply.jid === GROUP)?.text).toContain("check your DM");
    expect(group.find((reply) => reply.jid === USER)?.text.toLowerCase()).toContain("private");

    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = { runId: "run-1", status: "FAILED", errorMessage: "Page timed out" };
    const updates = await bot.refreshApplications();
    expect(updates[0]?.text.toLowerCase()).toContain("once more");
    expect(tinyfish.started).toHaveLength(2);
    expect(store.latestByStatus(USER, "running")?.attempts).toBe(1);
  });

  it("fills a failed application with Steel and does not ask to confirm again", async () => {
    const filler = browserFiller();
    let steered = 0;
    const { bot, tinyfish, store } = setup(
      {},
      {
        browser: filler.browser,
        decisions: {
          async classifyText() {
            return { real: true, type: "job", risk: "legit", confidence: 0.9 };
          },
          async steerRun() {
            steered += 1;
            return { action: "retry", confidence: 0.9 };
          },
        },
      },
    );
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = { runId: "run-1", status: "FAILED", errorMessage: "Page timed out" };
    const updates = await bot.refreshApplications();
    expect(updates[0]?.text).toContain("already confirmed");
    expect(updates[0]?.text).toContain("Ward nurse");
    expect(tinyfish.started).toHaveLength(1);
    expect(tinyfish.cancelled).toEqual(["run-1"]);
    expect(steered).toBe(0);
    expect(store.latestByStatus(USER, "running")?.runId).toBe("st:browser-1");
    expect(filler.tasks[0]).toContain("ada@university.edu");
    expect(filler.tasks[0]).toContain("https://example.com/ada.pdf");
    expect(filler.tasks[0]?.toLowerCase()).toContain("submit");
  });

  it("hands a still-running TinyFish application to Steel after six minutes", async () => {
    let now = NOW;
    const filler = browserFiller();
    const { bot, tinyfish, store } = setup({}, { now: () => now, browser: filler.browser });
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = { runId: "run-1", status: "RUNNING" };
    now = NOW + 10 * 60_000;
    const updates = await bot.refreshApplications();
    expect(tinyfish.cancelled).toEqual(["run-1"]);
    expect(filler.tasks).toHaveLength(1);
    expect(updates[0]?.text).toContain("already confirmed");
    expect(store.latestByStatus(USER, "running")?.runId).toBe("st:browser-1");
  });

  it("keeps polling when the status request times out", async () => {
    let now = NOW;
    const filler = browserFiller();
    const { bot, tinyfish, store } = setup({}, { now: () => now, browser: filler.browser });
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.failGet = new TinyFishError("poll hung", "TIMEOUT", 0);
    now = NOW + 10 * 60_000;
    expect(await bot.refreshApplications()).toEqual([]);
    expect(filler.tasks).toEqual([]);
    expect(store.latestByStatus(USER, "running")?.runId).toBe("run-1");
  });

  it("uses Steel when the confirmed TinyFish start fails, including the public CV", async () => {
    const filler = browserFiller();
    const { bot, tinyfish, store, vault } = setup({ cvPublicBase: "https://cv.example.com" }, { browser: filler.browser });
    await saveProfile(bot);
    const stored = vault.save({
      previousToken: "",
      bytes: new Uint8Array([1, 2, 3, 4]),
      fileName: "Ada.pdf",
      kind: "pdf",
    });
    const profile = store.getProfile(USER);
    if (!profile) throw new Error("missing profile");
    store.saveProfile({
      ...profile,
      cvToken: stored.token,
      cvFileName: stored.fileName,
      cvMime: stored.mime,
      updatedAt: NOW,
    });
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    tinyfish.failStart = new TinyFishError("timed out", "TIMEOUT", 0, "", "run-started");
    const confirmed = await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    expect(confirmed[0]?.text).toContain("already confirmed");
    expect(confirmed[0]?.text).not.toContain("TinyFish");
    expect(tinyfish.cancelled).toEqual(["run-started"]);
    expect(store.latestByStatus(USER, "running")?.runId).toBe("st:browser-1");
    expect(filler.tasks[0]).toContain(`https://cv.example.com/cv/${stored.token}`);
    expect(filler.files[0]).toEqual({ bytes: 4, name: "Ada.pdf" });
  });

  it("shows a Steel result on !status", async () => {
    const filler = browserFiller();
    const { bot, tinyfish, store } = setup({}, { browser: filler.browser });
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = { runId: "run-1", status: "FAILED", errorMessage: "Page timed out" };
    await bot.refreshApplications();
    filler.setRun({
      runId: "browser-1",
      status: "COMPLETED",
      result: { submitted: true, confirmation: "Application received", notes: "", screenshot: "" },
    });
    const done = await bot.refreshApplications();
    expect(done[0]?.text).toContain("Application received");
    expect(store.latestByStatus(USER, "submitted")?.summary).toContain("Application received");
    const status = await bot.handle(message({ id: "st", text: "!status" }), BOT);
    expect(status[0]?.text).toContain("submitted");
    expect(status[0]?.text).toContain("Application received");
    expect(status[0]?.text).toContain("https://apply.workable.com/j/nurse");
  });

  it("stops at a captcha, sends the job link, and records that on !status", async () => {
    const filler = browserFiller({
      runId: "browser-1",
      status: "COMPLETED",
      result: { submitted: false, confirmation: "Please solve the captcha", notes: "" },
    });
    const { bot, tinyfish, store } = setup({}, { browser: filler.browser });
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = { runId: "run-1", status: "FAILED", errorMessage: "Page timed out" };
    await bot.refreshApplications();
    const updates = await bot.refreshApplications();
    expect(updates[0]?.text).toContain("https://apply.workable.com/j/nurse");
    expect(updates[0]?.text.toLowerCase()).toContain("captcha");
    const saved = store.listApplications(USER, 1)[0];
    expect(saved?.status).toBe("failed");
    expect(saved?.summary).toContain("https://apply.workable.com/j/nurse");
    const status = await bot.handle(message({ id: "st", text: "!status" }), BOT);
    expect(status[0]?.text).toContain("failed");
    expect(status[0]?.text).toContain("https://apply.workable.com/j/nurse");
  });

  it("sends the link when TinyFish stops at a login instead of filling again", async () => {
    const filler = browserFiller();
    const { bot, tinyfish, store } = setup({}, { browser: filler.browser });
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = {
      runId: "run-1",
      status: "COMPLETED",
      result: { submitted: false, confirmation: "", notes: "Login wall" },
    };
    const updates = await bot.refreshApplications();
    expect(filler.tasks).toEqual([]);
    expect(updates[0]?.text).toContain("https://apply.workable.com/j/nurse");
    expect(store.listApplications(USER, 1)[0]?.status).toBe("failed");
  });

  it("cancels a Steel submission without asking TinyFish", async () => {
    const filler = browserFiller();
    const { bot, tinyfish } = setup({}, { browser: filler.browser });
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = { runId: "run-1", status: "FAILED", errorMessage: "Page timed out" };
    await bot.refreshApplications();
    const replies = await bot.handle(message({ id: "x1", text: "cancel" }), BOT);
    expect(filler.cancelled).toEqual(["browser-1"]);
    expect(tinyfish.cancelled).toEqual(["run-1"]);
    expect(replies[0]?.text.toLowerCase()).toContain("stopped");
    expect(replies[0]?.text).not.toContain("TinyFish");
  });

  it("still retries TinyFish once when Steel cannot start", async () => {
    const filler = browserFiller();
    filler.browser.startApplication = async () => null;
    const { bot, tinyfish, store } = setup(
      {},
      {
        browser: filler.browser,
        decisions: {
          async classifyText() {
            return { real: true, type: "job", risk: "legit", confidence: 0.9 };
          },
          async steerRun() {
            return { action: "retry", confidence: 0.95 };
          },
        },
      },
    );
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = { runId: "run-1", status: "FAILED", errorMessage: "Page timed out" };
    const updates = await bot.refreshApplications();
    expect(updates[0]?.text.toLowerCase()).toContain("once more");
    expect(tinyfish.started).toHaveLength(2);
    expect(store.latestByStatus(USER, "running")?.attempts).toBe(1);
  });

  it("chats when the wording needs a model and keeps commands working without one", async () => {
    const seen: Array<{ text: string; language: string; audience: string }> = [];
    const { bot } = setup(
      {},
      {
        chat: {
          reply: async (_userJid, text, turn) => {
            seen.push({ text, language: turn.language, audience: turn.audience });
            return { text: "Two nursing roles in Lagos ✨", privateNotes: [] };
          },
        },
      },
    );
    const group = await bot.handle(message({ id: "g1", text: "!how far", chatJid: GROUP, senderJid: USER, isGroup: true }), BOT);
    expect(group[0]?.jid).toBe(GROUP);
    expect(group[0]?.text).toContain("I dey");
    expect(group[0]?.text).toContain("kngfshr");
    expect(group.map((reply) => reply.text).join("\n")).not.toContain("http");
    expect(seen).toEqual([]);

    const dm = await bot.handle(message({ id: "d1", text: "how far, I wan find nursing work" }), BOT);
    expect(dm.map((reply) => reply.text).join("\n")).toContain("https://apply.workable.com/j/nurse");
    expect(dm.map((reply) => reply.text).join("\n")).toContain("Reply with a number to apply");
    expect(dm.map((reply) => reply.text).join("\n")).not.toContain("nursing roles");
    expect(seen[0]?.language).toBe("pcm");
    expect(seen[0]?.text).toContain("nursing");

    const quiet = setup();
    const missed = await quiet.bot.handle(message({ id: "d2", text: "how far" }), BOT);
    expect(missed[0]?.text).toContain("I dey");
    expect(missed.map((reply) => reply.text).join("\n")).not.toContain("http");
    const searched = await quiet.bot.handle(message({ id: "d3", text: "nurse jobs in Lagos" }), BOT);
    expect(searched[0]?.text).toContain("Ward nurse");
    const status = await quiet.bot.handle(message({ id: "d4", text: "any update on my application" }), BOT);
    expect(status[0]?.text).toContain("don't have any applications");
    const french = await quiet.bot.handle(message({ id: "d5", text: "je cherche un stage" }), BOT);
    expect(french[0]?.text.toLowerCase()).toContain("lagos");
    expect(french.map((reply) => reply.text).join("\n")).not.toContain("http");

    const hello = await bot.handle(message({ id: "d6", text: "Hello" }), BOT);
    expect(hello[0]?.text).toContain("Hey");
    expect(hello.map((reply) => reply.text).join("\n")).not.toContain("http");
    expect(seen).toHaveLength(1);

    const moved = await quiet.bot.handle(
      message({ id: "g2", text: "!show my profile", chatJid: GROUP, senderJid: USER, isGroup: true }),
      BOT,
    );
    expect(moved.some((reply) => reply.jid === USER)).toBe(true);
    expect(moved.find((reply) => reply.jid === GROUP)?.text).toContain("check your DM");
  });

  it("answers a greeting locally when the decision router would label it as a search", async () => {
    const seen: string[] = [];
    let routed = 0;
    const { bot, tinyfish } = setup(
      {},
      {
        chat: {
          reply: async (_userJid, text) => {
            seen.push(text);
            return {
              text: "Two nursing roles",
              messages: ["• *1. Ward nurse*\nhttps://apply.workable.com/j/nurse"],
              privateNotes: [],
            };
          },
        },
        router: {
          async route() {
            routed += 1;
            return {
              intent: "search",
              confidence: 0.99,
              source: "decision",
              needsLlm: false,
              deleteConfirmed: false,
              submitConfirmed: false,
              applyRank: null,
              language: "en",
            };
          },
        },
      },
    );
    const replies = await bot.handle(message({ id: "hi", text: "Hello" }), BOT);
    expect(seen).toEqual([]);
    expect(routed).toBe(0);
    expect(tinyfish.searches).toEqual([]);
    expect(replies[0]?.text).toContain("kngfshr");
    expect(replies.map((reply) => reply.text).join("\n")).not.toContain("http");

    const searched = await bot.handle(message({ id: "job", text: "nurse jobs in Lagos" }), BOT);
    expect(searched[0]?.text).toContain("Ward nurse");
    expect(seen).toEqual([]);
  });

  it("gives a new user a short intro for hi and does not list jobs", async () => {
    const seen: string[] = [];
    const { bot, tinyfish, store } = setup(
      {},
      {
        chat: {
          reply: async (_userJid, text) => {
            seen.push(text);
            return {
              text: "Two nursing roles",
              messages: ["• *1. Ward nurse*\nhttps://apply.workable.com/j/nurse"],
              privateNotes: [],
            };
          },
        },
        router: {
          async route() {
            return {
              intent: "search",
              confidence: 0.99,
              source: "decision",
              needsLlm: false,
              deleteConfirmed: false,
              submitConfirmed: false,
              applyRank: null,
              language: "en",
            };
          },
        },
      },
    );
    store.saveSearch({
      userJid: "15550009999@s.whatsapp.net",
      role: "auditor",
      location: "Nairobi",
      query: "secret auditor",
      createdAt: NOW,
      listings: [{ title: "Secret auditor", siteName: "Other", url: "https://jobs.example/secret", snippet: "Nairobi" }],
    });
    const replies = await bot.handle(message({ id: "new-hi", text: "hi" }), BOT);
    const text = replies.map((reply) => reply.text).join("\n");
    expect(text).toContain("kngfshr");
    expect(text.toLowerCase()).toContain("internship");
    expect(text).not.toContain("http");
    expect(text).not.toContain("Ward nurse");
    expect(text).not.toContain("Secret auditor");
    expect(text).not.toContain("Nairobi");
    expect(seen).toEqual([]);
    expect(tinyfish.searches).toEqual([]);
  });

  it("answers how far without listings", async () => {
    const { bot, tinyfish } = setup(
      {},
      {
        chat: {
          reply: async () => ({
            text: "Two nursing roles",
            messages: ["https://apply.workable.com/j/nurse"],
            privateNotes: [],
          }),
        },
      },
    );
    const replies = await bot.handle(message({ id: "far", text: "how far" }), BOT);
    const text = replies.map((reply) => reply.text).join("\n");
    expect(text).toContain("I dey");
    expect(text).toContain("kngfshr");
    expect(text).not.toContain("http");
    expect(text).not.toContain("Ward nurse");
    expect(tinyfish.searches).toEqual([]);
  });

  it("searches when a new user asks for a frontend internship in Lagos", async () => {
    const { bot, tinyfish, store } = setup();
    store.upsertCatalog([
      toCatalogListing(
        posting({
          sourceId: "workable:kuda",
          externalId: "fe-1",
          title: "Frontend internship",
          organisation: "Kuda",
          url: "https://apply.workable.com/j/frontend",
          locationText: "Lagos, Nigeria",
          description: "Frontend internship for students. React.",
          employmentType: "internship",
          educationText: "BSc",
        }),
        NOW,
      ),
    ]);
    const replies = await bot.handle(message({ id: "fe", text: "frontend internship Lagos" }), BOT);
    const text = replies.map((reply) => reply.text).join("\n");
    expect(tinyfish.searches.some((search) => search.query.toLowerCase().includes("frontend"))).toBe(true);
    expect(text).toContain("https://apply.workable.com/j/frontend");
    expect(text).not.toContain("Ward nurse");
  });

  it("asks one question for a vague jobs request and does not list openings", async () => {
    const { bot, tinyfish } = setup();
    const replies = await bot.handle(message({ id: "any", text: "any jobs?" }), BOT);
    const text = replies.map((reply) => reply.text).join("\n");
    expect(text.toLowerCase()).toContain("frontend internship in lagos");
    expect(text).not.toContain("http");
    expect(text).not.toContain("Ward nurse");
    expect(tinyfish.searches).toEqual([]);
  });

  it("logs a chat failure and answers with a friendly line after the model errors", async () => {
    const warnings: string[] = [];
    const { bot } = setup(
      {},
      {
        log: {
          info() {},
          error() {},
          warn(message) {
            warnings.push(message);
          },
        },
        chat: {
          reply: async () => {
            throw new Error("The chat API returned HTTP 404. model not found");
          },
        },
      },
    );
    const replies = await bot.handle(message({ id: "fail", text: "can you tell me a bit about yourself" }), BOT);
    expect(replies[0]?.text).toContain("couldn't get a reply from the chat model");
    expect(replies[0]?.text).not.toContain("didn't catch");
    expect(warnings.join(" ")).toContain("HTTP 404");
    expect(warnings.join(" ")).toContain("model not found");
  });

  it("maps a help menu number to the matching action", async () => {
    const { bot } = setup();
    const help = await bot.handle(message({ id: "help1", text: "!help" }), BOT);
    expect(help[0]?.text).toContain("- *1. Jobs*");
    expect(help[0]?.text).toContain("- *2. Results*");
    const jobs = await bot.handle(message({ id: "help2", text: "1" }), BOT);
    expect(jobs[0]?.text).toContain("- *1. Jobs*");
    expect(jobs[0]?.prompt?.sections[0]?.choices[0]?.id).toBe("jobs type:job");
  });

  it("moves a sensitive group turn to a private chat without calling the chat model", async () => {
    const seen: string[] = [];
    const { bot } = setup(
      {},
      {
        chat: {
          reply: async (_userJid, text) => {
            seen.push(text);
            return { text: "should not send", privateNotes: ["ada@university.edu"] };
          },
        },
        router: {
          async route() {
            return {
              intent: "profile",
              confidence: 0.4,
              source: "decision",
              needsLlm: true,
              deleteConfirmed: false,
              submitConfirmed: false,
              applyRank: null,
              language: "en",
            };
          },
        },
      },
    );
    const replies = await bot.handle(
      message({ id: "g3", text: "!what should I study next", chatJid: GROUP, senderJid: USER, isGroup: true }),
      BOT,
    );
    expect(seen).toEqual([]);
    expect(replies.find((reply) => reply.jid === GROUP)?.text).toContain("check your DM");
    expect(replies.some((reply) => reply.jid === USER)).toBe(true);
    expect(replies.map((reply) => reply.text).join(" ")).not.toContain("ada@university.edu");
  });

  it("answers a group in arrival order, acks a wait, and drops a repeat from the same person", async () => {
    const other = "15550003333@s.whatsapp.net";
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const early: Reply[] = [];
    const order: string[] = [];
    const { bot } = setup(
      { groupAckAfterMs: 0 },
      {
        sleep: async () => {},
        deliverNow: (replies) => {
          early.push(...replies);
        },
        chat: {
          reply: async (userJid) => {
            order.push(userJid);
            if (userJid === USER) await held;
            return { text: "Two nursing roles in Lagos", privateNotes: [] };
          },
        },
      },
    );
    const first = bot.handle(
      message({ id: "q1", text: "!can you tell me a bit about yourself", chatJid: GROUP, senderJid: USER, isGroup: true }),
      BOT,
    );
    const second = bot.handle(
      message({ id: "q2", text: "!can you tell me a bit about yourself", chatJid: GROUP, senderJid: other, isGroup: true }),
      BOT,
    );
    const repeat = await bot.handle(
      message({ id: "q3", text: "!can you tell me a bit about yourself", chatJid: GROUP, senderJid: other, isGroup: true }),
      BOT,
    );
    const dm = await bot.handle(message({ id: "q4", text: "!help" }), BOT);
    await flush();
    expect(repeat).toEqual([]);
    expect(dm[0]?.text).toContain("kngfshr");
    expect(dm[0]?.mentions).toBeUndefined();
    expect(dm[0]?.quote).toBeUndefined();
    expect(order).toEqual([USER]);
    expect(early).toHaveLength(1);
    expect(early[0]?.text).toContain("@15550003333 got you, you're #2 in line");
    expect(early[0]?.mentions).toEqual([other]);
    expect(early[0]?.quote).toMatchObject({ id: "q2", senderJid: other });

    release();
    const [firstReplies, secondReplies] = await Promise.all([first, second]);
    expect(order).toEqual([USER, other]);
    expect(firstReplies[0]?.text).toContain("@15550002222");
    expect(firstReplies[0]?.text).toContain("nursing roles");
    expect(firstReplies[0]?.quote).toMatchObject({ id: "q1", senderJid: USER });
    expect(secondReplies[0]?.text).toContain("@15550003333");
    expect(secondReplies[0]?.quote).toMatchObject({ id: "q2" });
  });

  it("keeps a slow-down in the group line and drops a silenced command before the queue", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const early: Reply[] = [];
    const { bot } = setup(
      { groupAckAfterMs: 0, commandsPerWindow: 1, commandWindowMs: 60_000 },
      {
        sleep: async () => {},
        deliverNow: (replies) => {
          early.push(...replies);
        },
        chat: {
          reply: async () => {
            await held;
            return { text: "Two nursing roles in Lagos", privateNotes: [] };
          },
        },
      },
    );
    const first = bot.handle(
      message({ id: "w1", text: "!can you tell me a bit about yourself", chatJid: GROUP, senderJid: USER, isGroup: true }),
      BOT,
    );
    const warned = bot.handle(message({ id: "w2", text: "!help", chatJid: GROUP, senderJid: USER, isGroup: true }), BOT);
    const silent = await bot.handle(message({ id: "w3", text: "!results", chatJid: GROUP, senderJid: USER, isGroup: true }), BOT);
    await flush();
    expect(silent).toEqual([]);
    expect(early.map((reply) => reply.text).join(" ")).toContain("got you, you're #2 in line");
    release();
    const [firstReplies, warnedReplies] = await Promise.all([first, warned]);
    expect(firstReplies[0]?.text).toContain("nursing roles");
    expect(warnedReplies[0]?.text.toLowerCase()).toContain("wait");
    expect(warnedReplies[0]?.mentions).toEqual([USER]);
  });

  it("answers a reply to the bot and ignores a reply to someone else", async () => {
    const { bot } = setup();
    const answered = await bot.handle(
      message({
        id: "r1",
        text: "jobs nurse",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        replyTo: { id: "bot-msg", senderJid: "15550001111@s.whatsapp.net" },
      }),
      BOT,
    );
    expect(answered[0]?.text).toContain("Ward nurse");
    expect(answered[0]?.mentions).toEqual([USER]);
    expect(answered[0]?.quote).toMatchObject({ id: "r1", preview: "jobs nurse" });

    const ignored = await bot.handle(
      message({
        id: "r2",
        text: "jobs nurse",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        replyTo: { id: "student-msg", senderJid: "15550009999@s.whatsapp.net" },
      }),
      BOT,
    );
    expect(ignored).toEqual([]);
  });

  it("maps a numbered reply and a button id onto confirm and cancel", async () => {
    const { bot, tinyfish } = setup();
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse in Lagos", chatJid: GROUP, senderJid: USER, isGroup: true }), BOT);
    const picked = await bot.handle(message({ id: "n1", text: "1", chatJid: GROUP, senderJid: USER, isGroup: true }), BOT);
    const preview = picked.find((reply) => reply.jid === USER);
    expect(picked.find((reply) => reply.jid === GROUP)?.text).toContain("@15550002222 check your DM");
    expect(preview?.text).toContain("- *1. Confirm*");
    expect(preview?.text).toContain("- *2. Cancel*");
    expect(preview?.prompt?.kind).toBe("buttons");
    expect(preview?.prompt?.sections[0]?.choices.map((choice) => choice.id)).toEqual(["confirm", "cancel"]);

    const cancelled = await bot.handle(message({ id: "n2", text: "2" }), BOT);
    expect(tinyfish.started).toHaveLength(0);
    expect(cancelled[0]?.text).toContain("Cancelled");

    await bot.handle(message({ id: "s2", text: "!jobs nurse in Lagos" }), BOT);
    await bot.handle(message({ id: "a2", text: "!apply 1" }), BOT);
    const confirmed = await bot.handle(message({ id: "n3", text: "1" }), BOT);
    expect(tinyfish.started).toHaveLength(1);
    expect(confirmed[0]?.text).toContain("Submitting");

    const kept = await bot.handle(message({ id: "d1", text: "!delete" }), BOT);
    expect(kept[0]?.prompt?.sections[0]?.choices.map((choice) => choice.label)).toEqual(["Yes", "No"]);
    const no = await bot.handle(message({ id: "d2", text: "No" }), BOT);
    expect(no[0]?.text).toContain("Nothing was deleted");
  });

  it("offers a filter menu when a search has no role", async () => {
    const { bot } = setup();
    const replies = await bot.handle(message({ id: "f1", text: "!jobs", chatJid: GROUP, senderJid: USER, isGroup: true }), BOT);
    expect(replies[0]?.text).toContain("- *1. Jobs*");
    expect(replies[0]?.prompt?.allowPoll).toBe(true);
    expect(replies[0]?.mentions).toEqual([USER]);
    const internships = await bot.handle(message({ id: "f2", text: "Internships", chatJid: GROUP, senderJid: USER, isGroup: true }), BOT);
    expect(internships[0]?.text.toLowerCase()).toContain("nothing in the catalog");
  });

  it("opens a job link into an application and asks only for missing fields", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const early: Reply[] = [];
    const { bot, tinyfish, store } = setup(
      {},
      {
        deliverNow: (replies) => {
          early.push(...replies);
        },
      },
    );
    tinyfish.form.fields = [
      { key: "name", label: "name" },
      { key: "email", label: "email" },
      { key: "school", label: "school" },
      { key: "cv", label: "CV" },
    ];
    tinyfish.form.eligibility = "10 years of experience required. Not open to students.";
    const askedCv = await bot.handle(message({ id: "link1", text: "apply to this https://jobs.example/data-intern" }), BOT);
    expect(tinyfish.inspected).toEqual([]);
    expect(askedCv[0]?.text).toContain("PDF");
    tinyfish.inspectWait = held;
    const pending = bot.handle(message({ id: "nocv", text: "I don't have a CV" }), BOT);
    await flush();
    await flush();
    await flush();
    expect(tinyfish.inspected).toEqual(["https://jobs.example/data-intern"]);
    expect(early).toEqual([]);
    release();
    const asked = await pending;
    expect(asked[0]?.text).toContain("still need");
    expect(asked[0]?.text).toContain("school");
    expect(asked[0]?.text).not.toContain("1. Confirm");
    expect(asked[0]?.prompt).toBeUndefined();
    expect(store.latestSearch(USER)?.listings[0]?.url).toContain("jobs.example");

    const filled = await bot.handle(
      message({
        id: "fields",
        text: "name: Ada Lovelace | email: ada@university.edu | school: Unilag | cv: https://example.com/ada.pdf",
      }),
      BOT,
    );
    expect(filled[0]?.text).toContain("- *1. Confirm*");
    expect(filled[0]?.text).toContain("Unilag");
    expect(store.getProfile(USER)?.school).toBe("Unilag");
    expect(tinyfish.started).toHaveLength(0);

    const again = await bot.handle(message({ id: "link-again", text: "https://jobs.example/data-intern" }), BOT);
    expect(again[0]?.text).not.toContain("still need");
    expect(again[0]?.text).toContain("yes");

    const quiet = await bot.handle(
      message({
        id: "link2",
        text: "https://jobs.example/other",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
      }),
      BOT,
    );
    expect(quiet).toEqual([]);

    const mentioned = await bot.handle(
      message({
        id: "link3",
        text: "@15550001111 https://jobs.example/group-role",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        mentionedJids: ["15550001111@s.whatsapp.net"],
      }),
      BOT,
    );
    expect(mentioned.find((reply) => reply.jid === USER)?.text).toContain("yes");
    expect(mentioned.find((reply) => reply.jid === GROUP)?.text).toContain("check your DM");
    expect(tinyfish.inspected).toContain("https://jobs.example/group-role");
  });

  it("opens a job page from JSON-LD without TinyFish", async () => {
    const calls: string[] = [];
    const { bot, tinyfish } = setup(
      {},
      {
        fetchImpl: async (url, init) => {
          calls.push(String(url));
          expect(new Headers(init?.headers).get("User-Agent")).toContain("kngfshr");
          return new Response(
            `<script type="application/ld+json">${JSON.stringify({
              "@type": "JobPosting",
              title: "Data intern",
              hiringOrganization: { name: "Kuda" },
              description: "Excel. Open to OND and BSc students in EMEA.",
              jobLocation: { address: { addressLocality: "Lagos", addressCountry: "Nigeria" } },
            })}</script>`,
            { status: 200, headers: { "content-type": "text/html" } },
          );
        },
      },
    );
    await saveProfile(bot);
    const replies = await bot.handle(message({ id: "fast-link", text: "https://jobs.example/data-intern" }), BOT);
    expect(calls).toEqual(["https://jobs.example/data-intern"]);
    expect(tinyfish.inspected).toEqual([]);
    expect(replies.map((reply) => reply.text).join("\n")).toContain("Data intern");
  });

  it("keeps typing, says it is still reading, and finishes when the page comes back", async () => {
    const early: Reply[] = [];
    const presenceLog: string[] = [];
    const presence = new PresenceController({
      readReceipts: false,
      typingIndicator: true,
      markRead: async () => {},
      update: async (_jid, kind) => {
        presenceLog.push(kind);
      },
      schedule: () => ({ cancel() {} }),
    });
    const { bot, tinyfish, store } = setup(
      {},
      {
        deliverNow: (replies) => {
          early.push(...replies);
        },
        presence,
      },
    );
    tinyfish.onInspect = async (hooks) => {
      presenceLog.push("inspect");
      await hooks?.onStillReading?.({
        runId: "run-9",
        status: "TIMEOUT",
        partial: { title: "Ward nurse", company: "Kuda" },
      });
      presenceLog.push("after-note");
    };
    await saveProfile(bot);
    presenceLog.length = 0;
    const replies = await bot.handle(message({ id: "slow-link", text: "https://jobs.example/data-intern" }), BOT);
    const note = early.map((reply) => reply.text).join("\n");
    expect(note).toContain("don't need to send the link again");
    expect(note).toContain("Ward nurse at Kuda");
    expect(note).not.toContain("Nothing was saved");
    expect(note).not.toContain("Send the link again");
    expect(replies.map((reply) => reply.text).join("\n")).toContain("Data intern");
    expect(store.latestSearch(USER)?.listings[0]?.title).toBe("Data intern");
    expect(presenceLog[0]).toBe("composing");
    expect(presenceLog.indexOf("after-note")).toBeGreaterThan(presenceLog.indexOf("inspect"));
    expect(presenceLog.indexOf("paused")).toBeGreaterThan(presenceLog.indexOf("after-note"));
  });

  it("saves a partial page and says what to do when the read still does not finish", async () => {
    const early: Reply[] = [];
    const { bot, tinyfish, store } = setup(
      {},
      {
        deliverNow: (replies) => {
          early.push(...replies);
        },
      },
    );
    tinyfish.onInspect = async (hooks) => {
      await hooks?.onStillReading?.({
        runId: "run-9",
        status: "TIMEOUT",
        partial: { title: "Ward nurse", company: "Kuda" },
      });
    };
    tinyfish.failInspect = new TinyFishError("The job page took too long to open", "TIMEOUT", 0, "still running", "run-9", {
      title: "Ward nurse",
      company: "Kuda",
    });
    await saveProfile(bot);
    const replies = await bot.handle(message({ id: "gave-up", text: "https://jobs.example/data-intern" }), BOT);
    const spoken = [...early, ...replies].map((reply) => reply.text).join("\n");
    expect(spoken).toContain("don't need to send the link again");
    expect(spoken).toContain("apply on the company site");
    expect(spoken).toContain("https://jobs.example/data-intern");
    expect(spoken).toContain("Ward nurse");
    expect(spoken).not.toContain("Nothing was saved");
    expect(spoken).not.toContain("Send the link again");
    expect(store.latestSearch(USER)?.listings[0]?.title).toBe("Ward nurse");
  });

  it("does not pin a confirm menu on a normal chat reply", async () => {
    const { bot, store } = setup(
      {},
      {
        chat: {
          reply: async () => {
            const search = store.latestSearch(USER);
            const listingId = search?.listings[0]?.id ?? "";
            store.createPendingApplication({
              userJid: USER,
              listingId,
              now: NOW,
              expiresAt: NOW + 60_000,
            });
            return {
              text: "Tell me the city and I'll look.",
              privateNotes: ["Ward nurse at Kuda.\n\nReply confirm to submit. Nothing has been sent."],
            };
          },
        },
        router: {
          async route() {
            return {
              intent: "apply",
              confidence: 0.9,
              source: "decision",
              needsLlm: true,
              deleteConfirmed: false,
              submitConfirmed: false,
              applyRank: null,
              language: "en",
            };
          },
        },
      },
    );
    await bot.handle(message({ id: "job", text: "!jobs nurse in Lagos" }), BOT);
    const replies = await bot.handle(message({ id: "chat", text: "I might apply later" }), BOT);
    const spoken = replies.find((reply) => reply.text.includes("Tell me the city"));
    const preview = replies.find((reply) => reply.text.includes("Reply confirm"));
    expect(spoken?.text).not.toContain("1. Confirm");
    expect(spoken?.prompt).toBeUndefined();
    expect(preview?.text).toContain("- *1. Confirm*");
    expect(preview?.text).toContain("- *2. Cancel*");
    expect(preview?.prompt?.sections[0]?.choices.map((choice) => choice.id)).toEqual(["confirm", "cancel"]);
  });

  it("marks an answered message read and types only for the group item in progress", async () => {
    const reads: string[] = [];
    const updates: string[] = [];
    const presence = new PresenceController({
      readReceipts: true,
      typingIndicator: true,
      markRead: async (message) => {
        reads.push(message.id);
      },
      update: async (jid, kind) => {
        updates.push(`${kind}:${jid}`);
      },
      schedule: () => ({ cancel() {} }),
    });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const other = "15550003333@s.whatsapp.net";
    const { bot } = setup(
      { groupAckAfterMs: 0 },
      {
        sleep: async () => {},
        presence,
        chat: {
          reply: async (userJid) => {
            if (userJid === USER) await held;
            return { text: "Two nursing roles", privateNotes: [] };
          },
        },
      },
    );
    const ignored = await bot.handle(message({ id: "chat", text: "jobs nurse", chatJid: GROUP, senderJid: USER, isGroup: true }), BOT);
    expect(ignored).toEqual([]);
    expect(reads).toEqual([]);
    expect(updates).toEqual([]);

    const first = bot.handle(message({ id: "q1", text: "!how far", chatJid: GROUP, senderJid: USER, isGroup: true }), BOT);
    await flush();
    const second = bot.handle(message({ id: "q2", text: "!how far", chatJid: GROUP, senderJid: other, isGroup: true }), BOT);
    await flush();
    expect(reads).toEqual(["q1", "q2"]);
    expect(updates).toEqual([`composing:${GROUP}`]);
    release();
    await Promise.all([first, second]);
    expect(updates).toEqual([`composing:${GROUP}`, `paused:${GROUP}`, `composing:${GROUP}`, `paused:${GROUP}`]);
  });

  it("refreshes composing during a search and sends one searching note", async () => {
    const updates: string[] = [];
    const presenceRefresh: { run: (() => void) | null; ms: number } = { run: null, ms: 0 };
    const presence = new PresenceController({
      readReceipts: true,
      typingIndicator: true,
      markRead: async () => {},
      update: async (jid, kind) => {
        updates.push(`${kind}:${jid}`);
      },
      schedule: (ms, run) => {
        presenceRefresh.ms = ms;
        presenceRefresh.run = run;
        return {
          cancel() {
            presenceRefresh.run = null;
          },
        };
      },
    });
    const early: string[] = [];
    let searchRelease: () => void = () => {};
    const searchHeld = new Promise<void>((resolve) => {
      searchRelease = resolve;
    });
    const { bot, tinyfish } = setup(
      {},
      {
        presence,
        deliverNow: (replies) => {
          early.push(...replies.map((reply) => reply.text));
        },
      },
    );
    const search = tinyfish.search.bind(tinyfish);
    tinyfish.search = async (request) => {
      await searchHeld;
      return search(request);
    };
    const pending = bot.handle(
      message({ id: "s", text: "!jobs nurse in Lagos", chatJid: GROUP, senderJid: USER, isGroup: true }),
      BOT,
    );
    await flush();
    await flush();
    await flush();
    expect(presenceRefresh.ms).toBe(8_000);
    expect(updates).toEqual([`composing:${GROUP}`]);
    presenceRefresh.run?.();
    expect(updates.filter((update) => update === `composing:${GROUP}`).length).toBeGreaterThan(1);
    expect(early).toEqual([]);
    searchRelease();
    const replies = await pending;
    expect(replies.some((reply) => reply.text.includes("Ward nurse"))).toBe(true);
    expect(updates.at(-1)).toBe(`paused:${GROUP}`);
  });

  it("keeps typing until a TinyFish apply run finishes and sends no progress line", async () => {
    const updates: string[] = [];
    const presence = new PresenceController({
      readReceipts: false,
      typingIndicator: true,
      markRead: async () => {},
      update: async (jid, kind) => {
        updates.push(`${kind}:${jid}`);
      },
      schedule: () => ({ cancel() {} }),
    });
    const early: string[] = [];
    const { bot, tinyfish } = setup(
      {},
      {
        presence,
        deliverNow: (replies) => {
          early.push(...replies.map((reply) => reply.text));
        },
      },
    );
    await saveProfile(bot);
    await bot.handle(message({ id: "s", text: "!jobs nurse in Lagos" }), BOT);
    await bot.handle(message({ id: "a", text: "!apply 1" }), BOT);
    updates.length = 0;
    early.length = 0;
    const confirmed = await bot.handle(message({ id: "c", text: "confirm" }), BOT);
    expect(confirmed[0]?.text).toContain("Submitting");
    expect(updates[0]).toBe(`composing:${USER}`);
    expect(updates.at(-1)).not.toBe(`paused:${USER}`);
    expect(early).toEqual([]);
    tinyfish.snapshot = {
      runId: "run-1",
      status: "COMPLETED",
      result: { submitted: true, confirmation: "Application received", notes: "" },
    };
    const done = await bot.refreshApplications();
    expect(done[0]?.text).toContain("Application received");
    expect(updates.at(-1)).toBe(`paused:${USER}`);
  });

  it("does not mark an unaddressed group CV as read", async () => {
    const reads: string[] = [];
    const presence = new PresenceController({
      readReceipts: true,
      typingIndicator: true,
      markRead: async (message) => {
        reads.push(message.id);
      },
      update: async () => {},
      schedule: () => ({ cancel() {} }),
    });
    const { bot, downloads } = setup({}, { presence });
    const group = await bot.handle(
      message({
        id: "doc-group",
        text: "",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        document: { fileName: "Ada.pdf", mimetype: "application/pdf" },
      }),
      BOT,
    );
    expect(group.find((reply) => reply.jid === GROUP)?.text).toContain("check your DM");
    expect(downloads).toEqual([]);
    expect(reads).toEqual([]);

    await bot.handle(
      message({
        id: "doc-dm",
        text: "Ada Lovelace",
        document: { fileName: "Ada.pdf", mimetype: "application/pdf" },
      }),
      BOT,
    );
    expect(reads).toEqual(["doc-dm"]);
  });

  it("runs every command in a DM and when the bot is mentioned in a group", async () => {
    const { bot, tinyfish } = setup();
    const help = await bot.handle(message({ id: "h", text: "!HELP" }), BOT);
    for (const name of ["help", "jobs", "filters", "results", "apply", "submit", "profile", "cv", "status", "cancel", "delete"]) {
      expect(help[0]?.text).toContain(name);
    }
    expect(help[0]?.reaction?.emoji).toBeUndefined();

    const jobs = await bot.handle(message({ id: "j", text: "!  jobs   nurse   in   Lagos" }), BOT);
    expect(jobs[0]?.text.toLowerCase()).toContain("nurse");
    expect(jobs[0]?.reaction?.emoji).toBe("👀");

    const mentioned = await bot.handle(
      message({
        id: "gj",
        text: "@15550001111 !JOBS nurse",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        mentionedJids: ["15550001111@s.whatsapp.net"],
      }),
      BOT,
    );
    expect(mentioned[0]?.text.toLowerCase()).toContain("nurse");

    const filters = await bot.handle(message({ id: "f", text: "FILTERS country:ng remote" }), BOT);
    expect(filters[0]?.text.toLowerCase()).toContain("remote");

    const results = await bot.handle(message({ id: "r", text: "!results" }), BOT);
    expect(results[0]?.text).toContain("1. ");

    const picked = await bot.handle(message({ id: "n", text: "1" }), BOT);
    expect(picked[0]?.text).toContain("PDF");
    expect(tinyfish.inspected).toEqual([]);

    const status = await bot.handle(message({ id: "st", text: "!status" }), BOT);
    expect(status.some((reply) => reply.jid === USER)).toBe(true);
    const cv = await bot.handle(message({ id: "cv", text: "!cv" }), BOT);
    expect(cv[0]?.text.toLowerCase()).toContain("pdf");
    const profile = await bot.handle(message({ id: "p", text: "!profile" }), BOT);
    expect(profile[0]?.text.toLowerCase()).toContain("profile");
    const cancel = await bot.handle(message({ id: "x", text: "!cancel" }), BOT);
    expect(cancel[0]?.text.toLowerCase()).toContain("cancel");

    const groupResults = await bot.handle(
      message({
        id: "gr",
        text: "@15550001111 !results",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        mentionedJids: ["15550001111@s.whatsapp.net"],
      }),
      BOT,
    );
    expect(groupResults[0]?.text).toContain("1. ");
    const numbered = await bot.handle(
      message({
        id: "gn",
        text: "@15550001111 1",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        mentionedJids: ["15550001111@s.whatsapp.net"],
      }),
      BOT,
    );
    expect(numbered.some((reply) => reply.text.includes("Send your CV here"))).toBe(false);
    expect(tinyfish.inspected).toEqual(["https://apply.workable.com/j/nurse"]);

    const thanks = await bot.handle(message({ id: "ty", text: "thanks" }), BOT);
    expect(thanks[0]?.reaction?.emoji).toBe("❤️");
  });

  it("answers a phone-jid mention, an lid mention, and a quote of the bot", async () => {
    const reads: string[] = [];
    const presence = new PresenceController({
      readReceipts: true,
      typingIndicator: false,
      markRead: async (message) => {
        reads.push(message.id);
      },
      update: async () => {},
      schedule: () => ({ cancel() {} }),
    });
    const { bot, store } = setup(
      {},
      {
        presence,
        chat: {
          reply: async () => ({ text: "How far, I'm here", privateNotes: [] }),
        },
      },
    );
    await saveProfile(bot);
    const lid = "999888777@lid";
    const withLid = [...BOT, lid];

    const byJid = await bot.handle(
      message({
        id: "mj",
        text: "can you tell me a bit about yourself",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        mentionedJids: ["15550001111@s.whatsapp.net"],
      }),
      BOT,
    );
    expect(byJid[0]?.text).toContain("How far");
    expect(byJid[0]?.text).toContain("@15550002222");
    expect(byJid[0]?.mentions).toEqual([USER]);
    expect(byJid[0]?.quote).toMatchObject({ id: "mj", senderJid: USER });

    const byLid = await bot.handle(
      message({
        id: "ml",
        text: "can you tell me a bit about yourself",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        mentionedJids: [lid],
      }),
      withLid,
    );
    expect(byLid[0]?.text).toContain("How far");
    expect(byLid[0]?.mentions).toEqual([USER]);
    expect(byLid[0]?.quote).toMatchObject({ id: "ml" });

    const quotedLid = await bot.handle(
      message({
        id: "qr-lid",
        text: "can you tell me a bit about yourself",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        replyTo: { id: "old-bot", senderJid: lid },
      }),
      withLid,
    );
    expect(quotedLid[0]?.text).toContain("How far");
    expect(quotedLid[0]?.quote).toMatchObject({ id: "qr-lid", preview: "can you tell me a bit about yourself" });

    bot.rememberSent("sent-9");
    const quotedStanza = await bot.handle(
      message({
        id: "qr-id",
        text: "jobs nurse",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        replyTo: { id: "sent-9", senderJid: "" },
      }),
      BOT,
    );
    expect(quotedStanza[0]?.text).toContain("*1. Ward nurse*");
    expect(quotedStanza[0]?.mentions).toEqual([USER]);
    expect(quotedStanza[0]?.quote).toMatchObject({ id: "qr-id" });

    const profile = await bot.handle(
      message({
        id: "gp",
        text: "profile",
        chatJid: GROUP,
        senderJid: USER,
        isGroup: true,
        mentionedJids: [lid],
      }),
      withLid,
    );
    expect(profile.find((reply) => reply.jid === GROUP)?.text).toContain("check your DM");
    expect(profile.find((reply) => reply.jid === GROUP)?.text).not.toContain("ada@university.edu");
    expect(profile.find((reply) => reply.jid === USER)?.text).toContain("ada@university.edu");

    const chatter = await bot.handle(
      message({ id: "noise", text: "jobs nurse", chatJid: GROUP, senderJid: USER, isGroup: true }),
      withLid,
    );
    expect(chatter).toEqual([]);
    expect(reads).not.toContain("noise");
    expect(reads).toEqual(expect.arrayContaining(["mj", "ml", "qr-lid", "qr-id", "gp"]));
    expect(store.getProfile(USER)?.email).toBe("ada@university.edu");
  });

  it("reads a CV with the chat model, waits for ok, then submits and keeps another number separate", async () => {
    const other = "15550003333@s.whatsapp.net";
    const { bot, tinyfish, store } = setup(
      { cvPublicBase: "https://cv.example.com" },
      {
        extractCv: async () => ({
          name: "Ada Lovelace",
          email: "ada@university.edu",
          phone: "+2348012345678",
          education: "bsc",
          field: "Computer Science",
          skills: ["python"],
          experience: "Intern, City Hospital",
          school: "University of Lagos",
          city: "Lagos",
          graduationYear: 2026,
          links: ["https://linkedin.com/in/ada", "https://github.com/ada"],
        }),
      },
    );
    await bot.handle(message({ id: "s", text: "!jobs nurse in Lagos" }), BOT);
    const asked = await bot.handle(message({ id: "a", text: "!apply 1" }), BOT);
    expect(tinyfish.inspected).toEqual([]);
    expect(asked[0]?.text).toContain("PDF");
    const saved = await bot.handle(
      message({ id: "cv", text: "Ada Lovelace", document: { fileName: "Ada.pdf", mimetype: "application/pdf" } }),
      BOT,
    );
    const summary = saved.map((reply) => reply.text).join("\n");
    expect(summary).toContain("University of Lagos");
    expect(summary).toContain("https://linkedin.com/in/ada");
    expect(summary.toLowerCase()).toContain("reply ok");
    expect(tinyfish.inspected).toEqual([]);
    expect(store.getProfile(USER)?.school).toBe("University of Lagos");
    expect(store.getProfile(USER)?.links).toContain("https://github.com/ada");
    const corrected = await bot.handle(message({ id: "fix", text: "!profile city: Abuja" }), BOT);
    expect(corrected[0]?.text).toContain("Saved");
    expect(corrected[0]?.text.toLowerCase()).toContain("reply ok");
    expect(store.getProfile(USER)?.city).toBe("Abuja");
    expect(tinyfish.started).toHaveLength(0);
    const preview = await bot.handle(message({ id: "go", text: "ok" }), BOT);
    expect(tinyfish.inspected.length).toBeGreaterThan(0);
    expect(preview.map((reply) => reply.text).join("\n").toLowerCase()).toContain("yes");
    expect(tinyfish.started).toHaveLength(0);
    const submitted = await bot.handle(message({ id: "yes", text: "yes" }), BOT);
    expect(submitted[0]?.text).toContain("Submitting");
    expect(tinyfish.started[0]?.goal).toContain("CV upload field");
    expect(tinyfish.started[0]?.goal).toContain("https://cv.example.com/cv/");
    const status = await bot.handle(message({ id: "st", text: "!status" }), BOT);
    expect(status[0]?.text.toLowerCase()).toContain("submitting");
    expect(status[0]?.text).toContain("Ward nurse");

    const otherProfile = await bot.handle(message({ id: "op", text: "!profile", senderJid: other, chatJid: other }), BOT);
    expect(otherProfile[0]?.text).not.toContain("ada@university.edu");
    expect(store.getProfile(other)).toBeNull();
    const otherStatus = await bot.handle(message({ id: "os", text: "!status", senderJid: other, chatJid: other }), BOT);
    expect(otherStatus[0]?.text).not.toContain("Ward nurse");
    expect(store.listApplications(other, 8)).toEqual([]);
    expect(store.getProfile(USER)?.cvToken).toMatch(/^[a-f0-9]{32}$/);
  });

  it("drops a CV request on cancel and does not submit", async () => {
    const { bot, tinyfish, store } = setup();
    await bot.handle(message({ id: "s", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a", text: "!apply 1" }), BOT);
    const cancelled = await bot.handle(message({ id: "x", text: "cancel" }), BOT);
    expect(cancelled[0]?.text).toContain("Nothing was submitted");
    expect(store.getIntake(USER)).toBeNull();
    expect(tinyfish.inspected).toEqual([]);
    expect(tinyfish.started).toHaveLength(0);
  });

  it("treats a voice note as the message in a DM and in a group when mentioned", async () => {
    const heard: string[] = [];
    const { bot, downloads } = setup({}, {
      transcribeVoice: async (bytes, mime) => {
        heard.push(`${mime}:${bytes.byteLength}`);
        return { text: "help", confidence: 0.92, language: "en" };
      },
    });
    const dm = await bot.handle(message({
      id: "voice-dm",
      text: "",
      audio: { mimetype: "audio/ogg; codecs=opus", seconds: 4 },
    }), BOT);
    expect(downloads).toEqual(["voice-dm"]);
    expect(heard[0]).toContain("audio/ogg");
    expect(dm.map((reply) => reply.text).join("\n")).not.toContain("I heard");
    expect(dm[0]?.text).toContain("!help");

    const ignored = await bot.handle(message({
      id: "voice-group",
      text: "",
      chatJid: GROUP,
      isGroup: true,
      audio: { mimetype: "audio/ogg; codecs=opus", seconds: 3 },
    }), BOT);
    expect(ignored).toEqual([]);
    expect(downloads).toEqual(["voice-dm"]);

    const mentioned = await bot.handle(message({
      id: "voice-mention",
      text: "",
      chatJid: GROUP,
      isGroup: true,
      mentionedJids: ["15550001111@s.whatsapp.net"],
      audio: { mimetype: "audio/ogg; codecs=opus", seconds: 3 },
    }), BOT);
    expect(downloads).toContain("voice-mention");
    expect(mentioned[0]?.text).toContain("!help");

    const replied = await bot.handle(message({
      id: "voice-reply",
      text: "",
      chatJid: GROUP,
      isGroup: true,
      replyTo: { id: "bot-msg", senderJid: "15550001111@s.whatsapp.net" },
      audio: { mimetype: "audio/ogg; codecs=opus", seconds: 2 },
    }), BOT);
    expect(downloads).toContain("voice-reply");
    expect(replied[0]?.text).toContain("!help");
  });

  it("echoes a voice note when the transcript confidence is low", async () => {
    const { bot } = setup({}, {
      transcribeVoice: async () => ({ text: "help", confidence: 0.4, language: "en" }),
    });
    const replies = await bot.handle(message({
      id: "voice-low",
      text: "",
      audio: { mimetype: "audio/ogg", seconds: 2 },
    }), BOT);
    expect(replies[0]?.text).toContain('I heard: "help"');
    expect(replies[1]?.text).toContain("!help");
  });

  it("does not download a voice note when Deepgram is off", async () => {
    const { bot, downloads } = setup();
    const replies = await bot.handle(message({
      id: "voice-off",
      text: "",
      audio: { mimetype: "audio/ogg; codecs=opus", seconds: 2 },
    }), BOT);
    expect(downloads).toEqual([]);
    expect(replies[0]?.text).toContain("Type it");
  });

  it("queues the next student, keeps one application each, and stops at the daily quota", async () => {
    const other = "15550003333@s.whatsapp.net";
    const { bot, store } = setup({ applyConcurrency: 1, applyDailyPerUser: 1 });
    await saveProfile(bot);
    await bot.handle(message({
      id: "op",
      senderJid: other,
      chatJid: other,
      text: "!profile name: Grace Hopper | email: grace@university.edu | phone: +2348011111111 | cv: https://example.com/grace.pdf | skills: python",
    }), BOT);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    const first = await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    expect(first[0]?.text).toContain("Submitting");
    await bot.handle(message({ id: "s2", senderJid: other, chatJid: other, text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a2", senderJid: other, chatJid: other, text: "!apply 1" }), BOT);
    const queued = await bot.handle(message({ id: "c2", senderJid: other, chatJid: other, text: "confirm" }), BOT);
    expect(queued[0]?.text).toContain("#1");
    expect(queued[0]?.text).toContain("10 minutes");
    const cancelled = await bot.handle(message({ id: "x2", senderJid: other, chatJid: other, text: "cancel" }), BOT);
    expect(cancelled[0]?.text).toContain("Nothing was submitted");
    expect(store.applyUsesSince(other, NOW - 1000)).toBe(0);

    await bot.handle(message({ id: "a3", text: "!apply 1" }), BOT);
    const busy = await bot.handle(message({ id: "c3", text: "confirm" }), BOT);
    expect(busy[0]?.text).toContain("one at a time");

    const { bot: limited, tinyfish, store: limitedStore } = setup({ applyDailyPerUser: 1 });
    await saveProfile(limited);
    await limited.handle(message({ id: "ls", text: "!jobs nurse" }), BOT);
    await limited.handle(message({ id: "la", text: "!apply 1" }), BOT);
    await limited.handle(message({ id: "lc", text: "confirm" }), BOT);
    tinyfish.snapshot = {
      runId: "run-1",
      status: "COMPLETED",
      result: { submitted: true, confirmation: "Application received", notes: "", screenshot: "" },
    };
    const finished = await limited.refreshApplications();
    expect(finished[0]?.text).toContain("0 of 1 left today");
    expect(limitedStore.latestByStatus(USER, "submitted")).not.toBeNull();
    expect(limitedStore.applyUsesSince(USER, startOfLagosDay(NOW))).toBe(1);
    await limited.handle(message({ id: "la2", text: "!apply 1" }), BOT);
    const quota = await limited.handle(message({ id: "lc2", text: "confirm" }), BOT);
    expect(quota[0]?.text).toContain("today's 1");
    expect(quota[0]?.text).toContain("0 of 1 left today");
    expect(quota[0]?.text).toContain("midnight in Lagos");
  });

  it("sends the confirmation screenshot and spends a try only after that page is seen", async () => {
    const proofDir = mkdtempSync(join(tmpdir(), "kngfshr-proof-"));
    const jpeg = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const { bot, tinyfish, store } = setup({ proofDir });
    tinyfish.proof = jpeg;
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    const started = await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    expect(started[0]?.text).toContain("Submitting");
    expect(started[0]?.text).toContain("2 of 2 left today");
    expect(store.applyUsesSince(USER, startOfLagosDay(NOW))).toBe(0);
    tinyfish.snapshot = {
      runId: "run-1",
      status: "COMPLETED",
      result: { submitted: true, confirmation: "Application received", notes: "", screenshot: "" },
    };
    const done = await bot.refreshApplications();
    expect(done[0]?.text).toContain("Application received");
    expect(done[0]?.text).toContain("1 of 2 left today");
    expect(done[0]?.imagePath).toContain(proofDir);
    expect(done[0]?.imageCaption).toContain("Ward nurse");
    expect(done[0]?.imageCaption).toContain("Kuda");
    expect(done[0]?.imageCaption).toContain("23:13");
    expect(store.applyUsesSince(USER, startOfLagosDay(NOW))).toBe(1);
    const status = await bot.handle(message({ id: "st", text: "!status" }), BOT);
    expect(status[0]?.text).toContain(`Proof: ${done[0]?.imagePath}`);
  });

  it("does not count a run that finished without a confirmation page", async () => {
    const { bot, tinyfish, store } = setup();
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = {
      runId: "run-1",
      status: "COMPLETED",
      result: { submitted: true, confirmation: "", notes: "", screenshot: "" },
    };
    const done = await bot.refreshApplications();
    expect(done[0]?.text).toContain("didn't see a confirmation");
    expect(done[0]?.text).toContain("2 of 2 left today");
    expect(done[0]?.imagePath).toBeUndefined();
    expect(store.applyUsesSince(USER, startOfLagosDay(NOW))).toBe(0);
    expect(store.latestByStatus(USER, "failed")?.summary).toContain("No confirmation page");
    const status = await bot.handle(message({ id: "st", text: "!status" }), BOT);
    expect(status[0]?.text).not.toContain("Proof:");
  });

  it("keeps the day's tries after a captcha, a cancel, and a timeout", async () => {
    const captcha = setup();
    await saveProfile(captcha.bot);
    await captcha.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await captcha.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await captcha.bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    captcha.tinyfish.snapshot = {
      runId: "run-1",
      status: "COMPLETED",
      result: { submitted: false, confirmation: "Please solve the captcha", notes: "", screenshot: "" },
    };
    const handed = await captcha.bot.refreshApplications();
    expect(handed[0]?.text.toLowerCase()).toContain("captcha");
    expect(handed[0]?.text).toContain("2 of 2 left today");
    expect(captcha.store.applyUsesSince(USER, startOfLagosDay(NOW))).toBe(0);

    const stopped = setup();
    await saveProfile(stopped.bot);
    await stopped.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await stopped.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await stopped.bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    const cancelled = await stopped.bot.handle(message({ id: "x1", text: "cancel" }), BOT);
    expect(cancelled[0]?.text).toContain("stop");
    expect(cancelled[0]?.text).toContain("2 of 2 left today");
    expect(stopped.store.applyUsesSince(USER, startOfLagosDay(NOW))).toBe(0);

    let now = NOW;
    const timed = setup({ applySessionMinutes: 10 }, { now: () => now });
    await saveProfile(timed.bot);
    await timed.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await timed.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await timed.bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    now = NOW + 10 * 60_000;
    timed.tinyfish.snapshot = { runId: "run-1", status: "RUNNING" };
    const late = await timed.bot.refreshApplications();
    expect(late[0]?.text).toContain("too long");
    expect(late[0]?.text).toContain("2 of 2 left today");
    expect(timed.store.applyUsesSince(USER, startOfLagosDay(now))).toBe(0);
  });

  it("allows another confirmed submission after midnight in Lagos", async () => {
    let now = NOW;
    const { bot, tinyfish, store } = setup({ applyDailyPerUser: 1 }, { now: () => now });
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    tinyfish.snapshot = {
      runId: "run-1",
      status: "COMPLETED",
      result: { submitted: true, confirmation: "Application received", notes: "", screenshot: "" },
    };
    await bot.refreshApplications();
    expect(store.applyUsesSince(USER, startOfLagosDay(now))).toBe(1);
    now = Date.parse("2023-11-14T23:00:00.000Z");
    await bot.handle(message({ id: "s2", text: "!jobs nurse", timestamp: now }), BOT);
    await bot.handle(message({ id: "a2", text: "!apply 1", timestamp: now }), BOT);
    const again = await bot.handle(message({ id: "c2", text: "confirm", timestamp: now }), BOT);
    expect(again[0]?.text).toContain("Submitting");
    expect(again[0]?.text).toContain("1 of 1 left today");
    expect(store.applyUsesSince(USER, startOfLagosDay(now))).toBe(0);
  });

  it("previews an announcement for the owner and sends each version once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-notes-"));
    const changelog = join(dir, "CHANGELOG.md");
    writeFileSync(changelog, "## 2026-10-15\nVoice notes and a fair apply queue.\n");
    const sleeps: number[] = [];
    const sent: Reply[] = [];
    const stranger = "15550004444@s.whatsapp.net";
    const { bot, store } = setup(
      { ownerJid: USER, changelogPath: changelog },
      {
        random: () => 0,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        deliverNow: (replies) => {
          sent.push(...replies);
        },
      },
    );
    await bot.handle(message({ id: "seen", text: "!help" }), BOT);
    await bot.handle(message({ id: "gseen", text: "hello group", chatJid: GROUP, isGroup: true }), BOT);
    await bot.handle(message({ id: "quiet", senderJid: stranger, chatJid: stranger, text: "!help" }), BOT);
    await bot.handle(message({ id: "off", senderJid: stranger, chatJid: stranger, text: "!updates off" }), BOT);
    store.touchChat("15550005555@s.whatsapp.net", "dm", NOW - 61 * 24 * 60 * 60 * 1000);

    const refused = await bot.handle(message({ id: "nope", senderJid: stranger, chatJid: stranger, text: "!announce" }), BOT);
    expect(refused[0]?.text).toContain("owner");
    const preview = await bot.handle(message({ id: "pre", text: "!announce" }), BOT);
    expect(preview[0]?.text).toContain("Voice notes");
    expect(sent).toEqual([]);
    const delivered = await bot.handle(message({ id: "go", text: "!announce send" }), BOT);
    expect(delivered[0]?.text).toContain("Sent 2026-10-15");
    expect(sent.map((reply) => reply.jid).sort()).toEqual([GROUP, USER].sort());
    expect(sent.some((reply) => reply.jid === stranger)).toBe(false);
    expect(sleeps.every((gap) => gap === 3000)).toBe(true);
    expect(store.announcementSent("2026-10-15")).toBe(true);
    const again = await bot.handle(message({ id: "again", text: "!announce send" }), BOT);
    expect(again[0]?.text).toContain("Already sent");
    expect(sent).toHaveLength(2);
  });

  it("sends a greeting sticker and skips one on a delete warning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-stickers-"));
    writeFileSync(join(dir, "wave.webp"), Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64"));
    writeFileSync(join(dir, "stickers.json"), JSON.stringify([{ file: "wave.webp", emoji: "👋", moods: ["greeting"] }]));
    const { bot } = setup({}, { stickers: loadStickerPack([dir]), random: () => 0 });
    const hello = await bot.handle(message({ id: "hi", text: "hello" }), BOT);
    expect(hello[0]?.stickerPath).toContain("wave.webp");
    const warning = await bot.handle(message({ id: "del", text: "!delete" }), BOT);
    expect(warning[0]?.stickerPath).toBeUndefined();
    const again = await bot.handle(message({ id: "hi2", text: "hi" }), BOT);
    expect(again[0]?.stickerPath).toBeUndefined();
  });

  it("sends a mascot sticker for a search, a started application, an interview, and a hire", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-mascot-"));
    const webp = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64");
    for (const file of ["ready-for-work.webp", "job-seeker.webp", "grinding.webp", "hired.webp", "interview-time.webp"]) {
      writeFileSync(join(dir, file), webp);
    }
    writeFileSync(
      join(dir, "stickers.json"),
      JSON.stringify([
        { file: "ready-for-work.webp", emoji: "👋", moods: ["greeting"] },
        { file: "job-seeker.webp", emoji: "🔎", moods: ["search"] },
        { file: "grinding.webp", emoji: "💪", moods: ["progress"] },
        { file: "hired.webp", emoji: "🎉", moods: ["submitted", "celebration"] },
        { file: "interview-time.webp", emoji: "🗓️", moods: ["interview"] },
      ]),
    );
    const { bot } = setup({}, { stickers: loadStickerPack([dir]), random: () => 0 });
    await saveProfile(bot);
    const jobs = await bot.handle(message({ id: "s1", text: "!jobs nurse in Lagos" }), BOT);
    expect(jobs[0]?.stickerPath).toContain("job-seeker.webp");
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    const confirmed = await bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    expect(confirmed[0]?.text).toContain("Submitting");
    expect(confirmed[0]?.stickerPath).toContain("grinding.webp");
    const tips = await bot.handle(message({ id: "iv", text: "any interview tips?" }), BOT);
    expect(tips[0]?.text).toContain("Interview time");
    expect(tips[0]?.stickerPath).toContain("interview-time.webp");
    const warning = await bot.handle(message({ id: "del", text: "!delete" }), BOT);
    expect(warning[0]?.stickerPath).toBeUndefined();
    const hired = await bot.handle(message({ id: "got", text: "I got the job" }), BOT);
    expect(hired[0]?.text).toContain("You got it");
    expect(hired[0]?.stickerPath).toContain("hired.webp");
    const quiet = await bot.handle(message({ id: "iv2", text: "more interview tips" }), BOT);
    expect(quiet[0]?.stickerPath).toBeUndefined();
  });
});

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
