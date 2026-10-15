import { describe, expect, it } from "vitest";

import { announcementAudience, announceGapMs, latestAnnouncement } from "./changelog.js";

const NOW = 1_700_000_000_000;

describe("announcements", () => {
  it("uses the latest changelog entry", () => {
    const latest = latestAnnouncement("## 2026-10-01\nOld.\n\n## 2026-10-15\nVoice notes.\n");
    expect(latest).toEqual({ version: "2026-10-15", text: "Voice notes." });
  });

  it("skips opt-outs and chats idle for 60 days", () => {
    const audience = announcementAudience(
      [
        { jid: "active@s.whatsapp.net", kind: "dm", lastSeen: NOW, updatesOff: false },
        { jid: "quiet@s.whatsapp.net", kind: "dm", lastSeen: NOW, updatesOff: true },
        { jid: "old@s.whatsapp.net", kind: "dm", lastSeen: NOW - 61 * 24 * 60 * 60 * 1000, updatesOff: false },
        { jid: "active@s.whatsapp.net", kind: "dm", lastSeen: NOW, updatesOff: false },
        { jid: "room@g.us", kind: "group", lastSeen: NOW - 1000, updatesOff: false },
      ],
      NOW,
    );
    expect(audience.send.map((chat) => chat.jid)).toEqual(["active@s.whatsapp.net", "room@g.us"]);
    expect(audience.skipped).toBe(2);
  });

  it("waits between 3 and 8 seconds", () => {
    expect(announceGapMs(0)).toBe(3_000);
    expect(announceGapMs(1)).toBe(8_000);
  });
});
