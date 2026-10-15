import { describe, expect, it } from "vitest";

import type { DecisionAnswer, DecisionClient } from "../decision/types.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { signalsFromProfile } from "../opportunities/student.js";
import type { CatalogListing, OpportunityQuery, StudentSignals } from "../opportunities/types.js";
import { posting } from "../sources/posting.js";
import { Store } from "../store.js";
import { silentLogger, type Profile } from "../types.js";
import { DecisionRanker } from "./decision-ranker.js";

const NOW = Date.UTC(2026, 9, 13);
const THRESHOLDS = { recommendAt: 0.8, askAt: 0.55, cacheMs: 60_000 };

function listing(title: string, id: string): CatalogListing {
  return toCatalogListing(
    posting({
      sourceId: "workable:kuda",
      externalId: id,
      title,
      organisation: "Kuda",
      url: `https://apply.workable.com/j/${id}`,
      locationText: "Lagos, Nigeria",
      description: "Entry-level role. Bachelor degree.",
      educationText: "BSc",
    }),
    NOW,
  );
}

function student(): StudentSignals {
  const profile: Profile = {
    userJid: "15550002222@s.whatsapp.net",
    name: "Ada Lovelace",
    email: "ada@university.edu",
    phone: "+2348012345678",
    cvUrl: "https://example.com/ada.pdf",
    skills: "python",
    education: "bsc",
    studyYear: null,
    field: "software",
    basedCountry: "NG",
    nationality: "NG",
    workAuth: "unknown",
    wantsRemote: null,
    experience: "",
    cvToken: "",
    cvFileName: "",
    cvMime: "",
    updatedAt: NOW,
  };
  return signalsFromProfile(profile);
}

function query(): OpportunityQuery {
  return { role: "nurse", location: "", type: null, country: null, level: null, remoteOnly: false, company: "", programme: null };
}

function fit(eligible: number, confidence: number, value: number): Record<string, DecisionAnswer> {
  const scored: DecisionAnswer = { type: "score", score: value, confidence, probabilities: {}, legend: {} };
  return {
    eligible: { type: "noul", noul: eligible },
    level: scored,
    location: scored,
    visa: scored,
    skills: scored,
  };
}

function cacheFor(store: Store) {
  return {
    read: (key: string, now: number, ttlMs: number) => store.readDecision(key, now, ttlMs),
    write: (input: { key: string; kind: string; listingKey: string; profileKey: string; json: string; now: number }) =>
      store.writeDecision(input),
  };
}

describe("DecisionRanker", () => {
  it("asks the model once per listing and profile, then reads the cache", async () => {
    let calls = 0;
    const states: unknown[] = [];
    const client: DecisionClient = {
      async decide(request) {
        calls += 1;
        states.push(request.state);
        return fit(0.95, 0.92, 3);
      },
    };
    const store = Store.open(":memory:");
    const ranker = new DecisionRanker({
      client,
      cache: cacheFor(store),
      thresholds: THRESHOLDS,
      candidates: 8,
      log: silentLogger,
    });
    const input = {
      student: student(),
      listings: [listing("Ward nurse", "nurse")],
      query: query(),
      now: NOW,
      limit: 5,
    };
    const first = await ranker.rank(input);
    const second = await ranker.rank(input);
    expect(calls).toBe(1);
    expect(first[0]?.band).toBe("recommend");
    expect(first[0]?.reasons[0]).toBe("Strong match");
    expect(first[0]?.score).toBe(100);
    expect(second[0]?.band).toBe("recommend");
    expect(JSON.stringify(first[0]?.reasons)).not.toContain("ada@university.edu");
    expect(JSON.stringify(states)).not.toContain("ada@university.edu");
    expect(JSON.stringify(states)).not.toContain("234801");
    store.close();
  });

  it("skips a confident miss and falls back to the local score when the API fails", async () => {
    const skipped = Store.open(":memory:");
    const skipper = new DecisionRanker({
      client: { async decide() { return fit(0.05, 0.96, 0); } },
      cache: cacheFor(skipped),
      thresholds: THRESHOLDS,
      candidates: 8,
      log: silentLogger,
    });
    const listings = [listing("Ward nurse", "nurse")];
    expect(await skipper.rank({ student: student(), listings, query: query(), now: NOW, limit: 5 })).toEqual([]);
    skipped.close();

    const down = Store.open(":memory:");
    const failing = new DecisionRanker({
      client: {
        async decide() {
          throw new Error("down");
        },
      },
      cache: cacheFor(down),
      thresholds: { ...THRESHOLDS, cacheMs: 0 },
      candidates: 8,
      log: silentLogger,
    });
    const fallback = await failing.rank({ student: student(), listings, query: query(), now: NOW, limit: 5 });
    expect(fallback).toHaveLength(1);
    expect(fallback[0]?.reasons.join(" ")).not.toContain("Strong match");
    down.close();
  });

  it("returns every eligible match and only scores the short head", async () => {
    let calls = 0;
    const store = Store.open(":memory:");
    const ranker = new DecisionRanker({
      client: {
        async decide() {
          calls += 1;
          return fit(0.95, 0.92, 3);
        },
      },
      cache: cacheFor(store),
      thresholds: THRESHOLDS,
      candidates: 1,
      log: silentLogger,
    });
    const listings = [listing("Intern 01", "a"), listing("Intern 02", "b"), listing("Intern 03", "c"), listing("Intern 04", "d")];
    const hits = await ranker.rank({
      student: student(),
      listings,
      query: { ...query(), role: "" },
      now: NOW,
      limit: listings.length,
    });
    expect(calls).toBe(1);
    expect(hits).toHaveLength(4);
    expect(hits.map((hit) => hit.listing.title).sort()).toEqual(["Intern 01", "Intern 02", "Intern 03", "Intern 04"]);
    store.close();
  });
});
