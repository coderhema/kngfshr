import { describe, expect, it } from "vitest";
import { isKeyDump, installLogFilter } from "./log-filter.js";

describe("log filter", () => {
  it("drops libsignal session dumps and keeps app logs", () => {
    expect(isKeyDump(["Closing session:", { a: 1 }])).toBe(true);
    expect(isKeyDump(["Removing old closed session:"])).toBe(true);
    expect(isKeyDump([{ currentRatchet: { rootKey: "x" } }])).toBe(true);
    expect(isKeyDump(["info WhatsApp connected."])).toBe(false);
    const lines: unknown[][] = [];
    const fake = { log: (...a: unknown[]) => lines.push(a), info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, trace: () => {} } as unknown as Console;
    installLogFilter(fake);
    fake.log("Closing open session in favor of incoming prekey bundle");
    fake.log("app line");
    expect(lines).toEqual([["app line"]]);
  });
});
