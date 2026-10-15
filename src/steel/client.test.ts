import { describe, expect, it } from "vitest";

import { silentLogger } from "../types.js";
import { SteelClient, steelSocketUrl } from "./client.js";
import type { SteelPage } from "./fill.js";

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0xd9]);

describe("SteelClient", () => {
  it("creates a session for the apply time limit, drives the websocket, uploads the CV, and releases it", async () => {
    const calls: Array<{ url: string; method: string; body: string; key: string | null }> = [];
    let socket = "";
    const page = confirmationPage();
    const client = new SteelClient({
      apiKey: "steel_test",
      log: silentLogger,
      timeoutMs: 10 * 60_000,
      captchaWaitMs: 0,
      fetchImpl: async (url, init) => {
        const target = String(url);
        const headers = new Headers(init?.headers);
        calls.push({
          url: target,
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? init.body : "",
          key: headers.get("steel-api-key"),
        });
        if (target.endsWith("/v1/sessions") && init?.method === "POST") {
          return Response.json({ id: "sess-1", websocketUrl: "wss://connect.steel.dev?sessionId=sess-1" });
        }
        if (target.endsWith("/files")) {
          expect(init?.body).toBeInstanceOf(FormData);
          expect(headers.get("Content-Type")).toBeNull();
          return Response.json({ path: "/files/Ada.pdf" });
        }
        if (target.endsWith("/release")) return new Response(null, { status: 204 });
        return new Response("no", { status: 404 });
      },
      connect: async (websocketUrl) => {
        socket = websocketUrl;
        return { contexts: () => [{ pages: () => [] }], close: async () => {} };
      },
      openPage: () => page,
    });
    const started = await client.startApplication({
      task: "Use only these details:\n- Full name: Ada Lovelace\n- Email: ada@university.edu\n- Phone: +2348012345678",
      startUrl: "https://jobs.example/nurse",
      cv: { bytes: new Uint8Array([1, 2, 3, 4]), fileName: "Ada.pdf", mime: "application/pdf" },
    });
    expect(started).toEqual({ taskId: "sess-1" });
    await client.settle();
    const created = calls.find((call) => call.url.endsWith("/v1/sessions"));
    expect(JSON.parse(created?.body ?? "{}")).toEqual({ timeout: 600_000, solveCaptcha: true });
    expect(created?.key).toBe("steel_test");
    expect(socket).toBe(steelSocketUrl("wss://connect.steel.dev?sessionId=sess-1", "steel_test"));
    expect(page.uploaded).toEqual([["cv", "/files/Ada.pdf"]]);
    expect((await client.applicationRun("sess-1"))?.status).toBe("COMPLETED");
    expect(await client.confirmationImage("sess-1")).toEqual(JPEG);
    expect(calls.some((call) => call.url.endsWith("/release") && call.method === "POST")).toBe(true);
  });

  it("stays off when the key is empty and still releases a session when the browser fails", async () => {
    let called = 0;
    const quiet = new SteelClient({
      apiKey: "  ",
      log: silentLogger,
      timeoutMs: 60_000,
      fetchImpl: async () => {
        called += 1;
        return Response.json({});
      },
    });
    expect(await quiet.startApplication({ task: "Apply", startUrl: "https://jobs.example" })).toBeNull();
    expect(await quiet.readPage("https://jobs.example")).toBeNull();
    expect(called).toBe(0);

    const released: string[] = [];
    const broken = new SteelClient({
      apiKey: "steel_test",
      log: silentLogger,
      timeoutMs: 60_000,
      fetchImpl: async (url, init) => {
        const target = String(url);
        if (target.endsWith("/v1/sessions") && init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as { timeout: number };
          released.push(`create:${body.timeout}`);
          return Response.json({ id: "sess-2", websocketUrl: "wss://connect.steel.dev?sessionId=sess-2" });
        }
        if (target.endsWith("/release")) {
          released.push("release");
          return new Response(null, { status: 204 });
        }
        return new Response("no", { status: 404 });
      },
      connect: async () => {
        throw new Error("cdp down");
      },
    });
    expect(await broken.readPage("https://jobs.example/slow")).toBeNull();
    expect(released).toEqual(["create:60000", "release"]);

    const started = await broken.startApplication({ task: "Apply", startUrl: "https://jobs.example/nurse" });
    expect(started).toEqual({ taskId: "sess-2" });
    await broken.settle();
    expect((await broken.applicationRun("sess-2"))?.status).toBe("FAILED");
    expect(released.filter((item) => item === "release").length).toBeGreaterThanOrEqual(2);
  });
});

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
