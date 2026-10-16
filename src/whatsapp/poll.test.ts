import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { choiceIdForVote, type PollOption } from "./interactive.js";
import { decodePollVote, encryptPollVote, jidForms, nextPollAction } from "./poll.js";

const SECRET = Uint8Array.from(randomBytes(32));
const POLL_ID = "POLLMSGID123";
const OPTIONS: PollOption[] = [
  { name: "Apply 2", id: "apply 2" },
  { name: "Confirm", id: "confirm" },
  { name: "Cancel", id: "cancel" },
];

function chosen(names: readonly string[], creator: string, voter: string, secret: Uint8Array = SECRET) {
  const encrypted = encryptPollVote({
    optionNames: names,
    pollCreatorJid: creator,
    pollMsgId: POLL_ID,
    pollEncKey: secret,
    voterJid: voter,
  });
  return encrypted;
}

function optionId(selected: readonly Uint8Array[]): string | null {
  return choiceIdForVote(selected, OPTIONS);
}

describe("poll votes", () => {
  it("recovers the option from a known secret and rejects a wrong key", () => {
    const creator = "15550001111@s.whatsapp.net";
    const voter = "15550002222@s.whatsapp.net";
    const encrypted = chosen(["Apply 2"], creator, voter);
    const decoded = decodePollVote({
      ...encrypted,
      pollMsgId: POLL_ID,
      pollEncKey: SECRET,
      creatorJids: [creator],
      voterJids: [voter],
    });
    expect(optionId(decoded?.selected ?? [])).toBe("apply 2");
    expect(decoded?.voterJid).toBe(voter);

    const wrong = decodePollVote({
      ...encrypted,
      pollMsgId: POLL_ID,
      pollEncKey: Uint8Array.from(randomBytes(32)),
      creatorJids: [creator],
      voterJids: [voter],
    });
    expect(wrong).toBeNull();
  });

  it("tries phone and LID forms, with and without a device suffix", () => {
    const phone = "15550001111@s.whatsapp.net";
    const device = "15550001111:1@s.whatsapp.net";
    const lid = "123456789@lid";
    const voterPhone = "15550002222@s.whatsapp.net";
    const voterLid = "998877@lid";
    const voterDevice = "15550002222:12@s.whatsapp.net";

    const fromLid = chosen(["Confirm"], lid, voterLid);
    const missed = decodePollVote({
      ...fromLid,
      pollMsgId: POLL_ID,
      pollEncKey: SECRET,
      creatorJids: [phone],
      voterJids: [voterPhone],
    });
    expect(missed).toBeNull();
    const found = decodePollVote({
      ...fromLid,
      pollMsgId: POLL_ID,
      pollEncKey: SECRET,
      creatorJids: [device, lid],
      voterJids: [voterPhone, voterLid],
    });
    expect(optionId(found?.selected ?? [])).toBe("confirm");
    expect(found?.voterJid).toBe(voterLid);

    const fromBare = chosen(["Cancel"], phone, voterPhone);
    const viaDevice = decodePollVote({
      ...fromBare,
      pollMsgId: POLL_ID,
      pollEncKey: SECRET,
      creatorJids: [device],
      voterJids: [voterDevice],
    });
    expect(optionId(viaDevice?.selected ?? [])).toBe("cancel");

    const fromDevice = chosen(["Apply 2"], device, voterDevice);
    const bareOnly = decodePollVote({
      ...fromDevice,
      pollMsgId: POLL_ID,
      pollEncKey: SECRET,
      creatorJids: [phone],
      voterJids: [voterPhone],
    });
    expect(bareOnly).toBeNull();
    const withDevice = decodePollVote({
      ...fromDevice,
      pollMsgId: POLL_ID,
      pollEncKey: SECRET,
      creatorJids: [phone, device],
      voterJids: [voterPhone, voterDevice],
    });
    expect(optionId(withDevice?.selected ?? [])).toBe("apply 2");
    expect(jidForms(device)).toEqual(expect.arrayContaining([device, phone]));
  });

  it("ignores a duplicate, clears an untap, and acts again on the same option", () => {
    expect(nextPollAction(null, "apply 2")).toBe("act");
    expect(nextPollAction("apply 2", "apply 2")).toBe("ignore");
    expect(nextPollAction("apply 2", "")).toBe("clear");
    expect(nextPollAction("", "apply 2")).toBe("act");
    expect(nextPollAction("apply 2", "confirm")).toBe("act");
  });
});
