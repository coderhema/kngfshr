import type { CatalogListing, FitBand, OpportunityQuery, StudentSignals } from "../opportunities/types.js";
import { answerConfidence, requireNoul, requireScore } from "./parse.js";
import type { DecisionAnswer, DecisionThresholds } from "./types.js";

const SCALE_MAX = 3;

export interface FitDecision {
  eligible: number;
  fitScore: number;
  confidence: number;
  band: FitBand;
}

export function fitState(student: StudentSignals, listing: CatalogListing, query: OpportunityQuery): Record<string, unknown> {
  return {
    student: {
      education: student.education,
      study_year: student.studyYear,
      field: student.field,
      based_country: student.basedCountry,
      nationality: student.nationality,
      work_authorisation: student.workAuth,
      wants_remote: student.wantsRemote,
      skills: student.skills,
      experience: student.experience.slice(0, 500),
    },
    listing: {
      title: listing.title,
      organisation: listing.organisation,
      type: listing.type,
      field: listing.field,
      country: listing.country,
      city: listing.city,
      remote: listing.remote,
      visa: listing.visa,
      international: listing.international,
      education_levels: listing.educationLevels,
      skills: listing.skills,
      snippet: listing.snippet,
    },
    query: {
      role: query.role,
      location: query.location,
      type: query.type,
      country: query.country,
      level: query.level,
      remote_only: query.remoteOnly,
    },
  };
}

export function interpretFit(answers: Record<string, DecisionAnswer>, thresholds: DecisionThresholds): FitDecision {
  const eligible = requireNoul(answers, "eligible");
  const parts = ["level", "location", "visa", "skills"].map((name) => requireScore(answers, name));
  const average = parts.reduce((sum, item) => sum + item.score, 0) / parts.length;
  const fitScore = Math.max(0, Math.min(100, Math.round((average / SCALE_MAX) * 100)));
  const confidence = Math.min(answerConfidence(eligible), ...parts.map((item) => answerConfidence(item)));
  return {
    eligible: eligible.noul,
    fitScore,
    confidence,
    band: bandFor(eligible.noul, confidence, fitScore, thresholds),
  };
}

export function bandFor(eligible: number, confidence: number, fitScore: number, thresholds: DecisionThresholds): FitBand {
  if (eligible >= thresholds.recommendAt && confidence >= thresholds.recommendAt && fitScore >= 60) return "recommend";
  const confidentMiss =
    confidence >= thresholds.recommendAt &&
    (eligible <= 1 - thresholds.recommendAt || eligible < thresholds.askAt);
  if (confidentMiss) return "skip";
  return "ask";
}

export function bandLabel(band: FitBand): string | null {
  switch (band) {
    case "recommend":
      return "Strong match";
    case "ask":
      return "Worth a look";
    case "skip":
      return null;
    default: {
      const neverBand: never = band;
      return neverBand;
    }
  }
}
