import { describe, expect, it } from "vitest";

import { startOfLagosDay, startOfUtcDay, startOfZonedDay, zonedStamp } from "../jobs/apply-queue.js";
import { quotaZoneFor, timeZoneForCountry, zonePlace } from "./zone.js";

const OWNER = "2348023008587@s.whatsapp.net";

describe("student time zones", () => {
  it("uses the country, then the phone, then UTC, and keeps Lagos for the owner", () => {
    expect(timeZoneForCountry("NG")).toBe("Africa/Lagos");
    expect(timeZoneForCountry("GB")).toBe("Europe/London");
    expect(timeZoneForCountry("IN")).toBe("Asia/Kolkata");
    expect(timeZoneForCountry("")).toBe("UTC");
    expect(timeZoneForCountry("ZZ")).toBe("UTC");
    expect(zonePlace("Africa/Lagos")).toBe("Lagos");
    expect(zonePlace("America/New_York")).toBe("New York");
    expect(zonePlace("UTC")).toBe("UTC");

    expect(
      quotaZoneFor({ userJid: "447911123456@s.whatsapp.net", country: "", phone: "+447911123456", ownerJid: OWNER, ownerPhone: "" }),
    ).toBe("Europe/London");
    expect(
      quotaZoneFor({ userJid: "15550002222@s.whatsapp.net", country: "", phone: "+15551234567", ownerJid: OWNER, ownerPhone: "" }),
    ).toBe("UTC");
    expect(
      quotaZoneFor({ userJid: OWNER, country: "US", phone: "+15551234567", ownerJid: OWNER, ownerPhone: "" }),
    ).toBe("Africa/Lagos");
  });

  it("resets the day in that zone and falls back to UTC", () => {
    const winter = Date.parse("2026-01-15T00:30:00.000Z");
    expect(startOfZonedDay(winter, "Africa/Lagos")).toBe(startOfLagosDay(winter));
    expect(startOfZonedDay(winter, "Europe/London")).toBe(startOfUtcDay(winter));
    expect(startOfZonedDay(winter, "UTC")).toBe(startOfUtcDay(winter));
    expect(startOfZonedDay(winter, "Not/AZone")).toBe(startOfUtcDay(winter));

    const summer = Date.parse("2026-07-15T00:30:00.000Z");
    expect(startOfZonedDay(summer, "Europe/London")).toBe(Date.parse("2026-07-14T23:00:00.000Z"));
    expect(zonedStamp(Date.parse("2026-10-14T22:30:00.000Z"), "Africa/Lagos")).toContain("23:30");
    expect(zonedStamp(Date.parse("2026-01-15T00:30:00.000Z"), "UTC")).toContain("00:30");
  });
});
