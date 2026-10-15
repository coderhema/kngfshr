import { describe, expect, it } from "vitest";

import { configForTests } from "../config.js";
import type { DecisionCache, DecisionClient, DecisionRequest } from "../decision/types.js";
import { detectLanguage } from "./language.js";
import { hasSearchIntent, isGreeting, isVagueOpportunityAsk, routeIntent, routeWithRules } from "./intent.js";

const NOW = 1_700_000_000_000;

describe("intent routing", () => {
  it("uses local rules for a clear English request and a model for other languages", () => {
    const search = routeWithRules("nurse jobs in Lagos");
    expect(search.intent).toBe("search");
    expect(search.needsLlm).toBe(false);
    expect(search.language).toBe("en");

    const pidgin = routeWithRules("how far");
    expect(pidgin.intent).toBe("chat");
    expect(pidgin.language).toBe("pcm");
    expect(pidgin.needsLlm).toBe(false);
    expect(isGreeting("how far")).toBe(true);
    expect(isGreeting("how far, I wan find nursing work")).toBe(false);
    expect(hasSearchIntent("how far, I wan find nursing work")).toBe(true);
    expect(isVagueOpportunityAsk("any jobs?")).toBe(true);
    expect(hasSearchIntent("frontend internship Lagos")).toBe(true);

    const french = routeWithRules("je cherche un stage nursing à Lagos");
    expect(french.intent).toBe("search");
    expect(french.language).toBe("fr");
    expect(french.needsLlm).toBe(true);

    const vagueFrench = routeWithRules("je cherche un stage");
    expect(vagueFrench.intent).toBe("chat");
    expect(vagueFrench.needsLlm).toBe(false);

    const confirm = routeWithRules("confirm");
    expect(confirm.intent).toBe("confirm");
    expect(confirm.submitConfirmed).toBe(true);
    expect(confirm.needsLlm).toBe(false);

    const erase = routeWithRules("delete confirm");
    expect(erase.deleteConfirmed).toBe(true);
    expect(erase.intent).toBe("delete");
    expect(detectLanguage("مرحبا")).toBe("other");
  });

  it("lets the decision model pick the intent and falls back when it throws", async () => {
    const thresholds = configForTests().decision;
    const requests: DecisionRequest[] = [];
    const client: DecisionClient = {
      async decide(request) {
        requests.push(request);
        return {
          intent: {
            type: "choice",
            choice: "status",
            probabilities: { status: 0.92 },
            confidence: 0.92,
          },
        };
      },
    };
    const cache = memoryCache();
    const routed = await routeIntent("nurse jobs in Lagos", client, cache, thresholds, NOW);
    expect(routed.source).toBe("decision");
    expect(routed.intent).toBe("status");
    expect(routed.needsLlm).toBe(false);
    const state = requests[0]?.state;
    expect(state).toMatchObject({ student_message: "nurse jobs in Lagos" });
    expect(JSON.stringify(state)).not.toContain("@");

    const again = await routeIntent("nurse jobs in Lagos", client, cache, thresholds, NOW);
    expect(again.intent).toBe("status");
    expect(requests).toHaveLength(1);

    const failing: DecisionClient = {
      async decide() {
        throw new Error("down");
      },
    };
    const fallback = await routeIntent("nurse jobs in Lagos", failing, memoryCache(), thresholds, NOW);
    expect(fallback.source).toBe("rules");
    expect(fallback.intent).toBe("search");
  });

  it("does not let Jev turn a greeting or a vague ask into a search", async () => {
    const thresholds = configForTests().decision;
    let calls = 0;
    const client: DecisionClient = {
      async decide() {
        calls += 1;
        return {
          intent: {
            type: "choice",
            choice: "search",
            probabilities: { search: 0.99 },
            confidence: 0.99,
          },
        };
      },
    };
    const hi = await routeIntent("hi", client, memoryCache(), thresholds, NOW);
    expect(hi.intent).toBe("chat");
    expect(hi.source).toBe("rules");
    const far = await routeIntent("how far", client, memoryCache(), thresholds, NOW);
    expect(far.intent).toBe("chat");
    const vague = await routeIntent("any jobs?", client, memoryCache(), thresholds, NOW);
    expect(vague.intent).toBe("chat");
    expect(calls).toBe(0);
  });
});

function memoryCache(): DecisionCache {
  const rows = new Map<string, { json: string; now: number }>();
  return {
    read(key, now, ttlMs) {
      const row = rows.get(key);
      if (!row || now - row.now > ttlMs) return null;
      return row.json;
    },
    write(input) {
      rows.set(input.key, { json: input.json, now: input.now });
    },
  };
}
