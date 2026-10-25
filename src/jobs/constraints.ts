import { assertNever } from "../assert-never.js";
import { countryQueryCode, isRemoteWord, placeMatchNames, placeNamesForCountry } from "../opportunities/places.js";
import type { EducationLevel, OpportunityQuery, OpportunityType, TrainingProgramme } from "../opportunities/types.js";
import { employerKey, isEmployerHost, isKnownEmployer, type Industry } from "./employers.js";
import type { PayAsk } from "./pay.js";
import type { PostedWindow } from "./posted-window.js";
import { extractSlots, stageType, textShowsStage, type Slots, type Stage, type Workplace } from "./slots.js";
import { FILLER, GENERIC, ROLE_SYNONYMS, ROLE_WORDS, SENTENCE_WORDS, SPEECH, STOP } from "./vocabulary.js";

export interface ParsedSearch {
  role: string;
  location: string;
  type: OpportunityType | null;
  country: string | null;
  level: EducationLevel | null;
  remoteOnly: boolean;
  company: string;
  programme: TrainingProgramme | null;
  /** "any role" opens the role slot only. */
  roleWaived: boolean;
  /** "all locations" opens the place slot only. */
  locationWaived: boolean;
  stage: Stage | null;
  /** "both" or "jobs and internships". */
  stageWaived: boolean;
  workplace: Workplace | null;
  pay: PayAsk | null;
  industry: Industry | "";
  posted?: PostedWindow | null;
}

/** One message to search slots, in any word order. Explicit key:value filters stay with the caller. */
export function parseSearchText(input: string): ParsedSearch {
  const text = input.replace(/\s+/g, " ").trim();
  const pipe = text.split("|").map((part) => part.trim());
  if (pipe.length === 2 && pipe[0] && pipe[1]) {
    const left = parseSearchText(pipe[0]);
    const right = parseSearchText(pipe[1]);
    return {
      ...left,
      role: left.role || right.role,
      location: right.location || left.location,
      country: right.country ?? left.country,
      remoteOnly: right.remoteOnly || left.remoteOnly,
      type: left.type ?? right.type,
      level: left.level ?? right.level,
      company: left.company || right.company,
      programme: left.programme ?? right.programme,
      roleWaived: left.roleWaived || right.roleWaived,
      locationWaived: left.locationWaived || right.locationWaived,
      stage: left.stage ?? right.stage,
      stageWaived: left.stageWaived || right.stageWaived,
      workplace: right.workplace ?? left.workplace,
      pay: left.pay ?? right.pay,
      posted: left.posted ?? right.posted ?? null,
      industry: left.industry || right.industry,
    };
  }
  return searchFromSlots(extractSlots(text));
}

export function searchFromSlots(slots: Slots): ParsedSearch {
  const remoteOnly = slots.workplace === "remote";
  return {
    role: cleanRole(slots.role),
    location: slots.location || (remoteOnly ? "remote" : ""),
    type: stageType(slots.stage),
    country: remoteOnly && !slots.location ? null : slots.country,
    level: slots.level,
    remoteOnly,
    company: slots.company,
    programme: slots.programme,
    roleWaived: slots.anyRole,
    locationWaived: slots.anyPlace,
    stage: slots.stage,
    stageWaived: slots.anyStage,
    workplace: slots.workplace,
    pay: slots.pay,
    posted: slots.posted ?? null,
    industry: slots.industry,
  };
}

/** A waived slot stays open. A saved filter must not put that slot back. */
export function mergeSearchQuery(
  command: {
    role: string;
    location: string;
    opportunityType: OpportunityType | null;
    country: string | null;
    level: EducationLevel | null;
    remoteOnly: boolean;
    company: string;
    programme: TrainingProgramme | null;
    roleWaived: boolean;
    locationWaived: boolean;
    stage?: Stage | null;
    workplace?: Workplace | null;
    pay?: PayAsk | null;
    posted?: PostedWindow | null;
    industry?: Industry | "";
    startupOnly?: boolean;
  },
  saved: {
    location: string;
    type: OpportunityType | null;
    country: string;
    level: EducationLevel | null;
    remote: boolean;
  } | null,
): OpportunityQuery {
  const location = command.locationWaived ? "" : command.location || saved?.location || "";
  return {
    role: command.roleWaived ? "" : cleanRole(command.role),
    location,
    type: command.opportunityType ?? saved?.type ?? null,
    country: command.locationWaived ? null : (command.country ?? (saved?.country || null)),
    level: command.level ?? saved?.level ?? null,
    remoteOnly: command.locationWaived ? false : command.remoteOnly || (!command.location && Boolean(saved?.remote)),
    company: command.company,
    programme: command.programme,
    stage: command.stage ?? null,
    workplace: command.workplace ?? null,
    pay: command.pay ?? null,
    posted: command.posted ?? null,
    industry: command.industry || "",
    ...(command.startupOnly ? { startupOnly: true } : {}),
  };
}

export function specificRolePhrase(role: string): string {
  return tokensOf(normalizeRole(cleanRole(role)))
    .filter((token) => !GENERIC.has(token) && !FILLER.has(token))
    .join(" ");
}

/** "software engineer or data scientist" is two roles searched in one pass. */
export function roleAlternatives(role: string): string[] {
  const parts = role.split(/\s+or\s+/i).map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 ? parts : [role];
}

export function rolePhrases(role: string): string[] {
  const phrases: string[] = [];
  const add = (item: string) => {
    if (!phrases.includes(item)) phrases.push(item);
  };
  for (const part of roleAlternatives(role)) {
    const phrase = specificRolePhrase(part);
    if (!phrase) continue;
    const mapped = ROLE_SYNONYMS[phrase];
    for (const item of mapped ?? [phrase]) add(item);
    if (!mapped) for (const item of builderVariants(phrase)) add(item);
  }
  return phrases;
}

const BUILDER_NOUN = /^(.+?)\s+(?:developer|engineer|engineering|programmer|dev)$/;

/**
 * "frontend developer" also means "Frontend Engineer", "Frontend Software Engineering Intern" and "React Developer":
 * the same discipline with a different job noun, or the discipline's own synonyms.
 */
function builderVariants(phrase: string): string[] {
  const head = BUILDER_NOUN.exec(phrase)?.[1]?.trim() ?? "";
  if (!head) return [];
  const heads = [head, ...(ROLE_SYNONYMS[head] ?? [])];
  const out: string[] = [];
  for (const item of heads) {
    for (const noun of ["developer", "engineer", "engineering", "programmer", "software engineer", "software engineering", "software developer", "web developer"]) {
      out.push(`${item} ${noun}`);
    }
  }
  // A discipline with its own synonyms (frontend, backend) is specific enough on its own.
  if (ROLE_SYNONYMS[head]) out.push(...(ROLE_SYNONYMS[head] ?? []));
  return out;
}

/** "data analyst full" from "full internship" or "full-time": employment words, not part of the role. */
export function cleanRole(role: string): string {
  return role
    .replace(/\b(?:full|part)[-\s]?time\b/gi, " ")
    .replace(/\bfull\b(?![-\s]?stack)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 3 exact title, 2 title contains the role, 1 description only, 0 no match. */
export function roleRelevance(title: string, body: string, role: string): 0 | 1 | 2 | 3 {
  const phrases = rolePhrases(role);
  if (phrases.length === 0) return 0;
  const normalizedTitle = normalizeRole(title);
  const titleCore = tokensOf(normalizedTitle)
    .filter((token) => !GENERIC.has(token))
    .join(" ");
  if (phrases.some((phrase) => titleCore === phrase || normalizedTitle === phrase)) return 3;
  if (phrases.some((phrase) => containsPhrase(normalizedTitle, phrase))) return 2;
  if (phrases.some((phrase) => containsPhrase(normalizeRole(body), phrase))) return 1;
  return 0;
}

export function companyMatches(organisation: string, title: string, company: string, url = ""): boolean {
  const needle = employerKey(company);
  if (!needle) return true;
  if (containsEmployer(`${organisation} ${title}`, needle)) return true;
  return hostMatchesCompany(url, company);
}

function containsEmployer(value: string, needle: string): boolean {
  const folded = ` ${employerKey(value)} `;
  return folded.includes(` ${needle} `);
}

function hostMatchesCompany(url: string, company: string): boolean {
  if (!url) return false;
  try {
    return isEmployerHost(new URL(url).hostname, company);
  } catch {
    return false;
  }
}

export function programmeMatches(text: string, programme: TrainingProgramme | null): boolean {
  if (!programme) return true;
  const hay = text.toLowerCase();
  switch (programme) {
    case "nysc":
      return /\bnysc\b/.test(hay);
    case "siwes":
      return /\bsiwes\b|industrial training/.test(hay);
    case "it":
      return /\bindustrial training\b|\bit placement\b|\bit internship\b|\bsiwes\b|\bnysc\b/.test(hay);
    default:
      return assertNever(programme);
  }
}

function textMatchesType(text: string, type: OpportunityType | null): boolean {
  switch (type) {
    case null:
      return true;
    case "internship":
      return looksLikeInternship(text);
    case "opportunity":
      return looksLikeOpportunity(text) || looksLikeInternship(text);
    case "job":
      return !looksLikeInternship(text);
    default:
      return assertNever(type);
  }
}

const LANGUAGE =
  /\b(japanese|mandarin|cantonese|korean|spanish|french|german|arabic|hindi|portuguese|dutch|italian|russian|chinese)\b/i;
const SUPPORT =
  /\b(customer support|customer service|support (?:specialist|associate|analyst|representative|engineer)|help ?desk|call cent(?:er|re)|service desk)\b/i;

export type TitleIssue = "language" | "support";

/**
 * A language the student did not ask for, or a support role when they asked for another job.
 * Empty role still flags support and language so those titles sort below a plain internship.
 */
export function unaskedTitleIssue(title: string, role: string): TitleIssue | null {
  const asked = role.toLowerCase();
  if (LANGUAGE.test(title) && !LANGUAGE.test(asked)) return "language";
  if (SUPPORT.test(title) && !/\bsupport\b/i.test(asked)) return "support";
  return null;
}

export type LiveDrop = "company" | "location" | "stage" | "relevance";

/** Why a live hit fails the ask. Null means the text still matches. */
export function liveHitReason(
  hit: { title: string; snippet: string; siteName: string; url?: string },
  query: OpportunityQuery,
): LiveDrop | null {
  const text = `${hit.title} ${hit.snippet} ${hit.siteName}`;
  if (specificRolePhrase(query.role) && unaskedTitleIssue(hit.title, query.role)) return "relevance";
  if (specificRolePhrase(query.role) && roleRelevance(hit.title, hit.snippet, query.role) === 0) return "stage";
  if (!companyMatches(hit.siteName, hit.title, query.company, hit.url ?? "")) return "company";
  if (!programmeMatches(text, query.programme)) return "stage";
  if (!textMatchesType(text, query.type)) return "stage";
  if (!textShowsStage(text, query.stage)) return "stage";
  if (query.remoteOnly && !/\bremote\b|work from home/i.test(text)) return "location";
  if (!textMatchesPlace(text, query.location)) return "location";
  return null;
}

/** Same role, company, place, and type rules used on catalog rows, applied to a live hit's own text. */
export function liveHitMatches(
  hit: { title: string; snippet: string; siteName: string; url?: string },
  query: OpportunityQuery,
): boolean {
  return liveHitReason(hit, query) === null;
}

/** A named country matches its cities. London counts as the UK. An unnamed place matches everywhere. */
export function textMatchesPlace(text: string, location: string): boolean {
  const place = stripArticle(location.trim());
  if (!place || isRemoteWord(place)) return true;
  const hay = text.toLowerCase();
  if (placeMatchNames(place).some((name) => containsPhrase(hay, name))) return true;
  const code = countryQueryCode(place);
  if (!code) return false;
  return placeNamesForCountry(code).some((name) => containsPhrase(hay, name));
}

function stripArticle(value: string): string {
  return value.replace(/^(?:the|a|an)\s+/i, "").trim();
}

const NOT_A_COMPANY = new Set([
  "any",
  "some",
  "all",
  "jobs",
  "job",
  "work",
  "opening",
  "openings",
  "role",
  "roles",
  "please",
  "something",
]);

/**
 * A role abbreviation stored as the employer. "SWE" next to "data scientist" is two roles,
 * so it is not a company and must not appear in the remembered search.
 */
export function roleShapedCompany(company: string): boolean {
  const trimmed = company.trim();
  if (!trimmed || isKnownEmployer(trimmed)) return false;
  const role = extractSlots(trimmed).role;
  return Boolean(role && isRolePhrase(role));
}

/** A company the student actually named. "any" from "any jobs?" and a whole sentence are not one. */
export function namedCompany(company: string): boolean {
  const needle = company.trim().toLowerCase().replace(/[.,:;!?]+$/g, "");
  if (needle.length < 2 || needle.length > 60) return false;
  if (NOT_A_COMPANY.has(needle)) return false;
  if (roleShapedCompany(company)) return false;
  const words = needle.split(/\s+/);
  if (words.length > 4) return false;
  return !words.some((word) => SENTENCE_WORDS.has(word) || SPEECH.has(word));
}

export function isRolePhrase(role: string): boolean {
  const phrase = specificRolePhrase(role);
  if (!phrase) return false;
  if (ROLE_SYNONYMS[phrase]) return true;
  return tokensOf(phrase).some((token) => ROLE_WORDS.has(token));
}

function normalizeRole(value: string): string {
  return value
    .toLowerCase()
    .replace(/\bfront[-\s]?end\b/g, "frontend")
    .replace(/\bback[-\s]?end\b/g, "backend")
    .replace(/\bfull[-\s]?stack\b/g, "fullstack")
    .replace(/\breact\.?js\b/g, "react")
    .replace(/\bnode\.?js\b/g, "node")
    .replace(/\bvue\.?js\b/g, "vue");
}

function tokensOf(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9+]+/)
    .filter((token) => token.length > 1 && !STOP.has(token));
}

function containsPhrase(haystack: string, phrase: string): boolean {
  const escaped = phrase.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  if (!escaped) return false;
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, "i").test(haystack);
}

/** Student programmes whose titles often omit the word intern, such as Summer Analyst and Early Professional. */
export function looksLikeInternship(text: string): boolean {
  return /\bintern(?:ship|ships)?\b|\binterns?\b|\bsiwes\b|\bnysc\b|industrial training|placement year|summer analyst|early professional|off-?cycle|industrial placement/i.test(
    text,
  );
}

function looksLikeOpportunity(text: string): boolean {
  return /fellowship|scholarship|graduate|new grad|apprentice|open[\s-]?source|contributor|summer of code|outreachy/i.test(text);
}
