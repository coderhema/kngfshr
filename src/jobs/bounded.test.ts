import { describe, expect, it } from "vitest";

import { configForTests } from "../config.js";
import { SEARCH_FAILED } from "../messages.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { signalsFromProfile } from "../opportunities/student.js";
import type { OpportunityRanker } from "../opportunities/types.js";
import { RateLimiter } from "../rate-limit.js";
import { RuleRanker } from "../rank/rule-ranker.js";
import { posting } from "../sources/posting.js";
import { Store } from "../store.js";
import type { TinyFish } from "../tinyfish/client.js";
import type { SearchHit } from "../types.js";
import { findRankedListings } from "./find.js";
import { emptyDraft } from "./search-draft.js";
import { runStudentSearch } from "./student-search.js";

const NOW = 1_700_000_000_000;
const NEVER = new Promise<never>(() => {});

function liveSearch(search: TinyFish["search"]): TinyFish {
  return {
    search,
    fetchPage: async () => "",
    scrapeListings: async () => "",
    inspectJob: async () => {
      throw new Error("not used");
    },
    inspectApplication: async () => {
      throw new Error("not used");
    },
    startApplication: async () => ({ runId: "run" }),
    getRun: async () => ({ runId: "run", status: "COMPLETED" }),
    cancelRun: async () => {},
  };
}

const QUERY = { role: "software engineer", location: "", type: null, country: "GB", level: null, remoteOnly: false, company: "", programme: null };

describe("bounded live search", () => {
  it("answers when one live source never resolves and keeps the sources that did", async () => {
    const store = Store.open(":memory:");
    const hit: SearchHit = { title: "Software engineer intern", siteName: "Greenhouse", url: "https://boards.greenhouse.io/acme/jobs/1", snippet: "London, UK" };
    const started = Date.now();
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      tinyfish: liveSearch(async () => NEVER),
      sources: { linkedin: async () => [hit], boards: async () => NEVER },
      query: QUERY,
      student: signalsFromProfile(null),
      now: NOW,
      liveBudgetMs: 30,
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(found.partial).toBe(true);
    expect(found.ranked.map((item) => item.listing.url)).toEqual(["https://boards.greenhouse.io/acme/jobs/1"]);
    store.close();
  });

  it("replies slow past the budget, then settles with the real list", async () => {
    const store = Store.open(":memory:");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const outcome = await runStudentSearch({
      store,
      ranker: new RuleRanker(),
      tinyfish: liveSearch(async () => {
        await gate;
        return [];
      }),
      limiter: new RateLimiter(),
      config: configForTests(),
      userJid: "student@s.whatsapp.net",
      draft: { ...emptyDraft(NOW), role: "software engineer" },
      now: NOW,
      budgetMs: 20,
    });
    expect(outcome.kind).toBe("slow");
    if (outcome.kind !== "slow") throw new Error("expected slow");
    release();
    expect((await outcome.late).kind).toBe("miss");
    store.close();
  });

  it("turns a thrown pipeline error into a reply instead of silence", async () => {
    const store = Store.open(":memory:");
    store.upsertCatalog([
      toCatalogListing(
        posting({ sourceId: "workable:acme", externalId: "1", title: "Software engineer", organisation: "Acme", url: "https://apply.workable.com/j/swe", locationText: "London, UK", description: "Graduate role." }),
        NOW,
      ),
    ]);
    const failing: OpportunityRanker = {
      async rank() {
        throw new Error("ranker down");
      },
    };
    const outcome = await runStudentSearch({
      store,
      ranker: failing,
      tinyfish: null,
      limiter: new RateLimiter(),
      config: configForTests(),
      userJid: "student@s.whatsapp.net",
      draft: { ...emptyDraft(NOW), role: "software engineer" },
      now: NOW,
    });
    expect(outcome).toEqual({ kind: "miss", text: SEARCH_FAILED });
    store.close();
  });
});
