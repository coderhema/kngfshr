import { describe, expect, it } from "vitest";

import { toCatalogListing } from "../opportunities/normalize.js";
import { CatalogRefresher } from "../sources/refresh.js";
import { posting } from "../sources/posting.js";
import { Store } from "../store.js";
import { silentLogger } from "../types.js";
import type { Source, SourceClient } from "../sources/types.js";
import { profileKey } from "./cache.js";
import { classifyPosting, interpretClassification, shouldDrop } from "./classify.js";
import { bandFor, interpretFit } from "./fit.js";
import { interpretSteer } from "./steer.js";
import type { DecisionAnswer, DecisionClient } from "./types.js";

const THRESHOLDS = { recommendAt: 0.8, askAt: 0.55, cacheMs: 60_000 };

function score(value: number, confidence: number): DecisionAnswer {
  return { type: "score", score: value, confidence, probabilities: { "3": confidence }, legend: {} };
}

function fitAnswers(eligible: number, confidence: number, values = [3, 3, 3, 3]): Record<string, DecisionAnswer> {
  return {
    eligible: { type: "noul", noul: eligible },
    level: score(values[0] ?? 0, confidence),
    location: score(values[1] ?? 0, confidence),
    visa: score(values[2] ?? 0, confidence),
    skills: score(values[3] ?? 0, confidence),
  };
}

describe("decision thresholds", () => {
  it("recommends a confident fit, asks when unsure, and skips a confident miss", () => {
    expect(interpretFit(fitAnswers(0.93, 0.9), THRESHOLDS).band).toBe("recommend");
    expect(interpretFit(fitAnswers(0.7, 0.6), THRESHOLDS).band).toBe("ask");
    expect(interpretFit(fitAnswers(0.1, 0.95, [0, 0, 0, 0]), THRESHOLDS)).toMatchObject({ band: "skip", fitScore: 0 });
    expect(bandFor(0.93, 0.9, 40, THRESHOLDS)).toBe("ask");
  });

  it("drops a confident scam or non-opportunity and keeps a real internship", () => {
    const scam = interpretClassification({
      real: { type: "noul", noul: 0.2 },
      kind: { type: "choice", choice: "none", confidence: 0.9, probabilities: { none: 0.9 } },
      risk: { type: "choice", choice: "scam", confidence: 0.92, probabilities: { scam: 0.92 } },
    });
    expect(shouldDrop(scam, THRESHOLDS)).toBe(true);
    const internship = interpretClassification({
      real: { type: "noul", noul: 0.95 },
      kind: { type: "choice", choice: "internship", confidence: 0.9, probabilities: { internship: 0.9 } },
      risk: { type: "choice", choice: "legit", confidence: 0.9, probabilities: { legit: 0.9 } },
    });
    expect(shouldDrop(internship, THRESHOLDS)).toBe(false);
    expect(internship.type).toBe("internship");
  });

  it("hands an unsure or repeated failure to the student and allows one retry", () => {
    const retry = {
      next: { type: "choice" as const, choice: "retry", confidence: 0.92, probabilities: { retry: 0.92 } },
    };
    expect(interpretSteer(retry, THRESHOLDS, 0).action).toBe("retry");
    expect(interpretSteer(retry, THRESHOLDS, 1).action).toBe("handoff");
    expect(
      interpretSteer(
        { next: { type: "choice", choice: "proceed", confidence: 0.4, probabilities: { proceed: 0.4 } } },
        THRESHOLDS,
        0,
      ).action,
    ).toBe("handoff");
  });

  it("caches a classification and ignores contact fields in the profile key", async () => {
    let calls = 0;
    const client: DecisionClient = {
      async decide() {
        calls += 1;
        return {
          real: { type: "noul", noul: 0.96 },
          kind: { type: "choice", choice: "internship", confidence: 0.9, probabilities: {} },
          risk: { type: "choice", choice: "legit", confidence: 0.9, probabilities: {} },
        };
      },
    };
    const store = Store.open(":memory:");
    const cache = {
      read: (key: string, now: number, ttlMs: number) => store.readDecision(key, now, ttlMs),
      write: (input: { key: string; kind: string; listingKey: string; profileKey: string; json: string; now: number }) =>
        store.writeDecision(input),
    };
    const item = posting({
      sourceId: "board:jobberman",
      externalId: "intern",
      title: "Nursing intern",
      url: "https://www.jobberman.com/jobs/intern",
      description: "Internship for undergraduates in Lagos.",
    });
    const first = await classifyPosting(item, client, cache, THRESHOLDS, 10);
    const second = await classifyPosting(item, client, cache, THRESHOLDS, 20);
    expect(calls).toBe(1);
    expect(first?.typeHint).toBe("internship");
    expect(second?.typeHint).toBe("internship");
    const academic = {
      education: "bsc" as const,
      studyYear: null,
      field: "nursing",
      basedCountry: "NG",
      nationality: "NG",
      workAuth: "unknown" as const,
      wantsRemote: null,
      skills: ["python"],
      experience: "",
    };
    expect(profileKey(academic)).toBe(profileKey({ ...academic, skills: ["python"] }));
    store.close();
  });
});

describe("CatalogRefresher classification", () => {
  it("drops a scraped posting the classifier rejects and keeps structured rows", async () => {
    const store = Store.open(":memory:");
    const kept = posting({
      sourceId: "board:jobberman",
      externalId: "keep",
      title: "Ward nurse",
      organisation: "Jobberman",
      url: "https://www.jobberman.com/jobs/keep",
      locationText: "Lagos",
      educationText: "BSc",
      audienceHint: "nigeria-board",
    });
    const sources: Source[] = [
      {
        id: "board:jobberman",
        scraped: true,
        async collect() {
          return { complete: true, postings: [kept, { ...kept, externalId: "scam", title: "Pay to apply", url: "https://www.jobberman.com/jobs/scam" }] };
        },
      },
    ];
    const client = { getJson: async () => ({}), fetchPage: async () => "", searchWeb: async () => [] } satisfies SourceClient;
    await new CatalogRefresher({
      store,
      client,
      sources,
      log: silentLogger,
      clock: { now: () => 10 },
      classify: async (item) => (item.title === "Pay to apply" ? null : item),
    }).refresh();
    expect(store.listRankableCatalog(10).map((item) => item.externalId)).toEqual(["keep"]);
    expect(toCatalogListing({ ...kept, typeHint: "internship" }, 10).type).toBe("internship");
    store.close();
  });
});
