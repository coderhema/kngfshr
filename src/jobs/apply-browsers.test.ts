import { describe, expect, it } from "vitest";

import { ApplyBrowsers, type ApplyFiller, type SignInBrowser } from "./apply-browsers.js";

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

function filler(log: string[]): ApplyFiller {
  return {
    async startApplication(input) {
      log.push(`fill:start:${input.startUrl}:${input.countryCode ?? ""}`);
      return { taskId: "tf-1" };
    },
    async applicationRun(taskId) {
      return taskId === "tf-1" ? { runId: taskId, status: "RUNNING" } : null;
    },
    async cancelApplication(taskId) {
      log.push(`fill:cancel:${taskId}`);
    },
    async confirmationImage(taskId) {
      return taskId === "tf-1" ? JPEG : null;
    },
    async readPage(url) {
      log.push(`fill:read:${url}`);
      return "<html></html>";
    },
  };
}

function signIn(log: string[]): SignInBrowser {
  return {
    async openSignIn(input) {
      log.push(`steel:open:${input.startUrl}`);
      return { sessionId: "steel-1", liveUrl: "https://viewer.steel.dev/s/steel-1" };
    },
    async signInState() {
      return "ready";
    },
    async fillHeld() {
      log.push("steel:fill");
      return "filled";
    },
    async submitHeld(sessionId) {
      log.push("steel:submit");
      return { runId: sessionId, status: "COMPLETED" };
    },
    async closeSignIn(sessionId) {
      log.push(`steel:close:${sessionId}`);
    },
    async applicationRun(sessionId) {
      return sessionId === "steel-1" ? { runId: sessionId, status: "COMPLETED" } : null;
    },
    async confirmationImage(sessionId) {
      return sessionId === "steel-1" ? JPEG : null;
    },
  };
}

describe("ApplyBrowsers", () => {
  it("fills and reads on TinyFish and keeps sign-in on Steel", async () => {
    const log: string[] = [];
    const browsers = new ApplyBrowsers(filler(log), signIn(log));
    expect(browsers.fillsApplications()).toBe(true);
    expect(await browsers.startApplication({ task: "Apply", startUrl: "https://jobs.example", countryCode: "GB" })).toEqual({ taskId: "tf-1" });
    expect(await browsers.readPage("https://jobs.example/slow")).toBe("<html></html>");
    expect(await browsers.captureApplyUrl("https://www.linkedin.com/jobs/view/1")).toBeNull();
    expect(await browsers.openSignIn({ startUrl: "https://jobs.example/login" })).toMatchObject({ sessionId: "steel-1" });
    expect(await browsers.fillHeld({ sessionId: "steel-1", task: "Apply" })).toBe("filled");
    expect((await browsers.submitHeld("steel-1"))?.status).toBe("COMPLETED");
    expect((await browsers.applicationRun("steel-1"))?.status).toBe("COMPLETED");
    expect(await browsers.confirmationImage("tf-1")).toEqual(JPEG);
    expect(await browsers.confirmationImage("steel-1")).toEqual(JPEG);
    await browsers.cancelApplication("tf-1");
    await browsers.cancelApplication("steel-1");
    expect(log).toEqual([
      "fill:start:https://jobs.example:GB",
      "fill:read:https://jobs.example/slow",
      "steel:open:https://jobs.example/login",
      "steel:fill",
      "steel:submit",
      "fill:cancel:tf-1",
      "steel:close:steel-1",
    ]);
  });

  it("has no live sign-in page without Steel, so a login wall gets the guided handoff", async () => {
    const log: string[] = [];
    const browsers = new ApplyBrowsers(filler(log), null);
    expect(await browsers.openSignIn({ startUrl: "https://jobs.example/login" })).toBeNull();
    expect(await browsers.signInState("steel-1")).toBe("closed");
    expect(await browsers.fillHeld({ sessionId: "steel-1", task: "Apply" })).toBe("closed");
    expect(await browsers.submitHeld("steel-1")).toBeNull();
    expect(log).toEqual([]);
  });

  it("does not offer itself as a filler without TinyFish", async () => {
    const browsers = new ApplyBrowsers(null, signIn([]));
    expect(browsers.fillsApplications()).toBe(false);
    expect(await browsers.startApplication({ task: "Apply", startUrl: "https://jobs.example" })).toBeNull();
    expect(await browsers.readPage("https://jobs.example")).toBeNull();
  });
});
