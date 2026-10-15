import { describe, expect, it } from "vitest";

import { nextReconnectDelay, shouldReconnect, statusCodeFrom, LOGGED_OUT_STATUS } from "./reconnect.js";

describe("reconnect", () => {
  it("stops after logout and backs off otherwise", () => {
    expect(shouldReconnect(LOGGED_OUT_STATUS)).toBe(false);
    expect(shouldReconnect(408)).toBe(true);
    expect(shouldReconnect(undefined)).toBe(true);
    expect(statusCodeFrom({ output: { statusCode: 408 } })).toBe(408);
    expect(statusCodeFrom(new Error("nope"))).toBeUndefined();
    expect(nextReconnectDelay(515, 4, 2_000, 60_000)).toBe(1_000);
    expect(nextReconnectDelay(408, 1, 2_000, 60_000)).toBe(2_000);
    expect(nextReconnectDelay(408, 3, 2_000, 60_000)).toBe(8_000);
    expect(nextReconnectDelay(408, 10, 2_000, 10_000)).toBe(10_000);
  });
});
