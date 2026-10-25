import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { CdpBrowser, UploadFile } from "../jobs/browser-page.js";
import type { SteelPage } from "../steel/fill.js";
import { silentLogger } from "../types.js";
import { SteelFillSessions } from "../jobs/fill-sessions.js";
import { TINYFISH_COOLDOWN_MS, TinyFishBrowser, timeoutSeconds } from "./browser.js";
import { backoffMs, retryAfterMs, SlotGate } from "./gate.js";

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0xd9]);
const TASK = "Use only these details:\n- Full name: Ada Lovelace\n- Email: ada@university.edu\n- Phone: +2348012345678";

interface Call {
  url: string;
  method: string;
  body: string;
  key: string | null;
}

function recorder(respond: (call: Call, index: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    const call = {
      url: String(url),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : "",
      key: new Headers(init?.headers).get("X-API-Key"),
    };
    calls.push(call);
    return respond(call, calls.length - 1);
  };
  return { calls, fetchImpl };
}

function created(id: string): Response {
  return Response.json({ session_id: id, cdp_url: `wss://cdp.tinyfish.ai/${id}`, base_url: `https://${id}.tinyfish.ai` }, { status: 201 });
}

function emptyBrowser(): CdpBrowser {
  return { contexts: () => [{ pages: () => [] }], close: async () => {} };
}

describe("TinyFishBrowser", () => {
  it("creates a session with timeout_seconds, connects to cdp_url, uploads CV bytes, and deletes it", async () => {
    const sleeps: number[] = [];
    let socket = "";
    let sentFile: UploadFile | null = null;
    const page = confirmationPage();
    const { calls, fetchImpl } = recorder((call) => {
      if (call.method === "POST") return created("tf-1");
      if (call.method === "DELETE") return new Response(null, { status: 204 });
      return new Response("no", { status: 404 });
    });
    const browser = new TinyFishBrowser({
      apiKey: "tf_test",
      log: silentLogger,
      timeoutMs: 10 * 60_000,
      captchaWaitMs: 0,
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      connect: async (cdpUrl) => {
        socket = cdpUrl;
        return emptyBrowser();
      },
      openPage: (_browser, file) => {
        sentFile = file;
        return page;
      },
    });
    const started = await browser.startApplication({
      task: TASK,
      startUrl: "https://jobs.example/nurse",
      cv: { bytes: new Uint8Array([1, 2, 3, 4]), fileName: "Ada Lovelace.pdf", mime: "application/pdf" },
      countryCode: "US",
    });
    expect(started).toEqual({ taskId: "tf-1" });
    await browser.settle();
    expect(calls[0]?.url).toBe("https://api.browser.tinyfish.ai");
    expect(calls[0]?.key).toBe("tf_test");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      url: "https://jobs.example/nurse",
      timeout_seconds: 600,
      proxy_config: { enabled: true, country_code: "US" },
    });
    expect(socket).toBe("wss://cdp.tinyfish.ai/tf-1");
    expect(sleeps).toContain(2_000);
    expect(sentFile).toMatchObject({ name: "AdaLovelace.pdf", mimeType: "application/pdf" });
    expect([...(sentFile as UploadFile | null)?.buffer ?? []]).toEqual([1, 2, 3, 4]);
    expect(page.uploaded).toEqual([["cv", "AdaLovelace.pdf"]]);
    const held = await browser.applicationRun("tf-1");
    expect(held?.status).toBe("COMPLETED");
    expect(held?.result).toMatchObject({ submitted: false, ready: true, step: "confirm" });
    expect(await browser.confirmationImage("tf-1")).toEqual(JPEG);
    expect(calls.filter((call) => call.method === "DELETE")).toEqual([]);
    const submitted = await browser.submitFilled("tf-1");
    expect(submitted?.status).toBe("COMPLETED");
    expect(submitted?.result).toMatchObject({ submitted: true });
    const deleted = calls.filter((call) => call.method === "DELETE");
    expect(deleted.map((call) => call.url)).toEqual(["https://api.browser.tinyfish.ai/tf-1"]);
    expect(deleted[0]?.key).toBe("tf_test");
  });

  it("waits for Retry-After on 429, backs off without it, and stops on 402", async () => {
    const sleeps: number[] = [];
    const { calls, fetchImpl } = recorder((call, index) => {
      if (call.method === "DELETE") return new Response(null, { status: 204 });
      if (index === 0) return new Response("busy", { status: 429, headers: { "Retry-After": "3" } });
      if (index === 1) return new Response("busy", { status: 503 });
      return created("tf-2");
    });
    const browser = new TinyFishBrowser({
      apiKey: "tf_test",
      log: silentLogger,
      timeoutMs: 60_000,
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      connect: async () => pageBrowser("<html>slow job</html>"),
    });
    expect(await browser.readPage("https://jobs.example/slow")).toBe("<html>slow job</html>");
    expect(sleeps.slice(0, 2)).toEqual([3_000, 2_000]);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(3);
    expect(JSON.parse(calls[2]?.body ?? "{}")).toEqual({ url: "https://jobs.example/slow", timeout_seconds: 60 });

    const broke = recorder(() => new Response("credits", { status: 402 }));
    const poor = new TinyFishBrowser({ apiKey: "tf_test", log: silentLogger, timeoutMs: 60_000, fetchImpl: broke.fetchImpl, sleep: async () => {} });
    expect(await poor.startApplication({ task: TASK, startUrl: "https://jobs.example" })).toBeNull();
    expect(broke.calls).toHaveLength(1);
    expect(poor.startFailure()).toBe("TinyFish browser create refused (HTTP 402, out of credits)");

    const keyless = new TinyFishBrowser({ apiKey: " ", log: silentLogger, timeoutMs: 60_000, fetchImpl: broke.fetchImpl, sleep: async () => {} });
    expect(await keyless.startApplication({ task: TASK, startUrl: "https://jobs.example" })).toBeNull();
    expect(keyless.startFailure()).toBe("TinyFish API key is empty");
    expect(broke.calls).toHaveLength(1);
  });

  it("falls back to Steel when TinyFish is out of credits, skips TinyFish for 30 minutes, and holds the fill for a good", async () => {
    let now = 1_000;
    const { calls, fetchImpl } = recorder(() =>
      new Response(JSON.stringify({ error: { code: "INSUFFICIENT_CREDITS", message: "Run not started" } }), { status: 403 }),
    );
    const steelOps: string[] = [];
    const steel = new SteelFillSessions({
      log: silentLogger,
      api: {
        async create() {
          steelOps.push("create");
          return { id: `st-${steelOps.length}` };
        },
        async release(id) {
          steelOps.push(`release ${id}`);
        },
        connectUrl: (id) => `wss://connect.steel.dev?sessionId=${id}`,
      },
      connect: async (url) => {
        steelOps.push(`connect ${url}`);
        return emptyBrowser();
      },
    });
    const page = confirmationPage();
    const browser = new TinyFishBrowser({
      apiKey: "tf_test",
      log: silentLogger,
      timeoutMs: 60_000,
      captchaWaitMs: 0,
      fetchImpl,
      sleep: async () => {},
      now: () => now,
      fallbacks: [steel],
      openPage: () => page,
    });
    const started = await browser.startApplication({
      task: TASK,
      startUrl: "https://jobs.ashbyhq.com/andela/1/application",
      cv: { bytes: new Uint8Array([1, 2]), fileName: "Ada.pdf", mime: "application/pdf" },
    });
    expect(started).toEqual({ taskId: "steel:st-1" });
    await browser.settle();
    expect(browser.tinyfishCoolingDown()).toBe(true);
    const held = await browser.applicationRun("steel:st-1");
    expect(held?.result).toMatchObject({ submitted: false, ready: true, step: "confirm" });
    expect(steelOps).toEqual(["create", "connect wss://connect.steel.dev?sessionId=st-1"]);
    const submitted = await browser.submitFilled("steel:st-1");
    expect(submitted?.result).toMatchObject({ submitted: true });
    expect(steelOps.at(-1)).toBe("release st-1");
    expect(calls.filter((call) => call.method === "DELETE")).toEqual([]);

    // Inside the cooldown TinyFish is not called again; after it, TinyFish is tried first again.
    await browser.startApplication({ task: TASK, startUrl: "https://jobs.example/2" });
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(await browser.readPage("https://jobs.example/slow")).toBeNull();
    expect(calls).toHaveLength(1);
    now += TINYFISH_COOLDOWN_MS + 1;
    await browser.startApplication({ task: TASK, startUrl: "https://jobs.example/3" });
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(2);
    await browser.settle();
  });

  it("names every browser that failed when no fallback opens one", async () => {
    const { fetchImpl } = recorder(() => new Response("credits", { status: 402 }));
    const steel = new SteelFillSessions({
      log: silentLogger,
      api: {
        async create() {
          throw Object.assign(new Error("limit"), { status: 429 });
        },
        async release() {},
        connectUrl: () => "",
      },
    });
    const browser = new TinyFishBrowser({ apiKey: "tf_test", log: silentLogger, timeoutMs: 60_000, fetchImpl, sleep: async () => {}, fallbacks: [steel] });
    expect(await browser.startApplication({ task: TASK, startUrl: "https://jobs.example" })).toBeNull();
    expect(browser.startFailure()).toBe("TinyFish browser create refused (HTTP 402, out of credits); steel: Steel session create failed (HTTP 429)");
    expect(await browser.startApplication({ task: TASK, startUrl: "https://jobs.example" })).toBeNull();
    expect(browser.startFailure()).toMatch(/^TinyFish is out of credits \(skipped for 30 more min\); steel:/);
  });

  it("keeps at most five sessions open and starts the sixth after one is deleted", async () => {
    let open = 0;
    let peak = 0;
    let unblock: () => void = () => {};
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const { calls, fetchImpl } = recorder((call, index) => {
      if (call.method === "DELETE") {
        open -= 1;
        return new Response(null, { status: 204 });
      }
      open += 1;
      peak = Math.max(peak, open);
      return created(`tf-${index}`);
    });
    const browser = new TinyFishBrowser({
      apiKey: "tf_test",
      log: silentLogger,
      timeoutMs: 60_000,
      fetchImpl,
      sleep: async () => {},
      connect: async () => {
        await blocked;
        return pageBrowser("<html></html>");
      },
    });
    const reads = Array.from({ length: 6 }, (_, index) => browser.readPage(`https://jobs.example/${index}`));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(5);
    unblock();
    await Promise.all(reads);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(6);
    expect(peak).toBe(5);
    expect(open).toBe(0);
  });

  it("retries a DELETE that was not confirmed, stops on 404, and marks a broken session failed", async () => {
    const deletes: number[] = [];
    const { fetchImpl } = recorder((call) => {
      if (call.method === "POST") return created("tf-9");
      deletes.push(deletes.length);
      return deletes.length === 1 ? new Response("later", { status: 503, headers: { "Retry-After": "1" } }) : new Response(null, { status: 404 });
    });
    const sleeps: number[] = [];
    const browser = new TinyFishBrowser({
      apiKey: "tf_test",
      log: silentLogger,
      timeoutMs: 60_000,
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      connect: async () => {
        throw new Error("cdp down");
      },
    });
    expect(await browser.startApplication({ task: TASK, startUrl: "https://jobs.example/nurse" })).toEqual({ taskId: "tf-9" });
    await browser.settle();
    expect((await browser.applicationRun("tf-9"))?.status).toBe("FAILED");
    expect(await browser.confirmationImage("tf-9")).toBeNull();
    expect(deletes).toHaveLength(2);
    expect(sleeps).toEqual([1_000]);
  });

  it("clicks Apply and returns the employer tab", async () => {
    const { fetchImpl } = recorder((call) => {
      if (call.method === "DELETE") return new Response(null, { status: 204 });
      return created("tf-apply");
    });
    const browser = new TinyFishBrowser({
      apiKey: "tf_test",
      log: silentLogger,
      timeoutMs: 60_000,
      fetchImpl,
      sleep: async () => {},
      connect: async () => applyClickBrowser(),
    });
    expect(await browser.captureApplyUrl("https://ie.linkedin.com/jobs/view/business-analyst-4479081798")).toBe(
      "https://kpmgireland.avature.net/careers/JobDetail/Business-Analyst-Cork/4479",
    );
  });

  it("stays off without a key", async () => {
    const { calls, fetchImpl } = recorder(() => created("never"));
    const browser = new TinyFishBrowser({ apiKey: " ", log: silentLogger, timeoutMs: 60_000, fetchImpl });
    expect(await browser.startApplication({ task: TASK, startUrl: "https://jobs.example" })).toBeNull();
    expect(await browser.readPage("https://jobs.example")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("clamps timeout_seconds to what the API accepts", () => {
    expect(timeoutSeconds(0)).toBe(5);
    expect(timeoutSeconds(10 * 60_000)).toBe(600);
    expect(timeoutSeconds(1_500)).toBe(5);
    expect(timeoutSeconds(10_001)).toBe(11);
    expect(timeoutSeconds(30 * 86_400_000)).toBe(86_400);
  });
});

describe("gate", () => {
  it("reads Retry-After seconds and dates, capped at a minute", () => {
    expect(retryAfterMs("2")).toBe(2_000);
    expect(retryAfterMs("600")).toBe(60_000);
    expect(retryAfterMs(new Date(10_000).toUTCString(), 4_000)).toBe(6_000);
    expect(retryAfterMs("soon")).toBeNull();
    expect(retryAfterMs(null)).toBeNull();
    expect([0, 1, 2, 10].map(backoffMs)).toEqual([1_000, 2_000, 4_000, 30_000]);
  });

  it("lets waiters in order and ignores a second finish", async () => {
    const gate = new SlotGate(1);
    await gate.acquire();
    gate.hold("a");
    const order: string[] = [];
    const second = gate.acquire().then(() => order.push("b"));
    const third = gate.acquire().then(() => order.push("c"));
    gate.finish("a");
    gate.finish("a");
    await second;
    expect(order).toEqual(["b"]);
    gate.abandon();
    await third;
    expect(order).toEqual(["b", "c"]);
  });
});

function applyClickBrowser(): CdpBrowser {
  const employer = "https://kpmgireland.avature.net/careers/JobDetail/Business-Analyst-Cork/4479";
  let current = "https://ie.linkedin.com/jobs/view/business-analyst-4479081798";
  const popup = { url: () => employer };
  const page = {
    async goto() {
      return null;
    },
    url: () => current,
    context: () => ({
      on() {},
      pages: () => [page, popup],
    }),
    async waitForEvent() {
      return popup;
    },
    async waitForTimeout() {},
    locator: () => ({
      count: async () => 1,
      nth: () => ({
        async innerText() {
          return "Apply";
        },
        async click() {
          current = employer;
        },
      }),
    }),
  };
  return { contexts: () => [{ pages: () => [page as unknown as Page] }], close: async () => {} };
}

function pageBrowser(html: string): CdpBrowser {
  const page = {
    async goto() {
      return null;
    },
    async content() {
      return html;
    },
  } as unknown as Page;
  return { contexts: () => [{ pages: () => [page] }], close: async () => {} };
}

function confirmationPage(): SteelPage & { uploaded: Array<[string, string]> } {
  const uploaded: Array<[string, string]> = [];
  let text = "Nurse application";
  return {
    uploaded,
    async goto() {},
    url: () => "https://jobs.example/nurse",
    async text() {
      return text;
    },
    async fields() {
      return [
        { id: "email", kind: "email", label: "Email", required: true },
        { id: "cv", kind: "file", label: "CV", required: true },
      ];
    },
    async fill() {},
    async select() {},
    async upload(id, filePath) {
      uploaded.push([id, filePath]);
    },
    async check() {},
    async click() {
      text = "Thank you for applying. Your application has been received.";
      return true;
    },
    async screenshot() {
      return JPEG;
    },
    async wait() {},
  };
}
