import { describe, expect, it } from "vitest";

import { DuplicateFilter, OutboundGate, RateLimiter } from "./rate-limit.js";

describe("RateLimiter", () => {
  it("warns once and then stays silent until the window passes", () => {
    const limiter = new RateLimiter();
    expect(limiter.check("user", 2, 1_000, 0)).toBe("allow");
    expect(limiter.check("user", 2, 1_000, 10)).toBe("allow");
    expect(limiter.check("user", 2, 1_000, 20)).toBe("warn");
    expect(limiter.check("user", 2, 1_000, 30)).toBe("silent");
    expect(limiter.check("user", 2, 1_000, 1_100)).toBe("allow");
  });
});

describe("OutboundGate", () => {
  it("keeps a gap and defers sends that would exceed the window", () => {
    const gate = new OutboundGate(1_500, 2, 60_000);
    expect(gate.reserve(10_000)).toBe(10_000);
    expect(gate.reserve(10_100)).toBe(11_500);
    expect(gate.reserve(11_500)).toBe(70_000);
  });
});

describe("DuplicateFilter", () => {
  it("drops a repeated message id and a repeated command inside the window", () => {
    const filter = new DuplicateFilter();
    expect(filter.rememberId("abc", 0)).toBe(true);
    expect(filter.rememberId("abc", 1_000)).toBe(false);
    expect(filter.rememberText("jobs", 0, 5_000)).toBe(true);
    expect(filter.rememberText("jobs", 1_000, 5_000)).toBe(false);
    expect(filter.rememberText("jobs", 6_000, 5_000)).toBe(true);
  });
});
