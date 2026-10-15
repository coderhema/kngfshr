import type { IngestedPosting, OpportunityType } from "../opportunities/types.js";
import { cachedAnswers, cacheKey } from "./cache.js";
import { CLASSIFY_QUESTIONS } from "./questions.js";
import { answerConfidence, requireChoice, requireNoul } from "./parse.js";
import type { DecisionAnswer, DecisionCache, DecisionClient, DecisionThresholds } from "./types.js";

export type PostingRisk = "legit" | "unsure" | "scam";

export interface SubmissionLabel {
  real: boolean;
  type: OpportunityType | "none";
  risk: PostingRisk;
  confidence: number;
}

export async function classifyPosting(
  posting: IngestedPosting,
  client: DecisionClient,
  cache: DecisionCache,
  thresholds: DecisionThresholds,
  now: number,
): Promise<IngestedPosting | null> {
  const answers = await cachedAnswers(
    cache,
    {
      key: cacheKey(["classify-v1", posting.url, posting.title, posting.description.slice(0, 400)]),
      kind: "classify",
      listingKey: posting.url.slice(0, 180),
      profileKey: "",
    },
    thresholds,
    now,
    () => client.decide({ state: postingState(posting), questions: CLASSIFY_QUESTIONS }),
  );
  const label = interpretClassification(answers);
  if (shouldDrop(label, thresholds)) return null;
  if (label.type === "none" || label.confidence < thresholds.recommendAt) return posting;
  return { ...posting, typeHint: label.type };
}

export async function classifyText(
  text: string,
  client: DecisionClient,
  cache: DecisionCache,
  thresholds: DecisionThresholds,
  now: number,
): Promise<SubmissionLabel> {
  const clipped = text.replace(/\s+/g, " ").trim().slice(0, 2000);
  const answers = await cachedAnswers(
    cache,
    {
      key: cacheKey(["forward-v1", clipped]),
      kind: "classify",
      listingKey: cacheKey([clipped]).slice(0, 32),
      profileKey: "",
    },
    thresholds,
    now,
    () =>
      client.decide({
        state: { text: clipped, source: "whatsapp" },
        questions: CLASSIFY_QUESTIONS,
      }),
  );
  return interpretClassification(answers);
}

export function interpretClassification(answers: Record<string, DecisionAnswer>): SubmissionLabel {
  const real = requireNoul(answers, "real");
  const kind = requireChoice(answers, "kind", ["job", "internship", "opportunity", "none"]);
  const risk = requireChoice(answers, "risk", ["legit", "unsure", "scam"]);
  const confidence = Math.min(answerConfidence(real), answerConfidence(kind), answerConfidence(risk));
  return {
    real: real.noul >= 0.5,
    type: kind.choice as SubmissionLabel["type"],
    risk: risk.choice as PostingRisk,
    confidence,
  };
}

export function shouldDrop(label: SubmissionLabel, thresholds: DecisionThresholds): boolean {
  if (label.risk === "scam" && label.confidence >= thresholds.askAt) return true;
  if (!label.real && label.confidence >= thresholds.recommendAt) return true;
  return false;
}

export function classificationReply(label: SubmissionLabel, prefix: string, thresholds: DecisionThresholds): string {
  if (label.risk === "scam" && label.confidence >= thresholds.askAt) {
    return "This looks like a scam. I won't save it or apply to it. Don't send money or banking details.";
  }
  if (label.confidence < thresholds.recommendAt) {
    return `I'm not sure about this post. Check who sent it before you share documents or pay anyone. You can still search the catalog with ${prefix}jobs.`;
  }
  if (!label.real || label.type === "none") {
    return `This doesn't look like an opening a student can apply to. Search the catalog with ${prefix}jobs.`;
  }
  const kind = label.type === "internship" ? "an internship" : label.type === "opportunity" ? "a student opportunity" : "a job";
  return `This looks like ${kind}. Search similar listings with ${prefix}jobs, then apply from a result number.`;
}

function postingState(posting: IngestedPosting): Record<string, unknown> {
  return {
    title: posting.title,
    organisation: posting.organisation,
    url: posting.url,
    description: posting.description.slice(0, 800),
    location: posting.locationText,
  };
}
