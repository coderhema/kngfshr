import type { PayAsk } from "../jobs/pay.js";
import type { PostedWindow } from "../jobs/posted-window.js";
import type { Stage, Workplace } from "../jobs/slots.js";

export type OpportunityType = "job" | "internship" | "opportunity";

export type EducationLevel =
  | "high_school"
  | "diploma"
  | "associate"
  | "ond"
  | "hnd"
  | "bsc"
  | "masters"
  | "bootcamp"
  | "fresh_grad";

export type WorkAuth = "authorised" | "needs_sponsorship" | "unknown";

export type RemoteMode = "remote" | "hybrid" | "onsite" | "unknown";

export type AccessFlag = "yes" | "no" | "unknown";

export type AudienceHint = "general" | "nigeria-board" | "africa-opportunity" | "emea-board";

export interface IngestedPosting {
  sourceId: string;
  externalId: string;
  title: string;
  organisation: string;
  url: string;
  locationText: string;
  description: string;
  department: string;
  workplace: string;
  employmentType: string;
  educationText: string;
  experienceText: string;
  deadlineText: string;
  /** When the company posted the role, epoch ms. Null when the source did not say. */
  postedAt: number | null;
  /** Pay label from a structured source field, such as "$192k–$216k". Empty when the source lists none. */
  pay?: string;
  audienceHint: AudienceHint;
  /** ISO 3166-1 alpha-2 from the source, when the location text does not name a country. */
  countryCode?: string;
  typeHint?: OpportunityType;
}

export interface CatalogListing {
  id: string;
  sourceId: string;
  externalId: string;
  title: string;
  organisation: string;
  url: string;
  type: OpportunityType;
  field: string;
  skills: string[];
  country: string;
  city: string;
  remote: RemoteMode;
  visa: AccessFlag;
  international: AccessFlag;
  educationLevels: EducationLevel[];
  finalYearOnly: boolean;
  studentEligible: boolean;
  deadlineAt: number | null;
  /** When the company posted the role. Null when that date was not on the source. */
  postedAt: number | null;
  /** internship, full-time, job, programme, or another label the source actually used. */
  commitment: string;
  /** Listed pay, such as "₦300k–₦450k/month". Empty or missing when the posting lists none. Never estimated. */
  pay?: string;
  /** One sentence from the description. Empty when the page did not describe the role. */
  summary: string;
  snippet: string;
  active: boolean;
  fetchedAt: number;
}

export interface StudentSignals {
  education: EducationLevel;
  studyYear: number | null;
  field: string;
  basedCountry: string;
  nationality: string;
  workAuth: WorkAuth;
  wantsRemote: boolean | null;
  skills: string[];
  experience: string;
}

/** NYSC, SIWES, and industrial training are asked for by name, not as a generic internship. */
export type TrainingProgramme = "nysc" | "siwes" | "it";

export interface OpportunityQuery {
  role: string;
  location: string;
  type: OpportunityType | null;
  country: string | null;
  level: EducationLevel | null;
  remoteOnly: boolean;
  /** Employer named in the query, such as Paystack. Empty when they did not name one. */
  company: string;
  /** Sector such as finance and tech, when they did not name one employer. */
  industry?: string;
  /** The raw message asked for YC or a startup. Role text no longer contains those words. */
  startupOnly?: boolean;
  programme: TrainingProgramme | null;
  /** Finer than `type`: part-time, contract, open source. Shapes the live search words and live-hit check. */
  stage?: Stage | null;
  /** Onsite drops remote-only postings; hybrid ranks hybrid first. Remote is `remoteOnly`. */
  workplace?: Workplace | null;
  /** Ranks postings that state enough pay first and drops ones that state less. */
  pay?: PayAsk | null;
  /** Only roles with a known posted date inside this window. */
  posted?: PostedWindow | null;
}

export type FitBand = "recommend" | "ask" | "skip";

export interface RankedHit {
  listing: CatalogListing;
  score: number;
  eligible: boolean;
  reasons: string[];
  band: FitBand;
}

/** Local or model scorer. The model implementation may return a promise. */
export interface OpportunityRanker {
  rank(input: {
    student: StudentSignals;
    listings: readonly CatalogListing[];
    query: OpportunityQuery;
    now: number;
    limit: number;
  }): RankedHit[] | Promise<RankedHit[]>;
}
