import { describe, expect, it } from "vitest";

import { hashUser, isCommunityGroup, recentDays, utcDay } from "./traffic.js";

describe("community groups", () => {
  it("treats an announcement or a linked group as a community", () => {
    expect(isCommunityGroup(null)).toBe(false);
    expect(isCommunityGroup({})).toBe(false);
    expect(isCommunityGroup({ isCommunity: false, linkedParent: "" })).toBe(false);
    expect(isCommunityGroup({ isCommunity: true })).toBe(true);
    expect(isCommunityGroup({ isCommunityAnnounce: true })).toBe(true);
    expect(isCommunityGroup({ linkedParent: "120363000@g.us" })).toBe(true);
  });
});

describe("traffic days", () => {
  it("uses UTC days and includes today in the last seven", () => {
    const at = Date.UTC(2026, 9, 14, 23);
    expect(utcDay(at)).toBe("2026-10-14");
    expect(recentDays(at)).toEqual([
      "2026-10-08",
      "2026-10-09",
      "2026-10-10",
      "2026-10-11",
      "2026-10-12",
      "2026-10-13",
      "2026-10-14",
    ]);
  });

  it("changes the stored hash when the salt changes", () => {
    const jid = "2348023008587@s.whatsapp.net";
    expect(hashUser(jid, "a")).toBe(hashUser(jid, "a"));
    expect(hashUser(jid, "a")).not.toBe(hashUser(jid, "b"));
    expect(hashUser(jid, "a")).not.toContain("2348023008587");
  });
});
