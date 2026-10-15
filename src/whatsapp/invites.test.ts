import { describe, expect, it } from "vitest";

import { extractInviteCode } from "./invites.js";

describe("extractInviteCode", () => {
  it("reads a chat.whatsapp.com link, an invite path, or a bare code", () => {
    expect(extractInviteCode("https://chat.whatsapp.com/AbCdEfGh12")).toBe("AbCdEfGh12");
    expect(extractInviteCode("https://chat.whatsapp.com/invite/AbCdEfGh12/")).toBe("AbCdEfGh12");
    expect(extractInviteCode("AbCdEfGh12")).toBe("AbCdEfGh12");
    expect(extractInviteCode("https://example.com/AbCdEfGh12")).toBeNull();
    expect(extractInviteCode("not a link")).toBeNull();
  });
});
