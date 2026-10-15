import { cachedAnswers, cacheKey, profileKey } from "../decision/cache.js";
import { fresherFirst } from "../sources/posted.js";
import { isDecisionAuthError } from "../decision/parse.js";
import { bandLabel, fitState, interpretFit } from "../decision/fit.js";
import { FIT_QUESTIONS } from "../decision/questions.js";
import type { DecisionCache, DecisionClient, DecisionThresholds } from "../decision/types.js";
import type { Logger } from "../types.js";
import { RuleRanker } from "./rule-ranker.js";
import type {
  CatalogListing,
  FitBand,
  OpportunityQuery,
  OpportunityRanker,
  RankedHit,
  StudentSignals,
} from "../opportunities/types.js";

const BAND_ORDER: Record<FitBand, number> = { recommend: 0, ask: 1, skip: 2 };

/**
 * Rules drop hard mismatches first. Microsoft-Decision-1 then scores the shortlist.
 * A missing client or a failed call keeps the rule result.
 */
export class DecisionRanker implements OpportunityRanker {
  private readonly rules = new RuleRanker();

  constructor(
    private readonly options: {
      client: DecisionClient | null;
      cache: DecisionCache;
      thresholds: DecisionThresholds;
      candidates: number;
      log: Logger;
    },
  ) {}

  async rank(input: {
    student: StudentSignals;
    listings: readonly CatalogListing[];
    query: OpportunityQuery;
    now: number;
    limit: number;
  }): Promise<RankedHit[]> {
    const eligible = this.rules.rank({ ...input, limit: input.listings.length });
    const wanted = eligible.slice(0, Math.max(0, input.limit));
    if (!this.options.client || wanted.length === 0) return wanted;
    const client = this.options.client;
    const judgeCount = Math.min(wanted.length, this.options.candidates);
    const judged = await Promise.all(
      wanted.slice(0, judgeCount).map(async (hit) => {
        try {
          const fit = await this.score(hit, input.student, input.query, input.now, client);
          if (fit.band === "skip") return null;
          const label = bandLabel(fit.band);
          return {
            ...hit,
            score: fit.fitScore,
            band: fit.band,
            reasons: [label, ...hit.reasons].filter((reason): reason is string => Boolean(reason)).slice(0, 3),
          };
        } catch (error) {
          if (!isDecisionAuthError(error)) this.options.log.warn("Decision fit used the local score.");
          return hit;
        }
      }),
    );
    const hits = judged.filter((hit): hit is RankedHit => hit !== null);
    hits.sort(
      (left, right) =>
        BAND_ORDER[left.band] - BAND_ORDER[right.band] ||
        right.score - left.score ||
        fresherFirst(left.listing.postedAt, right.listing.postedAt) ||
        left.listing.title.localeCompare(right.listing.title),
    );
    return [...hits, ...wanted.slice(judgeCount)];
  }

  private async score(
    hit: RankedHit,
    student: StudentSignals,
    query: OpportunityQuery,
    now: number,
    client: DecisionClient,
  ) {
    const studentKey = profileKey(student);
    const listingKey = `${hit.listing.id}:${hit.listing.fetchedAt}`;
    const answers = await cachedAnswers(
      this.options.cache,
      {
        key: cacheKey(["fit-v1", listingKey, studentKey, query.role, query.location, query.type ?? "", query.country ?? ""]),
        kind: "fit",
        listingKey,
        profileKey: studentKey,
      },
      this.options.thresholds,
      now,
      () => client.decide({ state: fitState(student, hit.listing, query), questions: FIT_QUESTIONS }),
    );
    return interpretFit(answers, this.options.thresholds);
  }
}
