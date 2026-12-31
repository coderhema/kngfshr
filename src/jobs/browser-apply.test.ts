import { describe, expect, it } from "vitest";

import { heldSessionId, sessionIdFor } from "./browser-apply.js";

describe("sessionIdFor", () => {
  it("unwraps every stored run prefix to the raw browser session id", () => {
    expect(sessionIdFor("st:tinybrowser:1", "fallback")).toBe("tinybrowser:1");
    expect(sessionIdFor("hf:tinybrowser:1", "fallback")).toBe("tinybrowser:1");
    expect(sessionIdFor("hq:tinybrowser:1", "fallback")).toBe("tinybrowser:1");
  });

  it("falls back to the live snapshot run id for plain markers like na:", () => {
    expect(sessionIdFor("na:", "tinybrowser:2")).toBe("tinybrowser:2");
    expect(sessionIdFor(null, "tinybrowser:3")).toBe("tinybrowser:3");
  });

  it("uses the fallback when the stored value has no known prefix", () => {
    expect(sessionIdFor("tinybrowser:1", "tinybrowser:2")).toBe("tinybrowser:2");
    expect(heldSessionId("hf:tinybrowser:1")).toBe("tinybrowser:1");
  });
});