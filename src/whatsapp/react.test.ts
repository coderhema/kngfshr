import { describe, expect, it } from "vitest";

import { reactionFor } from "./react.js";

describe("reactionFor", () => {
  it("picks one natural reaction and stays quiet on menus", () => {
    expect(reactionFor("!jobs nurse in Lagos")).toBe("👀");
    expect(reactionFor("apply to this https://jobs.example/role")).toBe("👀");
    expect(reactionFor("thanks")).toBe("❤️");
    expect(reactionFor("I got the job")).toBe("🎉");
    expect(reactionFor("yes")).toBeNull();
    expect(reactionFor("!help")).toBeNull();
    expect(reactionFor("confirm")).toBeNull();
  });
});
