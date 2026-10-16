import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { isExplicitCancel } from "./commands/parse.js";
import type { NeededField } from "./jobs/form.js";
import { BOT, USER, message, saveProfile, setup } from "./testing/bot-harness.js";

const WHERE: NeededField = { key: "other", label: "Where are you based?", options: ["Lagos", "Abuja", "Port Harcourt"] };
const YEARS: NeededField = { key: "other", label: "Years of experience" };
const SPONSOR: NeededField = { key: "other", label: "Do you need visa sponsorship?" };
const WHY: NeededField = { key: "other", label: "Why do you want this role?" };

async function intake(fields: NeededField[]) {
  const harness = setup();
  await saveProfile(harness.bot);
  harness.tinyfish.form = {
    ...harness.tinyfish.form,
    title: "Data Analyst",
    company: "Acme",
    applyUrl: "https://jobs.ashbyhq.com/acme/1",
    fields: [{ key: "name", label: "name" }, { key: "email", label: "email" }, ...fields] as never,
  };
  await harness.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
  await harness.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
  return harness;
}

async function heldFill() {
  const submitted: string[] = [];
  const cancelled: string[] = [];
  const proofDir = mkdtempSync(join(tmpdir(), "kngfshr-cancel-rules-"));
  const harness = setup(
    { proofDir },
    {
      browser: {
        holdsBeforeSubmit: () => true,
        async startApplication() {
          return { taskId: "browser-1" };
        },
        async applicationRun() {
          return {
            runId: "browser-1",
            status: "COMPLETED",
            result: { submitted: false, ready: true, confirmation: "Filled. Waiting for confirm.", notes: "", step: "confirm" },
          };
        },
        async cancelApplication(id: string) {
          cancelled.push(id);
        },
        async confirmationImage() {
          return Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0xd9]);
        },
        async submitFilled(taskId: string) {
          submitted.push(taskId);
          return { runId: taskId, status: "COMPLETED", result: { submitted: true, confirmation: "Application received", notes: "", screenshot: "" } };
        },
      },
    },
  );
  await saveProfile(harness.bot);
  await harness.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
  await harness.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
  await harness.bot.refreshApplications();
  expect(harness.store.latestByStatus(USER, "running")?.runId).toBe("hf:browser-1");
  return { ...harness, submitted, cancelled };
}

describe("cancel words", () => {
  it("only cancel and 2 count", () => {
    for (const text of ["cancel", "Cancel.", "2", "2.", "!cancel", "cancel it", "cancel the application"]) expect(isExplicitCancel(text)).toBe(true);
    for (const text of ["no", "No.", "nope", "stop", "stop it", "nah", "abort", "good morning"]) expect(isExplicitCancel(text)).toBe(false);
  });
});

describe("numbers and no while a form question is open", () => {
  it("takes 2 as poll option 2, not a cancel", async () => {
    const { bot, store } = await intake([WHERE, WHY]);
    const replies = await bot.handle(message({ id: "two", text: "2" }), BOT);
    expect(store.getIntake(USER)?.extras[WHERE.label]).toBe("Abuja");
    expect(replies.map((reply) => reply.text).join("\n")).not.toContain("Cancelled");
  });

  it("takes 2 as the answer to a text question", async () => {
    const { bot, store } = await intake([YEARS, WHY]);
    const replies = await bot.handle(message({ id: "two", text: "2" }), BOT);
    expect(store.getIntake(USER)?.extras[YEARS.label]).toBe("2");
    expect(replies.map((reply) => reply.text).join("\n")).toContain("Why do you want this role?");
  });

  it("takes no as the answer to a yes/no question, and stop is not a cancel", async () => {
    const { bot, store } = await intake([SPONSOR, WHY]);
    await bot.handle(message({ id: "no", text: "No" }), BOT);
    expect(store.getIntake(USER)?.extras[SPONSOR.label]).toBe("No");
    const stopped = await bot.handle(message({ id: "stop", text: "stop" }), BOT);
    expect(stopped.map((reply) => reply.text).join("\n")).not.toContain("Cancelled");
    expect(store.getIntake(USER)).not.toBeNull();
  });

  it("cancels mid-questions only on the word cancel", async () => {
    const { bot, store } = await intake([WHERE, WHY]);
    const replies = await bot.handle(message({ id: "c", text: "cancel" }), BOT);
    expect(replies.map((reply) => reply.text).join("\n")).toContain("Cancelled");
    expect(store.getIntake(USER)).toBeNull();
  });
});

describe("the filled-form approval step", () => {
  it("no and stop leave the form waiting", async () => {
    const { bot, store, submitted, cancelled } = await heldFill();
    await bot.handle(message({ id: "no", text: "no" }), BOT);
    await bot.handle(message({ id: "stop", text: "stop" }), BOT);
    expect(store.latestByStatus(USER, "running")?.runId).toBe("hf:browser-1");
    expect(submitted).toEqual([]);
    expect(cancelled).toEqual([]);
  });

  it("2 cancels", async () => {
    const { bot, store, cancelled } = await heldFill();
    const replies = await bot.handle(message({ id: "two", text: "2" }), BOT);
    expect(replies.map((reply) => reply.text).join("\n")).toContain("Cancelled");
    expect(cancelled).toEqual(["browser-1"]);
    expect(store.latestByStatus(USER, "running")).toBeNull();
  });

  it("cancel cancels", async () => {
    const { bot, cancelled } = await heldFill();
    const replies = await bot.handle(message({ id: "c", text: "cancel" }), BOT);
    expect(replies.map((reply) => reply.text).join("\n")).toContain("Cancelled");
    expect(cancelled).toEqual(["browser-1"]);
  });
});

describe("missing answers after a fill stop", () => {
  async function waiting() {
    const harness = setup();
    await saveProfile(harness.bot);
    await harness.bot.handle(message({ id: "s1", text: "!jobs nurse" }), BOT);
    await harness.bot.handle(message({ id: "a1", text: "!apply 1" }), BOT);
    await harness.bot.handle(message({ id: "c1", text: "confirm" }), BOT);
    harness.tinyfish.snapshot = {
      runId: "run-1",
      status: "COMPLETED",
      result: { submitted: false, confirmation: "", notes:
          "Per the task instructions, no CV file or link is available. The form requires a phone, an address, a salary, and a notice period.", screenshot: "" },
    };
    await harness.bot.refreshApplications();
    expect(harness.store.latestByStatus(USER, "running")?.summary).toBe("need:Address|Salary|Notice period");
    return harness;
  }

  it("takes 2 and no as answers, and cancels only on cancel", async () => {
    const { bot, store } = await waiting();
    await bot.handle(message({ id: "addr", text: "12 Broad Street, Lagos" }), BOT);
    await bot.handle(message({ id: "two", text: "2" }), BOT);
    expect(store.latestByStatus(USER, "running")?.summary).toBe("need:Notice period");
    await bot.handle(message({ id: "stop", text: "stop" }), BOT);
    const running = store.latestByStatus(USER, "running");
    expect(running).not.toBeNull();
    const fresh = await waiting();
    await fresh.bot.handle(message({ id: "no", text: "no" }), BOT);
    expect(fresh.store.latestByStatus(USER, "running")?.summary).toBe("need:Salary|Notice period");
    const cancelled = await fresh.bot.handle(message({ id: "c", text: "cancel" }), BOT);
    expect(cancelled.map((reply) => reply.text).join("\n")).toContain("Cancelled");
  });
});
