import { describe, expect, it } from "vitest";

import { isApproval, isExplicitCancel, isExplicitConfirm, parseFieldEdit } from "./commands/parse.js";
import { fitAnswer } from "./jobs/missing-answers.js";
import { BOT, USER, message, saveProfile, setup } from "./testing/bot-harness.js";
import type { RunSnapshot } from "./types.js";

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0xd9]);

/** A held TinyFish browser fill. submitFilled only records; nothing real is ever submitted. */
function heldBrowser(options: { image?: boolean; alive?: () => boolean } = {}) {
  const submitted: string[] = [];
  const edits: Array<{ label: string; value: string }> = [];
  let starts = 0;
  const ready = (taskId: string): RunSnapshot => ({
    runId: taskId,
    status: "COMPLETED",
    result: {
      submitted: false,
      ready: true,
      confirmation: "Filled. Waiting for confirm.",
      notes: "",
      step: "confirm",
      fields: [
        { label: "Name", value: "Ada Student" },
        { label: "Phone", value: "+234 801 000 0000" },
      ],
    },
  });
  const browser = {
    holdsBeforeSubmit: () => true,
    async startApplication() {
      starts += 1;
      return { taskId: `browser-${starts}` };
    },
    async applicationRun(taskId: string) {
      if (options.alive && !options.alive()) return null;
      return ready(taskId);
    },
    async cancelApplication() {},
    async confirmationImage() {
      return options.image === false ? null : JPEG;
    },
    async answerHeld(input: { sessionId: string; label: string; value: string }) {
      edits.push({ label: input.label, value: input.value });
      return "filled" as const;
    },
    async submitFilled(taskId: string) {
      submitted.push(taskId);
      return { runId: taskId, status: "COMPLETED" as const, result: { submitted: true, confirmation: "Application received", notes: "", screenshot: "" } };
    },
  };
  return { browser, submitted, edits, starts: () => starts };
}

async function filledAndWaiting(options: { image?: boolean; alive?: () => boolean } = {}) {
  const held = heldBrowser(options);
  const harness = setup({}, { browser: held.browser });
  await saveProfile(harness.bot);
  await harness.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
  const started = await harness.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
  const shot = await harness.bot.refreshApplications();
  return { ...harness, held, started, shot };
}

describe("fill-first confirm (live 12:45 replay)", () => {
  it("fills before asking, then sends a screenshot and every field", async () => {
    const { started, shot, held } = await filledAndWaiting();
    expect(started[0]?.text).toContain("Nothing is submitted");
    expect(shot[0]?.imagePath).toBeTruthy();
    expect(shot[0]?.text).toContain("Name: Ada Student");
    expect(shot[0]?.text).toContain("Phone: +234 801 000 0000");
    expect(held.submitted).toEqual([]);
  });

  it("says so when there is no screenshot and still lists the fields", async () => {
    const { shot } = await filledAndWaiting({ image: false });
    expect(shot[0]?.imagePath).toBeUndefined();
    expect(shot[0]?.text).toContain("I couldn't take a screenshot");
    expect(shot[0]?.text).toContain("Phone:");
  });

  it("a greeting neither submits nor cancels; 'looks good' submits from the same session", async () => {
    const { bot, held, store } = await filledAndWaiting();
    const hi = await bot.handle(message({ id: "g1", text: "Good morning" }), BOT);
    expect(hi.map((reply) => reply.text).join("\n")).not.toContain("Cancelled");
    expect(held.submitted).toEqual([]);
    expect(store.latestByStatus(USER, "running")?.runId).toBe("hf:browser-1");
    const done = await bot.handle(message({ id: "ok1", text: "looks good" }), BOT);
    expect(held.submitted).toEqual(["browser-1"]);
    expect(done.map((reply) => reply.text).join("\n")).toContain("Application received");
  });

  it("cancel aborts without submitting", async () => {
    const { bot, held, store } = await filledAndWaiting();
    const out = await bot.handle(message({ id: "x1", text: "2" }), BOT);
    expect(out.map((reply) => reply.text).join("\n")).toContain("Nothing was submitted");
    expect(held.submitted).toEqual([]);
    expect(store.latestByStatus(USER, "cancelled")).not.toBeNull();
  });

  it("'change Phone to ...' edits the held page and resends the screenshot", async () => {
    const { bot, held } = await filledAndWaiting();
    const out = await bot.handle(message({ id: "e1", text: "change Phone to +234 802 111 2222" }), BOT);
    expect(held.edits).toEqual([{ label: "Phone", value: "+234 802 111 2222" }]);
    expect(out[0]?.imagePath).toBeTruthy();
    expect(out[0]?.text).toContain("Changed Phone");
    expect(held.submitted).toEqual([]);
  });

  it("re-fills and submits when the filled page closed before the ok", async () => {
    let alive = true;
    const { bot, held } = await filledAndWaiting({ alive: () => alive });
    alive = false;
    const out = await bot.handle(message({ id: "ok2", text: "yes" }), BOT);
    expect(out[0]?.text).toContain("filling");
    expect(held.starts()).toBe(2);
    alive = true;
    await bot.refreshApplications();
    expect(held.submitted).toEqual(["browser-2"]);
  });
});

describe("words that act on an application", () => {
  it("only clear words cancel or confirm", () => {
    for (const text of ["Good morning", "Hello", "hi there", "thanks"]) {
      expect(isExplicitCancel(text)).toBe(false);
      expect(isExplicitConfirm(text)).toBe(false);
      expect(isApproval(text)).toBe(false);
    }
    for (const text of ["cancel", "2", "Cancel."]) expect(isExplicitCancel(text)).toBe(true);
    // Only cancel or 2: "no" is often a real answer to a yes/no question.
    for (const text of ["no", "stop", "Don't submit"]) expect(isExplicitCancel(text)).toBe(false);
    for (const text of ["yes", "1", "confirm", "Submit"]) expect(isExplicitConfirm(text)).toBe(true);
    for (const text of ["good", "looks good", "ok", "OK", "yes"]) expect(isApproval(text)).toBe(true);
  });

  it("reads field edits", () => {
    expect(parseFieldEdit("change Phone to +234 1")).toEqual({ label: "Phone", value: "+234 1" });
    expect(parseFieldEdit("my city should be Lagos")).toEqual({ label: "city", value: "Lagos" });
    expect(parseFieldEdit("Good morning")).toBeNull();
  });
});

describe("answer fitting never embellishes", () => {
  it("keeps a bare Yes when two Yes options make different claims", () => {
    const options = [
      "Yes — I currently live within commuting distance of Mountain View",
      "Yes — I am willing to relocate",
      "No",
    ];
    expect(fitAnswer("Are you able to commute to Mountain View or willing to relocate?", "2. Yes", options)).toBe("Yes");
  });

  it("collapses restated yes/no and strips the student's question number", () => {
    expect(fitAnswer("GDPR consent", "Yes I accept GDPR")).toBe("Yes");
    expect(fitAnswer("Will you need sponsorship?", "5. Yes (H-1B)")).toBe("Yes");
    expect(fitAnswer("Visa status", "Yes (H-1B)")).toBe("Yes (H-1B)");
  });

  it("fits each part of a list answer to the options", () => {
    const options = ["PostgreSQL", "Databricks SQL", "BigQuery", "Other"];
    expect(fitAnswer("Which SQL engines have you used?", "PostgreSQL, Databricks", options)).toBe("PostgreSQL, Databricks SQL");
  });
});

describe("stale state after reconnect", () => {
  it("a cancelled or hours-old application no longer blocks a new one", async () => {
    const { bot, store } = setup();
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    const listing = store.latestSearch(USER)?.listings[0];
    expect(listing).toBeTruthy();
    const now = Date.now();
    const old = store.createPendingApplication({ userJid: USER, listingId: listing!.id, now, expiresAt: now + 60_000 });
    store.enqueueApply(old.id, USER, now);
    store.markApplication(old.id, "cancelled", "Cancelled before submit.", now);
    expect(store.activeApply(USER, now)).toBeNull();
    const stuck = store.createPendingApplication({ userJid: USER, listingId: listing!.id, now, expiresAt: now + 60_000 });
    store.enqueueApply(stuck.id, USER, now);
    store.markApplication(stuck.id, "running", "Queued.", now);
    expect(store.activeApply(USER, now)?.applicationId).toBe(stuck.id);
    expect(store.activeApply(USER, now + 4 * 60 * 60_000)).toBeNull();
  });

  it("'Hello' with a waiting application talks about it, not an old search", async () => {
    const { bot } = setup();
    await saveProfile(bot);
    await bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    const hello = await bot.handle(message({ id: "h1", text: "Hello" }), BOT);
    const text = hello.map((reply) => reply.text).join("\n");
    expect(text).not.toContain("I still have your search");
    expect(text).not.toContain("Cancelled");
  });
});
