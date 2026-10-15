import { createHash } from "node:crypto";

import type { StudentSignals } from "../opportunities/types.js";
import type { DecisionAnswer, DecisionCache, DecisionThresholds } from "./types.js";
import { readAnswers } from "./parse.js";

export function cacheKey(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\n")).digest("hex");
}

export function profileKey(student: StudentSignals): string {
  return cacheKey([
    student.education,
    student.studyYear === null ? "" : String(student.studyYear),
    student.field,
    student.basedCountry,
    student.nationality,
    student.workAuth,
    student.wantsRemote === null ? "" : student.wantsRemote ? "remote" : "onsite",
    student.skills.join(","),
    student.experience.slice(0, 500),
  ]);
}

export async function cachedAnswers(
  cache: DecisionCache,
  input: { key: string; kind: string; listingKey: string; profileKey: string },
  thresholds: DecisionThresholds,
  now: number,
  load: () => Promise<Record<string, DecisionAnswer>>,
): Promise<Record<string, DecisionAnswer>> {
  if (thresholds.cacheMs > 0) {
    const hit = cache.read(input.key, now, thresholds.cacheMs);
    if (hit) {
      try {
        return readAnswers({ answers: JSON.parse(hit) as unknown });
      } catch {
        // A corrupt row is treated as a miss.
      }
    }
  }
  const answers = await load();
  if (thresholds.cacheMs > 0) {
    cache.write({ ...input, json: JSON.stringify(answers), now });
  }
  return answers;
}
