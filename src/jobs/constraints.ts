import { assertNever } from "../assert-never.js";
import { countryCodeFor, isRemoteWord, matchPlaceName } from "../opportunities/places.js";
import { parseEducation } from "../opportunities/student.js";
import type { EducationLevel, OpportunityQuery, OpportunityType, TrainingProgramme } from "../opportunities/types.js";

const STOP = new Set(["and", "the", "for", "of", "a", "an", "to", "with", "or", "at", "on", "my", "me"]);

/** Words that name a search, not a role. "frontend" stays; "opportunities" does not. */
const GENERIC = new Set([
  "opportunities",
  "opportunity",
  "jobs",
  "job",
  "work",
  "opening",
  "openings",
  "internship",
  "internships",
  "intern",
  "interns",
  "role",
  "roles",
  "student",
  "students",
  "programme",
  "program",
  "programmes",
  "programs",
  "scheme",
  "schemes",
  "graduate",
  "graduates",
  "entry",
  "level",
  "position",
  "positions",
  "vacancy",
  "vacancies",
  "find",
  "looking",
  "search",
  "show",
  "need",
  "needs",
  "please",
  "how",
  "far",
  "wan",
  "want",
  "dey",
  "abeg",
]);

const FILLER = new Set(["senior", "junior", "lead", "entry", "level", "student", "graduate"]);

/**
 * Synonym phrases for a stated role. A result must contain one of these, not a neighbouring job.
 * "backend" does not pull in every Python or API role.
 */
const ROLE_SYNONYMS: Record<string, readonly string[]> = {
  frontend: ["frontend", "front end", "react", "vue", "angular"],
  react: ["react", "frontend", "front end"],
  vue: ["vue", "frontend", "front end"],
  angular: ["angular", "frontend", "front end"],
  backend: ["backend", "back end", "node"],
  node: ["node", "backend", "back end"],
  nurse: ["nurse", "nursing"],
  nursing: ["nurse", "nursing"],
  "data analyst": ["data analyst", "data analytics"],
  "software engineer": ["software engineer", "software developer"],
  "product designer": ["product designer", "product design"],
};

const ROLE_WORDS = new Set([
  "frontend",
  "backend",
  "fullstack",
  "full",
  "stack",
  "react",
  "vue",
  "angular",
  "nurse",
  "nursing",
  "data",
  "analyst",
  "analytics",
  "engineer",
  "engineering",
  "developer",
  "designer",
  "design",
  "product",
  "marketing",
  "finance",
  "python",
  "java",
  "software",
  "devops",
  "mobile",
  "android",
  "ios",
  "accountant",
  "teacher",
  "sales",
  "legal",
  "writer",
  "content",
  "support",
  "customer",
  "mechanical",
  "electrical",
  "civil",
  "doctor",
  "pharmacist",
  "node",
  "javascript",
  "typescript",
]);

/** Employers students name. Ordinary words stay out, so "visa" is not forced into a company. */
const COMPANIES = new Set([
  "paystack",
  "kuda",
  "flutterwave",
  "andela",
  "monzo",
  "intercom",
  "piggyvest",
  "cowrywise",
  "jumia",
  "dangote",
  "gtbank",
  "interswitch",
  "shopify",
  "deloitte",
  "spotify",
  "notion",
  "gitlab",
]);

const TYPE_WORDS = new Map<string, OpportunityType>([
  ["internship", "internship"],
  ["internships", "internship"],
  ["intern", "internship"],
  ["interns", "internship"],
  ["job", "job"],
  ["jobs", "job"],
  ["fellowship", "opportunity"],
  ["fellowships", "opportunity"],
  ["scholarship", "opportunity"],
  ["scholarships", "opportunity"],
]);

const GRAD_SCHEME = /graduate (?:programmes|programs|programme|program|schemes|scheme)/i;

export interface ParsedSearch {
  role: string;
  location: string;
  type: OpportunityType | null;
  country: string | null;
  level: EducationLevel | null;
  remoteOnly: boolean;
  company: string;
  programme: TrainingProgramme | null;
}

export function emptySearch(): ParsedSearch {
  return {
    role: "",
    location: "",
    type: null,
    country: null,
    level: null,
    remoteOnly: false,
    company: "",
    programme: null,
  };
}

/** Turn "frontend internship Lagos" into role, type, and place. Explicit key:value filters stay with the caller. */
export function parseSearchText(input: string): ParsedSearch {
  let text = input.replace(/\s+/g, " ").trim();
  const parsed = emptySearch();
  if (!text) return parsed;

  const pipe = text.split("|").map((part) => part.trim());
  if (pipe.length === 2 && pipe[0] && pipe[1]) {
    const left = parseSearchText(pipe[0]);
    const right = parseSearchText(pipe[1]);
    return {
      ...left,
      location: right.location || left.location,
      country: right.country ?? left.country,
      remoteOnly: right.remoteOnly || left.remoteOnly,
      type: left.type ?? right.type,
      level: left.level ?? right.level,
      company: left.company || right.company,
      programme: left.programme ?? right.programme,
    };
  }

  parsed.programme = takeProgramme(text);
  if (parsed.programme) text = stripProgramme(text);
  if (/\bnysc\b/i.test(input) || /\bsiwes\b/i.test(input) || parsed.programme === "it") {
    parsed.type = parsed.type ?? "internship";
  }

  const located = splitTrailingPlace(text);
  text = located.rest;
  if (located.location) parsed.location = located.location;

  const atCompany = text.match(/^(.*?)\s+(?:at|with)\s+(.+)$/i);
  if (atCompany) {
    text = (atCompany[1] ?? "").trim();
    parsed.company = cleanCompany(atCompany[2] ?? "");
  }

  if (GRAD_SCHEME.test(text)) {
    parsed.type = parsed.type ?? "opportunity";
    text = text.replace(GRAD_SCHEME, " ");
  }

  const tokens = text.split(/\s+/).filter(Boolean);
  const roleTokens: string[] = [];
  let sawJobWord = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const place = takePlace(tokens, index);
    if (place && !parsed.location) {
      parsed.location = place.name;
      index += place.words - 1;
      continue;
    }
    if (place) {
      index += place.words - 1;
      continue;
    }
    const raw = tokens[index] ?? "";
    const lower = raw.toLowerCase().replace(/[.,:;!?]+$/g, "");
    if (!lower) continue;
    if (lower === "in") {
      const nextPlace = takePlace(tokens, index + 1);
      if (nextPlace) {
        if (!parsed.location) parsed.location = nextPlace.name;
        index += nextPlace.words;
        continue;
      }
    }
    if (isRemoteWord(lower)) {
      parsed.remoteOnly = true;
      if (!parsed.location) parsed.location = "remote";
      continue;
    }
    if (lower === "fresh" && tokens[index + 1]?.toLowerCase() === "graduate") {
      parsed.level = parsed.level ?? "fresh_grad";
      index += 1;
      continue;
    }
    if (isLevelWord(lower)) {
      parsed.level = parsed.level ?? parseEducation(lower);
      continue;
    }
    const kind = TYPE_WORDS.get(lower);
    if (kind) {
      parsed.type = parsed.type ?? kind;
      if (kind === "job") sawJobWord = true;
      continue;
    }
    if (COMPANIES.has(lower)) {
      if (!parsed.company) parsed.company = raw.replace(/[.,:;!?]+$/g, "");
      continue;
    }
    if (STOP.has(lower)) continue;
    roleTokens.push(raw.replace(/[.,:;!?]+$/g, ""));
  }

  if (roleTokens.length === 1 && roleTokens[0]?.toLowerCase() === "it") {
    parsed.programme = parsed.programme ?? "it";
    parsed.type = parsed.type ?? "internship";
    roleTokens.length = 0;
  }

  let role = roleTokens.join(" ").replace(/\s+/g, " ").trim();
  if (/^graduates?$/i.test(role)) {
    parsed.type = parsed.type ?? "opportunity";
    role = "";
  }
  if (!parsed.company && sawJobWord && role && !isRolePhrase(role)) {
    parsed.company = role;
    role = "";
  }
  parsed.role = role;
  if (parsed.remoteOnly && (!parsed.location || isRemoteWord(parsed.location))) parsed.location = "remote";
  if (!parsed.country && parsed.location && !isRemoteWord(parsed.location)) {
    parsed.country = countryCodeFor(parsed.location) ?? null;
  }
  return parsed;
}

export function specificRolePhrase(role: string): string {
  return tokensOf(normalizeRole(role))
    .filter((token) => !GENERIC.has(token) && !FILLER.has(token))
    .join(" ");
}

export function rolePhrases(role: string): string[] {
  const phrase = specificRolePhrase(role);
  if (!phrase) return [];
  const mapped = ROLE_SYNONYMS[phrase];
  return mapped ? [...mapped] : [phrase];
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

export function companyMatches(organisation: string, title: string, company: string): boolean {
  const needle = company.trim().toLowerCase();
  if (!needle) return true;
  return `${organisation} ${title}`.toLowerCase().includes(needle);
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

export function textMatchesType(text: string, type: OpportunityType | null): boolean {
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

/** Same role, company, place, and type rules used on catalog rows, applied to a live hit's own text. */
export function liveHitMatches(
  hit: { title: string; snippet: string; siteName: string },
  query: OpportunityQuery,
): boolean {
  const text = `${hit.title} ${hit.snippet}`;
  if (specificRolePhrase(query.role) && roleRelevance(hit.title, hit.snippet, query.role) === 0) return false;
  if (!companyMatches(hit.siteName, hit.title, query.company)) return false;
  if (!programmeMatches(text, query.programme)) return false;
  if (!textMatchesType(text, query.type)) return false;
  if (query.remoteOnly) return /\bremote\b|work from home|anywhere/i.test(text);
  const place = query.location.trim();
  if (!place || isRemoteWord(place)) return true;
  return containsPhrase(text.toLowerCase(), place.toLowerCase());
}

export function toOpportunityQuery(parsed: ParsedSearch, overrides: Partial<OpportunityQuery> = {}): OpportunityQuery {
  return {
    role: parsed.role,
    location: parsed.location,
    type: parsed.type,
    country: parsed.country,
    level: parsed.level,
    remoteOnly: parsed.remoteOnly,
    company: parsed.company,
    programme: parsed.programme,
    ...overrides,
  };
}

function takeProgramme(text: string): TrainingProgramme | null {
  if (/\bnysc\b/i.test(text)) return "nysc";
  if (/\bsiwes\b/i.test(text)) return "siwes";
  if (/\bindustrial training\b/i.test(text)) return "it";
  if (/\bit (?:placement|internship|training)\b/i.test(text)) return "it";
  return null;
}

function stripProgramme(text: string): string {
  return text
    .replace(/\bnysc\b/gi, " ")
    .replace(/\bsiwes\b/gi, " ")
    .replace(/\bindustrial training\b/gi, " ")
    .replace(/\bit (?:placement|internship|training)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitTrailingPlace(text: string): { rest: string; location: string } {
  const match = text.match(/^(.*)\s+in\s+(.+)$/i);
  if (!match?.[1] || !match[2] || !looksLikePlace(match[2])) return { rest: text, location: "" };
  return { rest: match[1].trim(), location: match[2].trim() };
}

function looksLikePlace(value: string): boolean {
  if (isRemoteWord(value)) return true;
  if (matchPlaceName(value)) return true;
  return value.split(",").some((part) => matchPlaceName(part.trim()) !== undefined);
}

function takePlace(tokens: readonly string[], index: number): { name: string; words: number } | null {
  for (const words of [3, 2, 1]) {
    const slice = tokens.slice(index, index + words);
    if (slice.length < words) continue;
    const name = slice.join(" ");
    if (matchPlaceName(name)) return { name, words };
  }
  return null;
}

function cleanCompany(value: string): string {
  return value
    .replace(/\b(jobs?|internships?|interns?|remote|openings?)\b/gi, " ")
    .replace(/[.,:;!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isLevelWord(value: string): boolean {
  switch (value) {
    case "ond":
    case "nd":
    case "hnd":
    case "bsc":
    case "bachelor":
    case "bachelors":
    case "fresh":
      return true;
    default:
      return false;
  }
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

/** A company the student actually named. "any" from "any jobs?" is not one. */
export function namedCompany(company: string): boolean {
  const needle = company.trim().toLowerCase().replace(/[.,:;!?]+$/g, "");
  if (needle.length < 2) return false;
  return !NOT_A_COMPANY.has(needle);
}

export function isRolePhrase(role: string): boolean {
  const phrase = specificRolePhrase(role);
  if (!phrase) return false;
  if (ROLE_SYNONYMS[phrase]) return true;
  return tokensOf(phrase).some((token) => ROLE_WORDS.has(token));
}

export function normalizeRole(value: string): string {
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

function looksLikeInternship(text: string): boolean {
  return /\bintern(?:ship|ships)?\b|\binterns?\b|\bsiwes\b|\bnysc\b|industrial training|placement year/i.test(text);
}

function looksLikeOpportunity(text: string): boolean {
  return /fellowship|scholarship|graduate (?:programme|program|scheme)/i.test(text);
}
