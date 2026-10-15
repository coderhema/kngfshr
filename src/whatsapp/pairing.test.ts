import { describe, expect, it } from "vitest";

import {
  clearUnregisteredIdentity,
  formatPairingCode,
  normalizePairingPhone,
  pickWaVersion,
} from "./pairing.js";

describe("pairing helpers", () => {
  it("keeps an E.164 number and drops a trunk zero after the country code", () => {
    expect(normalizePairingPhone("+234 802 300 8587")).toBe("2348023008587");
    expect(normalizePairingPhone("23408023008587")).toBe("2348023008587");
    expect(normalizePairingPhone("4407123456789")).toBe("447123456789");
    expect(normalizePairingPhone("330612345678")).toBe("33612345678");
    expect(normalizePairingPhone("270821234567")).toBe("27821234567");
  });

  it("formats an 8-character code the way the phone shows it", () => {
    expect(formatPairingCode("abcd12ef")).toBe("ABCD-12EF");
    expect(formatPairingCode("ABCD-12EF")).toBe("ABCD-12EF");
    expect(formatPairingCode("short")).toBe("short");
  });

  it("forgets a half-finished login and keeps a registered session", () => {
    const unfinished = { registered: false, me: { id: "2348023008587@s.whatsapp.net" }, pairingCode: "ABCD1234" };
    expect(clearUnregisteredIdentity(unfinished)).toBe(true);
    expect(unfinished.me).toBeUndefined();
    expect(unfinished.pairingCode).toBeUndefined();

    const registered = { registered: true, me: { id: "2348023008587@s.whatsapp.net" }, pairingCode: undefined };
    expect(clearUnregisteredIdentity(registered)).toBe(false);
    expect(registered.me?.id).toBe("2348023008587@s.whatsapp.net");
  });

  it("prefers the live WhatsApp web revision over the Baileys pin", () => {
    expect(
      pickWaVersion(
        { version: [2, 3000, 1050302056], isLatest: true },
        { version: [2, 3000, 1043857760], isLatest: true },
      ),
    ).toEqual({ version: [2, 3000, 1050302056], source: "web.whatsapp.com" });
    expect(
      pickWaVersion(
        { version: [2, 3000, 1], isLatest: false },
        { version: [2, 3000, 1043857760], isLatest: true },
      ),
    ).toEqual({ version: [2, 3000, 1043857760], source: "baileys" });
    expect(pickWaVersion({ version: [], isLatest: false }, { version: [], isLatest: false }).version).toBeUndefined();
  });
});
