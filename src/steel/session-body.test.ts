import { describe, expect, it } from "vitest";

import { silentLogger } from "../types.js";
import { SteelClient, steelPaidFromEnv, steelSessionBody, steelSessionTimeoutFromEnv, type SteelCreateBody, type SteelGateway } from "./client.js";

function recordingGateway(bodies: SteelCreateBody[], fail?: (body: SteelCreateBody) => Error | null): SteelGateway {
  return {
    async create(body) {
      bodies.push(body);
      const error = fail?.(body);
      if (error) throw error;
      return { id: "sess-x", sessionViewerUrl: "https://viewer.steel.dev/s/sess-x" };
    },
    async release() {},
    async captchaStatus() {
      return [];
    },
    async upload() {
      return "/files/cv.pdf";
    },
  } as SteelGateway;
}

describe("Steel session settings", () => {
  it("defaults the session timeout to 15 minutes and reads STEEL_SESSION_TIMEOUT_MS", () => {
    expect(steelSessionTimeoutFromEnv({})).toBe(900_000);
    expect(steelSessionTimeoutFromEnv({ STEEL_SESSION_TIMEOUT_MS: "600000" })).toBe(600_000);
    expect(steelSessionTimeoutFromEnv({ STEEL_SESSION_TIMEOUT_MS: "nope" })).toBe(900_000);
  });

  it("reads STEEL_PAID as a flag", () => {
    expect(steelPaidFromEnv({})).toBe(false);
    expect(steelPaidFromEnv({ STEEL_PAID: "0" })).toBe(false);
    expect(steelPaidFromEnv({ STEEL_PAID: "false" })).toBe(false);
    expect(steelPaidFromEnv({ STEEL_PAID: "1" })).toBe(true);
    expect(steelPaidFromEnv({ STEEL_PAID: "true" })).toBe(true);
  });

  it("omits proxy and captcha solving unless paid", () => {
    expect(steelSessionBody(900_000, false)).not.toHaveProperty("useProxy");
    expect(steelSessionBody(900_000, false)).not.toHaveProperty("solveCaptcha");
    expect(steelSessionBody(900_000, true)).toMatchObject({ useProxy: true, solveCaptcha: true });
  });

  it("creates a free session with the configured timeout and never sends paid options", async () => {
    const bodies: SteelCreateBody[] = [];
    const client = new SteelClient({ apiKey: "k", log: silentLogger, timeoutMs: 30 * 60_000, sessionTimeoutMs: 900_000, paid: false, gateway: recordingGateway(bodies), connect: async () => ({ contexts: () => [{ pages: () => [] }], close: async () => {} }) as never, openPage: () => ({}) as never });
    await client.openSignIn({ startUrl: "https://jobs.example/login" });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.timeout).toBe(900_000);
    expect(bodies[0]).not.toHaveProperty("useProxy");
    expect(bodies[0]).not.toHaveProperty("solveCaptcha");
  });

  it("keeps the same timeout on the paid retry and drops paid options there", async () => {
    const { APIError } = await import("steel-sdk");
    const bodies: SteelCreateBody[] = [];
    const gateway = recordingGateway(bodies, (body) => (body.useProxy ? new APIError(403, { message: "needs paid balance" }, "Forbidden", undefined) : null));
    const client = new SteelClient({ apiKey: "k", log: silentLogger, timeoutMs: 60_000, sessionTimeoutMs: 900_000, paid: true, gateway, connect: async () => ({ contexts: () => [{ pages: () => [] }], close: async () => {} }) as never, openPage: () => ({}) as never });
    await client.openSignIn({ startUrl: "https://jobs.example/login" });
    expect(bodies).toHaveLength(2);
    expect(bodies.map((body) => body.timeout)).toEqual([900_000, 900_000]);
    expect(bodies[1]).not.toHaveProperty("useProxy");
    expect(bodies[1]).not.toHaveProperty("solveCaptcha");
  });
});
