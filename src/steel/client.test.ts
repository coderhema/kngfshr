import { APIError } from "steel-sdk";
import { describe, expect, it } from "vitest";

import { silentLogger } from "../types.js";
import { SteelClient, steelConnectUrl, steelLiveUrl, steelSessionBody, steelSignInBlocked, type SteelCreateBody, type SteelGateway, type SteelSessionRecord } from "./client.js";
import type { SteelPage } from "./fill.js";

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0xd9]);

describe("SteelClient", () => {
  it("only opens sign-in pages, and makes no call when the key is empty", async () => {
    let called = 0;
    const warnings: string[] = [];
    const quiet = new SteelClient({
      apiKey: "  ",
      log: {
        info() {},
        warn(message) {
          warnings.push(message);
        },
        error() {},
      },
      timeoutMs: 60_000,
      gateway: countingGateway(() => {
        called += 1;
      }),
    });
    expect(await quiet.openSignIn({ startUrl: "https://jobs.example/login" })).toBeNull();
    expect(called).toBe(0);
    expect(warnings).toEqual(["Steel sign-in skipped: missing STEEL_API_KEY."]);
    expect("startApplication" in quiet).toBe(false);
    expect("readPage" in quiet).toBe(false);
  });

  it("uploads the CV into the held session and fills with that session path", async () => {
    const calls: Array<{ url: string; method: string; body: string; key: string | null }> = [];
    const page = confirmationPage();
    const client = new SteelClient({
      apiKey: "steel_test",
      log: silentLogger,
      timeoutMs: 10 * 60_000,
      captchaWaitMs: 0,
      gateway: {
        async create(body) {
          calls.push({ url: "https://api.steel.dev/v1/sessions", method: "POST", body: JSON.stringify(body), key: "steel_test" });
          return { id: "sess-1", sessionViewerUrl: "https://viewer.steel.dev/s/sess-1" };
        },
        async release() {
          calls.push({ url: "https://api.steel.dev/v1/sessions/sess-1/release", method: "POST", body: "", key: "steel_test" });
        },
        async captchaStatus() {
          return [];
        },
        async upload() {
          return "/files/Ada.pdf";
        },
      },
      connect: async () => ({ contexts: () => [{ pages: () => [] }], close: async () => {} }),
      openPage: () => page,
    });
    expect(await client.openSignIn({ startUrl: "https://jobs.example/nurse" })).toMatchObject({ sessionId: "sess-1" });
    const created = calls.find((call) => call.url.endsWith("/v1/sessions"));
    expect(JSON.parse(created?.body ?? "{}")).toMatchObject(steelSessionBody(900_000, false));
    expect(created?.key).toBe("steel_test");
    expect(
      await client.fillHeld({
        sessionId: "sess-1",
        task: "Use only these details:\n- Full name: Ada Lovelace\n- Email: ada@university.edu\n- Phone: +2348012345678",
        cv: { bytes: new Uint8Array([1, 2, 3, 4]), fileName: "Ada.pdf", mime: "application/pdf" },
      }),
    ).toBe("filled");
    expect(page.uploaded).toEqual([["cv", "/files/Ada.pdf"]]);
    await client.closeSignIn("sess-1");
    expect(calls.some((call) => call.url.endsWith("/release") && call.method === "POST")).toBe(true);
    expect(await client.signInState("sess-1")).toBe("closed");
  });

  it("keeps a sign-in session open, strips the live URL, and never logs the password or websocket", async () => {
    const warnings: string[] = [];
    const calls: string[] = [];
    let socket = "";
    const page = switchingPage();
    const client = new SteelClient({
      apiKey: "steel_test",
      log: {
        info() {},
        warn(message) {
          warnings.push(message);
        },
        error(message) {
          warnings.push(message);
        },
      },
      timeoutMs: 10 * 60_000,
      captchaWaitMs: 0,
      gateway: sessionGateway("sess-live", { debugUrl: "https://viewer.steel.dev/s/sess-live?apiKey=steel_test&interactive=false" }, calls),
      connect: async (websocketUrl) => {
        socket = websocketUrl;
        return { contexts: () => [{ pages: () => [] }], close: async () => {} };
      },
      openPage: () => page,
    });
    const opened = await client.openSignIn({ startUrl: "https://wd5.myworkday.com/login" });
    expect(opened?.sessionId).toBe("sess-live");
    expect(opened?.liveUrl).toBe("https://viewer.steel.dev/s/sess-live?interactive=true");
    expect(opened?.liveUrl).not.toContain("steel_test");
    expect(opened?.liveUrl).not.toContain("apiKey");
    expect(socket).toBe(steelConnectUrl("sess-live", "steel_test"));
    expect(calls.some((call) => call.endsWith("/release"))).toBe(false);
    expect(await client.signInState("sess-live")).toBe("waiting");
    page.mode = "form";
    expect(await client.signInState("sess-live")).toBe("ready");
    expect(
      await client.fillHeld({
        sessionId: "sess-live",
        task: "Use only these details:\n- Full name: Ada Lovelace\n- Email: ada@university.edu\n- Phone: +2348012345678",
      }),
    ).toBe("filled");
    expect(page.filled).toEqual([["email", "ada@university.edu"]]);
    expect(page.clicked).toEqual([]);
    page.mode = "done";
    const submitted = await client.submitHeld("sess-live");
    expect(submitted?.status).toBe("COMPLETED");
    const result = submitted?.result as { submitted?: boolean };
    expect(result.submitted).toBe(true);
    expect(await client.confirmationImage("sess-live")).toEqual(JPEG);
    expect(await client.signInState("sess-live")).toBe("closed");
    expect(calls.some((call) => call.includes("/release"))).toBe(true);
    const logged = warnings.join("\n");
    expect(logged).not.toContain("hunter2");
    expect(logged).not.toContain("wss://");
    expect(logged).not.toContain("apiKey");
  });

  it("releases a sign-in session that fails to connect and logs no URL", async () => {
    const warnings: string[] = [];
    const released: string[] = [];
    const client = new SteelClient({
      apiKey: "steel_test",
      log: {
        info() {},
        warn(message) {
          warnings.push(message);
        },
        error(message) {
          warnings.push(message);
        },
      },
      timeoutMs: 60_000,
      gateway: sessionGateway("sess-bad", {}, released),
      connect: async () => {
        throw new Error("wss://connect.steel.dev?apiKey=steel_test password=hunter2");
      },
    });
    expect(await client.openSignIn({ startUrl: "https://jobs.example/login" })).toBeNull();
    expect(released).toEqual(["POST https://api.steel.dev/v1/sessions/sess-bad/release"]);
    expect(warnings).toEqual(["Steel sign-in skipped: session create error."]);
  });

  it("logs a session create error when Steel rejects the session, and a timeout when the page does not open", async () => {
    const warnings: string[] = [];
    const rejected = new SteelClient({
      apiKey: "steel_test",
      log: {
        info() {},
        warn(message) {
          warnings.push(message);
        },
        error() {},
      },
      timeoutMs: 60_000,
      paid: true,
      gateway: rejectingGateway(403, "plan does not include proxy"),
    });
    expect(await rejected.openSignIn({ startUrl: "https://jobs.example/login" })).toBeNull();
    expect(warnings.some((line) => line.includes("status=403"))).toBe(true);
    expect(warnings.some((line) => line.includes("retrying without proxy"))).toBe(true);
    expect(warnings.some((line) => line === "Steel sign-in skipped: HTTP 403.")).toBe(true);
    expect(rejected.signInBlockReason()).toBe("HTTP 403");
    expect(warnings.join("\n")).not.toContain("steel_test");

    warnings.length = 0;
    const slow = new SteelClient({
      apiKey: "steel_test",
      log: {
        info() {},
        warn(message) {
          warnings.push(message);
        },
        error() {},
      },
      timeoutMs: 60_000,
      gateway: sessionGateway("sess-slow"),
      connect: async () => ({ contexts: () => [{ pages: () => [] }], close: async () => {} }),
      openPage: () => {
        const page = confirmationPage();
        page.goto = async () => {
          const error = new Error("page.goto: Timeout 30000ms exceeded");
          error.name = "TimeoutError";
          throw error;
        };
        return page;
      },
    });
    expect(await slow.openSignIn({ startUrl: "https://jobs.example/login" })).toBeNull();
    expect(warnings).toContain("Steel sign-in skipped: timeout.");
  });

  it("treats a Cloudflare wall as a clean 403 and still opens a LinkedIn sign-in page", async () => {
    const warnings: string[] = [];
    const released: string[] = [];
    const log = {
      info() {},
      warn(message: string) {
        warnings.push(message);
      },
      error() {},
    };
    const wall = new SteelClient({
      apiKey: "steel_test",
      log,
      timeoutMs: 60_000,
      gateway: sessionGateway("sess-cf", {}, released),
      connect: async () => ({ contexts: () => [{ pages: () => [] }], close: async () => {} }),
      openPage: () => textPage("Just a moment... Cloudflare cf-browser-verification RAY-SECRET-991"),
    });
    expect(await wall.openSignIn({ startUrl: "https://www.linkedin.com/login" })).toBeNull();
    expect(wall.signInBlockReason()).toBe("Cloudflare 403");
    expect(warnings).toContain("Steel sign-in skipped: Cloudflare 403.");
    expect(warnings.join("\n")).not.toContain("RAY-SECRET-991");
    expect(warnings.join("\n")).not.toContain("steel_test");
    expect(released).toEqual(["POST https://api.steel.dev/v1/sessions/sess-cf/release"]);

    warnings.length = 0;
    released.length = 0;
    const thrown = new SteelClient({
      apiKey: "steel_test",
      log,
      timeoutMs: 60_000,
      gateway: sessionGateway("sess-goto", {}, released),
      connect: async () => ({ contexts: () => [{ pages: () => [] }], close: async () => {} }),
      openPage: () => {
        const page = textPage("Sign in");
        page.goto = async () => {
          throw new Error("page.goto: 403 <html>cf-ray RAY-GOTO-991 Attention Required</html>");
        };
        return page;
      },
    });
    expect(await thrown.openSignIn({ startUrl: "https://www.linkedin.com/login" })).toBeNull();
    expect(thrown.signInBlockReason()).toBe("Cloudflare 403");
    expect(warnings).toContain("Steel sign-in skipped: Cloudflare 403.");
    expect(warnings.join("\n")).not.toContain("RAY-GOTO-991");
    expect(warnings.join("\n")).not.toContain("<html>");
    expect(released).toEqual(["POST https://api.steel.dev/v1/sessions/sess-goto/release"]);

    warnings.length = 0;
    const api = new SteelClient({
      apiKey: "steel_test",
      log,
      timeoutMs: 60_000,
      gateway: cloudflareGateway(),
    });
    expect(await api.openSignIn({ startUrl: "https://www.linkedin.com/login" })).toBeNull();
    expect(api.signInBlockReason()).toBe("Cloudflare 403");
    expect(warnings).toContain("Steel sign-in skipped: Cloudflare 403.");
    expect(warnings.join("\n")).not.toContain("RAY-API-991");

    const linkedin = new SteelClient({
      apiKey: "steel_test",
      log,
      timeoutMs: 60_000,
      gateway: sessionGateway("sess-li", { sessionViewerUrl: "https://viewer.steel.dev/s/sess-li?interactive=true" }),
      connect: async () => ({ contexts: () => [{ pages: () => [] }], close: async () => {} }),
      openPage: () => textPage("Sign in\nEmail or phone\nPassword"),
    });
    expect(await linkedin.openSignIn({ startUrl: "https://www.linkedin.com/login" })).toMatchObject({
      sessionId: "sess-li",
      liveUrl: "https://viewer.steel.dev/s/sess-li?interactive=true",
    });
    expect(linkedin.signInBlockReason()).toBe("");
    expect(steelSignInBlocked("Cloudflare 403")).toBe(true);
    expect(steelSignInBlocked("HTTP 403")).toBe(true);
    expect(steelSignInBlocked("session create error")).toBe(false);
  });
});

describe("steelLiveUrl", () => {
  it("drops credentials and secret query keys, and forces interactive", () => {
    const url = steelLiveUrl("sess-9", {
      sessionViewerUrl: "https://user:hunter2@viewer.steel.dev/s/sess-9?apiKey=steel_test&token=abc&interactive=false",
    });
    expect(url.startsWith("https://viewer.steel.dev/")).toBe(true);
    expect(url).not.toContain("hunter2");
    expect(url).not.toContain("steel_test");
    expect(url).not.toContain("apiKey");
    expect(url).not.toContain("token=");
    expect(url).toContain("interactive=true");
    expect(steelLiveUrl("sess 1", {})).toBe("https://api.steel.dev/v1/sessions/debug?sessionId=sess%201&interactive=true");
    expect(steelLiveUrl("s", { debugUrl: "javascript:alert(1)" })).toContain("sessionId=s");
  });
});

function countingGateway(onCreate: () => void): SteelGateway {
  return {
    async create() {
      onCreate();
      return { id: "unused" };
    },
    async release() {},
    async captchaStatus() {
      return [];
    },
    async upload() {
      return "";
    },
  };
}

function sessionGateway(id: string, extra: Partial<SteelSessionRecord> = {}, released?: string[]): SteelGateway {
  return {
    async create() {
      return { id, ...extra };
    },
    async release() {
      released?.push(`POST https://api.steel.dev/v1/sessions/${id}/release`);
    },
    async captchaStatus() {
      return [];
    },
    async upload() {
      return "";
    },
  };
}

function rejectingGateway(status: number, message: string): SteelGateway {
  return {
    async create(body: SteelCreateBody) {
      if (body.useProxy || body.solveCaptcha) throw new APIError(status, { message }, "Forbidden", undefined);
      throw new APIError(status, { message: "still forbidden" }, "Forbidden", undefined);
    },
    async release() {},
    async captchaStatus() {
      return [];
    },
    async upload() {
      return "";
    },
  };
}

function cloudflareGateway(): SteelGateway {
  return {
    async create() {
      throw new APIError(403, { message: "cloudflare error 1010 cf-ray RAY-API-991" }, "Forbidden", undefined);
    },
    async release() {},
    async captchaStatus() {
      return [];
    },
    async upload() {
      return "";
    },
  };
}

function switchingPage(): SteelPage & { filled: Array<[string, string]>; clicked: string[]; mode: "login" | "form" | "done" } {
  const filled: Array<[string, string]> = [];
  const clicked: string[] = [];
  const page: SteelPage & { filled: Array<[string, string]>; clicked: string[]; mode: "login" | "form" | "done" } = {
    filled,
    clicked,
    mode: "login",
    async goto() {},
    url() {
      return this.mode === "login" ? "https://wd5.myworkday.com/login" : "https://wd5.myworkday.com/apply";
    },
    async text() {
      if (this.mode === "login") return "Sign in to continue. Password hunter2";
      if (this.mode === "done") return "Thank you for applying. Your application has been received.";
      return "Application form";
    },
    async fields() {
      if (this.mode === "login") return [{ id: "pw", kind: "password", label: "Password", required: true }];
      return [{ id: "email", kind: "email", label: "Email", required: true }];
    },
    async fill(id, value) {
      filled.push([id, value]);
    },
    async select() {},
    async upload() {},
    async check() {},
    async click(pattern) {
      if (!pattern.test("Submit")) return false;
      clicked.push("Submit");
      this.mode = "done";
      return true;
    },
    async screenshot() {
      return JPEG;
    },
    async wait() {},
  };
  return page;
}

function textPage(body: string): SteelPage {
  return {
    async goto() {},
    url: () => "https://www.linkedin.com/login",
    async text() {
      return body;
    },
    async fields() {
      return [{ id: "session_key", kind: "text", label: "Email or phone", required: true }];
    },
    async fill() {},
    async select() {},
    async upload() {},
    async check() {},
    async click() {
      return false;
    },
    async screenshot() {
      return JPEG;
    },
    async wait() {},
  };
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
