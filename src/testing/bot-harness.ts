import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KngfshrBot } from "../bot.js";
import type { BrowserApplyClient } from "../jobs/apply-browsers.js";
import { PresenceController } from "../presence.js";
import { configForTests } from "../config.js";
import { CvVault } from "../cv/files.js";
import type { JobSearchRequest } from "../jobs/search.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { RuleRanker } from "../rank/rule-ranker.js";
import { RateLimiter } from "../rate-limit.js";
import { posting } from "../sources/posting.js";
import { Store } from "../store.js";
import { WebError, type ApplicationForm, type FetchedPage, type InspectHooks, type JobPage, type WebTools } from "../web/tools.js";
import { silentLogger, type InboundMessage, type Logger, type Reply, type RunSnapshot, type SearchHit } from "../types.js";

export const NOW = 1_700_000_000_000;
export const USER = "15550002222@s.whatsapp.net";
export const GROUP = "120363999@g.us";
export const BOT = ["15550001111:1@s.whatsapp.net"];

class FakeWeb implements WebTools {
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
  failInspect: WebError | null = null;
  failStart: WebError | null = null;
  failGet: WebError | null = null;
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
  /** Absent unless a test wants Fetch to return a posting. */
  readPosting?: (url: string) => Promise<FetchedPage | null>;

  async confirmationImage(): Promise<Uint8Array | null> {
    return this.proof;
  }
}

export function message(overrides: Partial<InboundMessage> & Pick<InboundMessage, "id" | "text">): InboundMessage {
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

export function browserFiller(initial: RunSnapshot | null = { runId: "browser-1", status: "RUNNING" }): {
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

const SIGN_IN_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0xd9]);

export function signInBrowser(options: { liveUrl?: string; open?: "ok" | "null" | "throw"; blockReason?: string } = {}): {
  browser: BrowserApplyClient;
  opened: string[];
  started: string[];
  closed: string[];
  filled: string[];
  files: string[];
  submitted: string[];
  wall: { value: "waiting" | "ready" | "closed" };
  submitResult: { submitted: boolean };
  run: { current: RunSnapshot };
} {
  const opened: string[] = [];
  const started: string[] = [];
  const closed: string[] = [];
  const filled: string[] = [];
  const files: string[] = [];
  const submitted: string[] = [];
  const wall: { value: "waiting" | "ready" | "closed" } = { value: "waiting" };
  const submitResult = { submitted: true };
  const run = { current: { runId: "browser-1", status: "RUNNING" } as RunSnapshot };
  let proof: Uint8Array | null = null;
  const browser: BrowserApplyClient = {
    async startApplication(input) {
      started.push(input.startUrl);
      return { taskId: "browser-1" };
    },
    async applicationRun() {
      return run.current;
    },
    async cancelApplication() {},
    async confirmationImage() {
      return proof;
    },
    signInBlockReason() {
      return options.open === "null" ? (options.blockReason ?? "") : "";
    },
    async openSignIn(input) {
      opened.push(input.startUrl);
      if (options.open === "throw") throw new Error("password=hunter2 wss://browser.example?apiKey=secret");
      if (options.open === "null") return null;
      return {
        sessionId: "live-1",
        liveUrl: options.liveUrl ?? "https://browser.example/live-1",
      };
    },
    async signInState() {
      return wall.value;
    },
    async fillHeld(input) {
      filled.push(input.task);
      if (input.cv) files.push(input.cv.fileName);
      return wall.value === "ready" ? "filled" : "blocked";
    },
    async submitHeld(sessionId) {
      submitted.push(sessionId);
      if (submitResult.submitted) proof = SIGN_IN_JPEG;
      return {
        runId: sessionId,
        status: "COMPLETED",
        result: {
          submitted: submitResult.submitted,
          confirmation: submitResult.submitted ? "Application received" : "",
          notes: submitResult.submitted ? "" : "The site did not accept the application.",
          screenshot: "",
        },
      };
    },
    async closeSignIn(sessionId) {
      closed.push(sessionId);
      wall.value = "closed";
    },
  };
  return { browser, opened, started, closed, filled, files, submitted, wall, submitResult, run };
}

export async function saveRichProfile(bot: KngfshrBot): Promise<void> {
  await bot.handle(
    message({
      id: "profile",
      text: "!profile name: Ada Lovelace | email: ada@university.edu | phone: +2348012345678 | school: Unilag | course: nursing | graduation: 2026 | city: Lagos | skills: python, sql | cv: https://example.com/ada.pdf",
    }),
    BOT,
  );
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

export function setup(
  overrides: Parameters<typeof configForTests>[0] = {},
  options: {
    catalog?: boolean;
    cvText?: string;
    failDownload?: boolean;
    decisions?: ConstructorParameters<typeof KngfshrBot>[0]["decisions"];
    chat?: ConstructorParameters<typeof KngfshrBot>[0]["chat"];
    router?: ConstructorParameters<typeof KngfshrBot>[0]["router"];
    jev?: ConstructorParameters<typeof KngfshrBot>[0]["jev"];
    deliverNow?: (replies: Reply[]) => void | Promise<void>;
    readSlots?: ConstructorParameters<typeof KngfshrBot>[0]["readSlots"];
    readAnswers?: ConstructorParameters<typeof KngfshrBot>[0]["readAnswers"];
    readProfile?: ConstructorParameters<typeof KngfshrBot>[0]["readProfile"];
    sleep?: (ms: number) => Promise<void>;
    presence?: PresenceController;
    log?: Logger;
    fetchImpl?: typeof fetch;
    exa?: ConstructorParameters<typeof KngfshrBot>[0]["exa"];
    outreach?: ConstructorParameters<typeof KngfshrBot>[0]["outreach"];
    geocode?: ConstructorParameters<typeof KngfshrBot>[0]["geocode"];
    extractCv?: ConstructorParameters<typeof KngfshrBot>[0]["extractCv"];
    browser?: BrowserApplyClient | null;
    transcribeVoice?: ConstructorParameters<typeof KngfshrBot>[0]["transcribeVoice"];
    stickers?: ConstructorParameters<typeof KngfshrBot>[0]["stickers"];
    random?: () => number;
    now?: () => number;
  } = {},
) {
  const web = new FakeWeb();
  const defaultSignIn = signInBrowser();
  const defaultBrowser: BrowserApplyClient = {
    ...defaultSignIn.browser,
    async startApplication(input) {
      const started = await web.startApplication({ url: input.startUrl, goal: input.task });
      return { taskId: started.runId };
    },
    async applicationRun(taskId) {
      return { ...(await web.getRun()), runId: `st:${taskId}` };
    },
    async cancelApplication(taskId) {
      await web.cancelRun(taskId);
    },
    async confirmationImage() {
      return web.confirmationImage();
    },
  };
  const store = Store.open(":memory:");
  if (options.catalog !== false) seedCatalog(store);
  const joined: string[] = [];
  const downloads: string[] = [];
  const vault = new CvVault(mkdtempSync(join(tmpdir(), "kngfshr-cv-")));
  const bot = new KngfshrBot({
    store,
    web,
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
    browser: options.browser === undefined ? defaultBrowser : options.browser,
    transcribeVoice: options.transcribeVoice,
    stickers: options.stickers,
    random: options.random,
    readCvText: async () => options.cvText ?? SAMPLE_CV,
    extractCv: options.extractCv,
    vault,
    decisions: options.decisions,
    chat: options.chat,
    router: options.router,
    jev: options.jev,
    deliverNow: options.deliverNow,
    readSlots: options.readSlots,
    readAnswers: options.readAnswers,
    readProfile: options.readProfile,
    fetchImpl:
      options.fetchImpl ??
      (async () => new Response("", { status: 200, headers: { "content-type": "text/html" } })),
    geocode: options.geocode,
    exa: options.exa,
    outreach: options.outreach,
    sleep: options.sleep,
    presence: options.presence,
  });
  return { bot, web, store, joined, downloads, vault };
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

export async function saveProfile(bot: KngfshrBot): Promise<void> {
  await bot.handle(
    message({
      id: "profile",
      text: "!profile name: Ada Lovelace | email: ada@university.edu | phone: +2348012345678 | cv: https://example.com/ada.pdf | skills: python, sql",
    }),
    BOT,
  );
}
