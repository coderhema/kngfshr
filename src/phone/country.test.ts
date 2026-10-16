import { describe, expect, it } from "vitest";

import { parseCommand } from "../commands/parse.js";
import { signalsFromProfile } from "../opportunities/student.js";
import type { Profile } from "../types.js";
import { countryFromJid, countryFromPhone } from "./country.js";

describe("phone country", () => {
  it("reads an unambiguous calling code and skips shared ones", () => {
    expect(countryFromPhone("+2348012345678")).toBe("NG");
    expect(countryFromPhone("+44 7911 123456")).toBe("GB");
    expect(countryFromPhone("+919876543210")).toBe("IN");
    expect(countryFromPhone("+5511987654321")).toBe("BR");
    expect(countryFromPhone("+15551234567")).toBeNull();
    expect(countryFromPhone("+71234567890")).toBeNull();
    expect(countryFromJid("447911123456@s.whatsapp.net")).toBe("GB");
    expect(countryFromJid("15550002222@s.whatsapp.net")).toBeNull();
  });

  it("ranks from the phone country and does not turn that into a search filter", () => {
    const profile = {
      userJid: "447911123456@s.whatsapp.net",
      name: "Ada",
      email: "ada@university.edu",
      phone: "+447911123456",
      cvUrl: "",
      skills: "python",
      education: "masters",
      studyYear: null,
      field: "",
      basedCountry: "",
      nationality: "",
      workAuth: "unknown",
      wantsRemote: null,
      experience: "",
      school: "",
      graduationYear: null,
      city: "",
      links: "",
      cvToken: "",
      cvFileName: "",
      cvMime: "",
      updatedAt: 1,
    } satisfies Profile;
    expect(signalsFromProfile(profile).basedCountry).toBe("GB");
    expect(signalsFromProfile(null)).toMatchObject({ basedCountry: "", nationality: "" });
    const command = parseCommand("jobs nurse");
    expect(command).toMatchObject({ type: "jobs", country: null, location: "" });
    expect(parseCommand("jobs level:masters nurse")).toMatchObject({ type: "jobs", level: "masters" });
    expect(parseCommand("jobs level:diploma nurse")).toMatchObject({ type: "jobs", level: "diploma" });
    expect(parseCommand("jobs high school internship in London")).toMatchObject({
      type: "jobs",
      level: "high_school",
      country: "GB",
    });
  });
});
