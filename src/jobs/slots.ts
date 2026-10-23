import { assertNever } from "../assert-never.js";
import { countryCodeFor, matchPlaceName } from "../opportunities/places.js";
import { parseEducation } from "../opportunities/student.js";
import type { EducationLevel, OpportunityType, TrainingProgramme } from "../opportunities/types.js";
import { knownEmployerAt, type Industry } from "./employers.js";
import { parsePayAsk, type PayAsk } from "./pay.js";
import { parsePostedWindow, type PostedWindow } from "./posted-window.js";
import { GENERIC, ROLE_WORDS, SENTENCE_WORDS, SPEECH, STOP } from "./vocabulary.js";

export type Stage =
  | "internship"
  | "job"
  | "full_time"
  | "part_time"
  | "contract"
  | "open_source"
  | "graduate"
  | "apprenticeship"
  | "fellowship";

export type Workplace = "remote" | "onsite" | "hybrid";

/** What one message says about a search. Every field is optional; none depends on word order. */
export interface Slots {
  /** Canonical role, such as "software engineer" for SWE. Empty when none was named. */
  role: string;
  /** Display label. Only a known employer, or a name after "at", "@", "chez", "bei", or a capitalised name after "from". */
  company: string;
  /** Display place. A known region uses its canonical name, such as the San Francisco Bay Area. */
  location: string;
  country: string | null;
  workplace: Workplace | null;
  stage: Stage | null;
  pay: PayAsk | null;
  /** "today", "latest", "last 3 days": only roles posted inside this window. */
  posted?: PostedWindow | null;
  level: EducationLevel | null;
  programme: TrainingProgramme | null;
  /** finance, fintech, tech, banking, consulting, or finance and tech. Empty when they named a role or a company instead. */
  industry: Industry | "";
  /** "any role" or "all that match". */
  anyRole: boolean;
  /** "worldwide", "anywhere", "all locations". */
  anyPlace: boolean;
  /** "both", "jobs and internships". Clears a remembered stage. */
  anyStage: boolean;
}

export function emptySlots(): Slots {
  return {
    role: "",
    company: "",
    location: "",
    country: null,
    workplace: null,
    stage: null,
    pay: null,
    level: null,
    programme: null,
    industry: "",
    anyRole: false,
    anyPlace: false,
    anyStage: false,
  };
}

/** Folded tokens: lowercase, no accents. Tables below are written in this form. */
type Phrases = ReadonlyArray<readonly [string, string]>;

const ABBREVIATIONS: Readonly<Record<string, string>> = {
  fde: "forward deployed engineer",
  swe: "software engineer",
  swes: "software engineer",
  sde: "software engineer",
  sdes: "software engineer",
  pm: "product manager",
  pms: "product manager",
  apm: "product manager",
  tpm: "technical program manager",
  ds: "data scientist",
  mle: "machine learning engineer",
  ml: "machine learning",
  ai: "ai",
  ux: "ux",
  ui: "ui",
  qa: "qa",
  sre: "site reliability engineer",
  dev: "developer",
  devs: "developer",
  eng: "engineer",
  engr: "engineer",
  mgr: "manager",
  fe: "frontend",
};

/** Roles students write in French, Spanish, German, Portuguese, and Pidgin, to the English role. */
const ROLE_PHRASES: Phrases = [
  ["software engineering", "software engineer"],
  ["software development", "software engineer"],
  ["software developer", "software engineer"],
  ["ingeniero de software", "software engineer"],
  ["ingeniera de software", "software engineer"],
  ["ingenieur logiciel", "software engineer"],
  ["engenheiro de software", "software engineer"],
  ["engenheira de software", "software engineer"],
  ["softwareentwickler", "software engineer"],
  ["softwareentwicklerin", "software engineer"],
  ["desarrollador", "developer"],
  ["desarrolladora", "developer"],
  ["developpeur", "developer"],
  ["developpeuse", "developer"],
  ["entwickler", "developer"],
  ["entwicklerin", "developer"],
  ["desenvolvedor", "developer"],
  ["desenvolvedora", "developer"],
  ["programador", "developer"],
  ["programadora", "developer"],
  ["data science", "data scientist"],
  ["cientifico de datos", "data scientist"],
  ["cientifica de datos", "data scientist"],
  ["analista de datos", "data analyst"],
  ["analista de dados", "data analyst"],
  ["analyste de donnees", "data analyst"],
  ["datenanalyst", "data analyst"],
  ["product management", "product manager"],
  ["chef de produit", "product manager"],
  ["gerente de producto", "product manager"],
  ["enfermera", "nurse"],
  ["enfermero", "nurse"],
  ["enfermeira", "nurse"],
  ["enfermeiro", "nurse"],
  ["infirmier", "nurse"],
  ["infirmiere", "nurse"],
  ["krankenpfleger", "nurse"],
  ["pflegekraft", "nurse"],
  ["disenador", "designer"],
  ["disenadora", "designer"],
  ["comptable", "accountant"],
  ["contable", "accountant"],
  ["contador", "accountant"],
  ["buchhalter", "accountant"],
  ["auditoria", "audit"],
  ["marketing digital", "digital marketing"],
];

const STAGE_PHRASES: ReadonlyArray<readonly [string, Stage]> = [
  ["internship", "internship"],
  ["internships", "internship"],
  ["intern", "internship"],
  ["interns", "internship"],
  ["industrial placement", "internship"],
  ["placement year", "internship"],
  ["placement", "internship"],
  ["placements", "internship"],
  ["summer internship", "internship"],
  ["stage", "internship"],
  ["stages", "internship"],
  ["stagiaire", "internship"],
  ["practicas", "internship"],
  ["pasantia", "internship"],
  ["pasantias", "internship"],
  ["praktikum", "internship"],
  ["praktika", "internship"],
  ["estagio", "internship"],
  ["estagios", "internship"],
  ["tirocinio", "internship"],
  ["full time", "full_time"],
  ["fulltime", "full_time"],
  ["permanent", "full_time"],
  ["tiempo completo", "full_time"],
  ["temps plein", "full_time"],
  ["plein temps", "full_time"],
  ["vollzeit", "full_time"],
  ["tempo integral", "full_time"],
  ["cdi", "full_time"],
  ["part time", "part_time"],
  ["parttime", "part_time"],
  ["tiempo parcial", "part_time"],
  ["medio tiempo", "part_time"],
  ["temps partiel", "part_time"],
  ["teilzeit", "part_time"],
  ["meio periodo", "part_time"],
  ["contract", "contract"],
  ["contracts", "contract"],
  ["contractor", "contract"],
  ["freelance", "contract"],
  ["freelancer", "contract"],
  ["fixed term", "contract"],
  ["temporary", "contract"],
  ["cdd", "contract"],
  ["open source", "open_source"],
  ["opensource", "open_source"],
  ["contributor", "open_source"],
  ["contributors", "open_source"],
  ["gsoc", "open_source"],
  ["google summer of code", "open_source"],
  ["outreachy", "open_source"],
  ["hacktoberfest", "open_source"],
  ["graduate scheme", "graduate"],
  ["graduate schemes", "graduate"],
  ["graduate programme", "graduate"],
  ["graduate programmes", "graduate"],
  ["graduate program", "graduate"],
  ["graduate programs", "graduate"],
  ["grad scheme", "graduate"],
  ["new grad", "graduate"],
  ["graduate", "graduate"],
  ["graduates", "graduate"],
  ["apprenticeship", "apprenticeship"],
  ["apprenticeships", "apprenticeship"],
  ["apprentice", "apprenticeship"],
  ["ausbildung", "apprenticeship"],
  ["alternance", "apprenticeship"],
  ["aprendiz", "apprenticeship"],
  ["apprendistato", "apprenticeship"],
  ["fellowship", "fellowship"],
  ["fellowships", "fellowship"],
  ["scholarship", "fellowship"],
  ["scholarships", "fellowship"],
  ["job", "job"],
  ["jobs", "job"],
  ["emploi", "job"],
  ["emplois", "job"],
  ["empleo", "job"],
  ["empleos", "job"],
  ["trabajo", "job"],
  ["trabajos", "job"],
  ["emprego", "job"],
  ["empregos", "job"],
  ["vaga", "job"],
  ["vagas", "job"],
  ["stelle", "job"],
  ["stellen", "job"],
];

const WORKPLACE_PHRASES: ReadonlyArray<readonly [string, Workplace]> = [
  ["remote", "remote"],
  ["remotely", "remote"],
  ["work from home", "remote"],
  ["from home", "remote"],
  ["wfh", "remote"],
  ["home based", "remote"],
  ["remoto", "remote"],
  ["remota", "remote"],
  ["a distancia", "remote"],
  ["a distance", "remote"],
  ["teletravail", "remote"],
  ["teletrabajo", "remote"],
  ["home office", "remote"],
  ["homeoffice", "remote"],
  ["fernarbeit", "remote"],
  ["hybrid", "hybrid"],
  ["hibrido", "hybrid"],
  ["hibrida", "hybrid"],
  ["hybride", "hybrid"],
  ["onsite", "onsite"],
  ["on site", "onsite"],
  ["in office", "onsite"],
  ["in person", "onsite"],
  ["presencial", "onsite"],
  ["sur site", "onsite"],
  ["presentiel", "onsite"],
  ["vor ort", "onsite"],
];

/** Words that carry no slot in the languages students write in. */
const NOISE = new Set([
  ...STOP,
  ...GENERIC,
  ...SPEECH,
  ...SENTENCE_WORDS,
  "any",
  "all",
  "every",
  "whatever",
  "in",
  "from",
  "into",
  "around",
  "near",
  "based",
  "roles",
  "role",
  "some",
  "both",
  "type",
  "kind",
  "paid",
  "only",
  "pay",
  "salary",
  "waiting",
  "ready",
  "ok",
  "okay",
  "sure",
  "great",
  "cool",
  "yes",
  "yeah",
  "help",
  "us",
  "night",
  "morning",
  "tomorrow",
  "scratch",
  "thing",
  "things",
  "stuff",
  "firms",
  "firm",
  "companies",
  "company",
  "openings",
  "opening",
  "pls",
  "plz",
  "something",
  "anything",
  "lol",
  "guys",
  "bro",
  "mate",
  "fine",
  "good",
  "je",
  "cherche",
  "recherche",
  "veux",
  "voudrais",
  "un",
  "une",
  "des",
  "le",
  "la",
  "les",
  "en",
  "au",
  "aux",
  "dans",
  "pour",
  "de",
  "du",
  "d",
  "l",
  "mon",
  "ma",
  "busco",
  "quiero",
  "estoy",
  "buscando",
  "una",
  "unos",
  "unas",
  "el",
  "los",
  "las",
  "para",
  "por",
  "con",
  "del",
  "al",
  "mi",
  "ich",
  "suche",
  "mochte",
  "eine",
  "einen",
  "ein",
  "im",
  "als",
  "fur",
  "der",
  "die",
  "das",
  "den",
  "mein",
  "meine",
  "procuro",
  "quero",
  "estou",
  "procurando",
  "um",
  "uma",
  "em",
  "na",
  "nos",
  "numa",
  "com",
  "da",
  "e",
  "y",
  "et",
  "und",
  "ou",
  "o",
  "abeg",
  "dey",
  "wan",
  "make",
  "una",
  "oga",
]);

/** Words that follow "at" and are not an employer: "at least", "at home", "at night". */
const NOT_AFTER_AT = new Set([
  "least",
  "most",
  "home",
  "night",
  "once",
  "all",
  "any",
  "moment",
  "the",
  "a",
  "an",
  "this",
  "that",
  "work",
  "school",
  "uni",
  "university",
]);

const COMPANY_MARKERS = new Set(["at", "chez", "bei", "from"]);

const ANY_PLACE = words(
  "world\\s?wide|worldwide|anywhere|everywhere|any\\s?where|globally|global|all\\s+over|any\\s+(?:location|place|city|country|countries)|all\\s+(?:locations?|places|cities|countries)|whatever\\s+(?:location|place|city|country)|(?:in|at|location|place)\\s+any|partout|cualquier\\s+lugar|en\\s+todo\\s+el\\s+mundo|überall|uberall|weltweit|qualquer\\s+lugar|mundial",
);
const ANY_ROLE = /\b(?:any|all|every|whatever)\s+(?:roles?|titles?|functions?|fields?)\b|^(?:please\s+)?(?:just\s+)?(?:pick|choose|select)\s+all(?:\s+(?:that|which)\s+match(?:es)?)?$|^(?:please\s+)?all\s+(?:that|which)\s+match(?:es)?$/giu;
const ANY_STAGE = words(
  "both|either|either\\s+one|any\\s+type|jobs?(?:\\s*(?:and|or|&)\\s*|\\s+)internships?|internships?(?:\\s*(?:and|or|&)\\s*|\\s+)jobs?|les\\s+deux|ambos|ambas|beides|los\\s+dos",
);
const AUDIENCE = /\b(?:for\s+)?(?:emea|african|international)\s+students\b|\bstudents\s+in\s+(?:the\s+)?(?:emea|africa|europe)\b/giu;

/** Whole words in any script. `\\b` is ASCII-only, so it never matches next to "ü". */
function words(alternatives: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, "giu");
}

const PROGRAMMES: ReadonlyArray<readonly [RegExp, TrainingProgramme]> = [
  [/\bnysc\b/iu, "nysc"],
  [/\bsiwes\b/iu, "siwes"],
  [/\bindustrial training\b/iu, "it"],
  [/\bit (?:placement|internship|training)\b/iu, "it"],
];

interface Token {
  /** As typed, punctuation trimmed. */
  raw: string;
  /** Lowercase without accents. */
  fold: string;
  used: boolean;
}

/**
 * One message to slots. Order-independent: "I want a SWE role in UK from KPMG for internship"
 * and "internship KPMG UK SWE" give the same slots.
 */
export function extractSlots(input: string): Slots {
  const slots = emptySlots();
  let text = input.normalize("NFC").replace(AUDIENCE, " ");

  const pay = parsePayAsk(text);
  if (pay) {
    slots.pay = pay.pay;
    text = text.replace(pay.text, " ");
  }
  const posted = parsePostedWindow(text);
  if (posted) {
    slots.posted = posted.window;
    for (const phrase of posted.texts) text = text.replace(phrase, " ");
  }
  text = text.replace(/(\p{L})[-/](\p{L})/gu, "$1 $2").replace(/(\p{L})[-/](\p{L})/gu, "$1 $2");

  text = text.replace(ANY_ROLE, () => {
    slots.anyRole = true;
    return " ";
  });
  text = text.replace(ANY_STAGE, () => {
    slots.anyStage = true;
    return " ";
  });
  text = text.replace(ANY_PLACE, () => {
    slots.anyPlace = true;
    return " ";
  });
  for (const [pattern, programme] of PROGRAMMES) {
    if (!pattern.test(text)) continue;
    slots.programme = slots.programme ?? programme;
    if (programme === "it") slots.stage = "internship";
    text = text.replace(pattern, " ");
  }
  if ((slots.programme === "nysc" || slots.programme === "siwes") && !slots.stage) slots.stage = "internship";

  const tokens = tokenize(text);
  takeLevels(tokens, slots);
  takeStage(tokens, slots);
  takeWorkplace(tokens, slots);
  takePlace(tokens, slots);
  takeCompany(tokens, slots);
  takeIndustry(tokens, slots);
  slots.role = takeRole(tokens);

  if (slots.role === "it" && !slots.programme) {
    slots.programme = "it";
    slots.stage = slots.stage ?? "internship";
    slots.role = "";
  }
  if (slots.anyStage) slots.stage = null;
  if (slots.anyRole) slots.role = "";
  if (slots.anyPlace) {
    slots.location = "";
    slots.country = null;
    if (slots.workplace === "remote") slots.anyPlace = false;
  }
  return slots;
}

/** The search type a stage filters on. Finer stages are kept on the query for the live search words. */
export function stageType(stage: Stage | null): OpportunityType | null {
  switch (stage) {
    case null:
      return null;
    case "internship":
      return "internship";
    case "job":
    case "full_time":
    case "part_time":
    case "contract":
      return "job";
    case "open_source":
    case "graduate":
    case "apprenticeship":
    case "fellowship":
      return "opportunity";
    default:
      return assertNever(stage);
  }
}

export function stageLabel(stage: Stage): string {
  switch (stage) {
    case "internship":
      return "internship";
    case "job":
      return "job";
    case "full_time":
      return "full-time";
    case "part_time":
      return "part-time";
    case "contract":
      return "contract";
    case "open_source":
      return "open source";
    case "graduate":
      return "graduate scheme";
    case "apprenticeship":
      return "apprenticeship";
    case "fellowship":
      return "fellowship";
    default:
      return assertNever(stage);
  }
}

/** Posting text that shows a finer stage. Internship, job, and fellowship are covered by the type check. */
export function textShowsStage(text: string, stage: Stage | null | undefined): boolean {
  switch (stage) {
    case null:
    case undefined:
    case "internship":
    case "job":
    case "full_time":
    case "fellowship":
      return true;
    case "part_time":
      return /\bpart[\s-]?time\b|\bteilzeit\b|\btemps partiel\b/i.test(text);
    case "contract":
      return /\bcontract(?:or)?\b|\bfreelance\b|\bfixed[\s-]term\b|\btemporary\b/i.test(text);
    case "open_source":
      return /\bopen[\s-]?source\b|\bcontributor\b|\bgsoc\b|\bsummer of code\b|\boutreachy\b/i.test(text);
    case "graduate":
      return /\bgraduate\b|\bnew grad\b|\bentry[\s-]level\b|\bearly careers?\b/i.test(text);
    case "apprenticeship":
      return /\bapprentice(?:ship)?\b|\bausbildung\b|\balternance\b/i.test(text);
    default:
      return assertNever(stage);
  }
}

export function storedStage(value: unknown): Stage | null {
  switch (value) {
    case "internship":
    case "job":
    case "full_time":
    case "part_time":
    case "contract":
    case "open_source":
    case "graduate":
    case "apprenticeship":
    case "fellowship":
      return value;
    default:
      return null;
  }
}

export function storedWorkplace(value: unknown): Workplace | null {
  switch (value) {
    case "remote":
    case "onsite":
    case "hybrid":
      return value;
    default:
      return null;
  }
}

function tokenize(text: string): Token[] {
  return text
    .split(/\s+/)
    .map((part) => part.replace(/^[\s.,:;!?()"'“”‘’¿¡]+|[\s.,:;!?()"'“”‘’¿¡]+$/gu, "").replace(/['’]s$/u, ""))
    .filter(Boolean)
    .map((raw) => ({ raw, fold: fold(raw), used: false }));
}

function fold(value: string): string {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/^@/, "");
}

function free(tokens: readonly Token[], index: number, words: number): boolean {
  if (index + words > tokens.length) return false;
  for (let offset = 0; offset < words; offset += 1) if (tokens[index + offset]?.used) return false;
  return true;
}

function phraseAt(tokens: readonly Token[], index: number, words: number): string {
  return tokens
    .slice(index, index + words)
    .map((token) => token.fold)
    .join(" ");
}

function use(tokens: readonly Token[], index: number, words: number): void {
  for (let offset = 0; offset < words; offset += 1) {
    const token = tokens[index + offset];
    if (token) token.used = true;
  }
}

/** Longest table phrase starting at each free token. Calls `found` for each match in sentence order. */
function scan<T>(tokens: readonly Token[], table: ReadonlyArray<readonly [string, T]>, found: (value: T) => void): void {
  const longest = Math.max(...table.map(([phrase]) => phrase.split(" ").length));
  const lookup = new Map(table);
  for (let index = 0; index < tokens.length; index += 1) {
    for (let words = Math.min(longest, tokens.length - index); words >= 1; words -= 1) {
      if (!free(tokens, index, words)) continue;
      const value = lookup.get(phraseAt(tokens, index, words));
      if (value === undefined) continue;
      use(tokens, index, words);
      found(value);
      index += words - 1;
      break;
    }
  }
}

function takeLevels(tokens: Token[], slots: Slots): void {
  const levels: ReadonlyArray<readonly [string, EducationLevel]> = [
    ["fresh graduate", "fresh_grad"],
    ["fresh grad", "fresh_grad"],
    ["high school", "high_school"],
    ["boot camp", "bootcamp"],
  ];
  scan(tokens, levels, (level) => {
    slots.level = slots.level ?? level;
  });
  for (const token of tokens) {
    if (token.used || !isLevelWord(token.fold)) continue;
    token.used = true;
    slots.level = slots.level ?? parseEducation(token.fold);
  }
}

/** A specific stage beats "job" in the same message: "internship job" is an internship. */
function takeStage(tokens: Token[], slots: Slots): void {
  const seen: Stage[] = [];
  scan(tokens, STAGE_PHRASES, (stage) => seen.push(stage));
  const specific = seen.find((stage) => stage !== "job");
  const stage = specific ?? seen[0] ?? null;
  if (stage) slots.stage = slots.stage === "internship" ? slots.stage : stage;
}

function takeWorkplace(tokens: Token[], slots: Slots): void {
  scan(tokens, WORKPLACE_PHRASES, (workplace) => {
    slots.workplace = slots.workplace ?? workplace;
  });
}

/** Any city or country, anywhere in the message. A two-letter code counts only in capitals, or "uk". */
function takePlace(tokens: Token[], slots: Slots): void {
  for (let index = 0; index < tokens.length; index += 1) {
    for (const words of [4, 3, 2, 1]) {
      if (!free(tokens, index, words)) continue;
      const phrase = phraseAt(tokens, index, words);
      if (!isPlace(phrase, tokens[index]?.raw ?? "", words)) continue;
      use(tokens, index, words);
      if (!slots.location) {
        slots.location =
          PLACE_LABELS[phrase] ??
          tokens
            .slice(index, index + words)
            .map((token) => token.raw)
            .join(" ");
        slots.country = countryCodeFor(phrase) ?? null;
      }
      index += words - 1;
      break;
    }
  }
}

function isPlace(phrase: string, raw: string, words: number): boolean {
  if (!matchPlaceName(phrase)) return false;
  if (words > 1 || phrase.length > 2) return true;
  return phrase === "uk" || raw === raw.toUpperCase();
}

/**
 * A known employer anywhere, or a name right after "at", "@", "chez", or "bei". After "from"
 * an unknown name must be capitalised, so "from scratch" stays a sentence.
 */
const INDUSTRY_PHRASES: ReadonlyArray<readonly [string, Industry]> = [
  ["finance and technology firms", "finance and tech"],
  ["finance and tech firms", "finance and tech"],
  ["finance and technology", "finance and tech"],
  ["finance and tech", "finance and tech"],
  ["financial technology", "fintech"],
  ["fintech firms", "fintech"],
  ["fintech companies", "fintech"],
  ["fintech", "fintech"],
  ["technology companies", "tech"],
  ["technology firms", "tech"],
  ["tech companies", "tech"],
  ["tech firms", "tech"],
  ["banking firms", "banking"],
  ["finance firms", "finance"],
  ["finance companies", "finance"],
  ["consulting firms", "consulting"],
  ["consulting companies", "consulting"],
  ["banks", "banking"],
  ["banking", "banking"],
  ["consulting", "consulting"],
];

/** A sector phrase, before leftover words become a role. "finance and tech firms" is not a job title. */
function takeIndustry(tokens: Token[], slots: Slots): void {
  scan(tokens, INDUSTRY_PHRASES, (industry) => {
    slots.industry = slots.industry || industry;
  });
}

function takeCompany(tokens: Token[], slots: Slots): void {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.used) continue;
    const known = knownEmployerAt(
      tokens.map((item) => (item.used ? "" : item.fold)),
      index,
    );
    if (known) {
      use(tokens, index, known.words);
      if (!slots.company) slots.company = known.label;
      index += known.words - 1;
      continue;
    }
    const marked = token.raw.startsWith("@") && token.raw.length > 2;
    if (marked) {
      token.used = true;
      if (!slots.company) slots.company = token.raw.slice(1);
      continue;
    }
    if (!COMPANY_MARKERS.has(token.fold)) continue;
    const name = namedAfterMarker(tokens, index + 1, token.fold);
    if (!name) continue;
    use(tokens, index, name.words + 1);
    if (!slots.company) slots.company = name.label;
    index += name.words;
  }
}

function namedAfterMarker(tokens: readonly Token[], start: number, marker: string): { label: string; words: number } | null {
  const parts: string[] = [];
  for (let index = start; index < tokens.length && parts.length < 3; index += 1) {
    const token = tokens[index];
    if (!token || token.used) break;
    if (NOISE.has(token.fold) || COMPANY_MARKERS.has(token.fold) || ABBREVIATIONS[token.fold]) break;
    if (parts.length === 0 && NOT_AFTER_AT.has(token.fold)) return null;
    if (/^\d/.test(token.fold)) break;
    const capitalised = /^\p{Lu}/u.test(token.raw);
    if (marker === "from" && !capitalised) break;
    if (parts.length > 0 && !capitalised) break;
    parts.push(token.raw);
  }
  if (parts.length === 0) return null;
  return { label: parts.join(" "), words: parts.length };
}

interface RolePiece {
  index: number;
  end: number;
  text: string;
  known: boolean;
}

const PLACE_LABELS: Record<string, string> = {
  "bay area": "San Francisco Bay Area",
  "the bay area": "San Francisco Bay Area",
  "sf bay": "San Francisco Bay Area",
  "sf bay area": "San Francisco Bay Area",
  "san francisco bay": "San Francisco Bay Area",
  "san francisco bay area": "San Francisco Bay Area",
};

function takeRole(tokens: Token[]): string {
  const pieces: RolePiece[] = [];
  const longest = Math.max(...ROLE_PHRASES.map(([phrase]) => phrase.split(" ").length));
  const lookup = new Map(ROLE_PHRASES);
  for (let index = 0; index < tokens.length; index += 1) {
    for (let words = Math.min(longest, tokens.length - index); words >= 1; words -= 1) {
      if (!free(tokens, index, words)) continue;
      const role = lookup.get(phraseAt(tokens, index, words));
      if (!role) continue;
      use(tokens, index, words);
      pieces.push({ index, end: index + words - 1, text: role, known: true });
      index += words - 1;
      break;
    }
  }
  tokens.forEach((token, index) => {
    if (token.used || NOISE.has(token.fold) || /^\d+$/.test(token.fold) || !/\p{L}/u.test(token.fold)) return;
    const expanded = ABBREVIATIONS[token.fold];
    pieces.push({ index, end: index, text: expanded ?? token.fold, known: Boolean(expanded) || ROLE_WORDS.has(token.fold) });
  });
  const at = new Set(pieces.map((piece) => piece.index));
  tokens.forEach((token, index) => {
    if (!token.used && JOINERS.has(token.fold) && at.has(index - 1) && at.has(index + 1)) {
      pieces.push({ index, end: index, text: token.fold, known: false });
    }
  });
  pieces.sort((left, right) => left.index - right.index);
  const runs: RolePiece[][] = [];
  for (const piece of pieces) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (run && last && piece.index === last.index + 1) run.push(piece);
    else runs.push([piece]);
  }
  const named = runs.filter((run) => run.some((piece) => piece.known));
  const kept = named.length > 0 ? named : runs;
  return joinRoleRuns(kept, tokens);
}

/** Separate role runs joined by "or" stay two roles. Anything else stays one phrase. */
function joinRoleRuns(runs: readonly RolePiece[][], tokens: readonly Token[]): string {
  const parts: string[] = [];
  let previousEnd = -1;
  for (const run of runs) {
    const text = canonicalRole(run.map((piece) => piece.text).join(" "));
    const start = run[0]?.index ?? 0;
    const end = run[run.length - 1]?.end ?? start;
    if (!text) {
      previousEnd = end;
      continue;
    }
    if (parts.length > 0 && gapIsOr(tokens, previousEnd, start)) parts.push("or");
    parts.push(text);
    previousEnd = end;
  }
  return parts.join(" ");
}

function gapIsOr(tokens: readonly Token[], previousEnd: number, start: number): boolean {
  const between = tokens.slice(previousEnd + 1, start);
  return between.length === 1 && between[0]?.fold === "or";
}

/** Kept inside a role: "engineer in training", "head of marketing". */
const JOINERS = new Set(["in", "of", "and", "&"]);

const CANONICAL: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:ai|machine learning|ai machine learning|machine learning ai)$/, "machine learning engineer"],
  [/^(?:ai |)machine learning (?:engineer|engineering|developer)$/, "machine learning engineer"],
  [/^(?:ux|ui|ux ui|ui ux|ux design|ui design|ux ui design|ui ux design|ux ui designer|ui ux designer)$/, "ux designer"],
  [/^qa$/, "qa engineer"],
  [/^software (?:engineering|development|dev|developer)$/, "software engineer"],
  [/^software engineer (?:engineer|developer)$/, "software engineer"],
  [/^product$/, "product manager"],
  [/^data science$/, "data scientist"],
];

/** "software engineer software engineer" from "SWE/SDE" folds to one role, then to its canonical name. */
function canonicalRole(value: string): string {
  const words = value.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const unique = dedupeRepeats(words).join(" ");
  for (const [pattern, role] of CANONICAL) if (pattern.test(unique)) return role;
  return unique;
}

function dedupeRepeats(words: readonly string[]): string[] {
  const text = words.join(" ");
  for (let size = Math.floor(words.length / 2); size >= 1; size -= 1) {
    const head = words.slice(0, size).join(" ");
    if (words.length % size === 0 && text === Array.from({ length: words.length / size }, () => head).join(" ")) {
      return words.slice(0, size);
    }
  }
  return [...words];
}

function isLevelWord(value: string): boolean {
  switch (value) {
    case "ond":
    case "nd":
    case "hnd":
    case "bsc":
    case "bachelor":
    case "bachelors":
    case "bachelor's":
    case "diploma":
    case "masters":
    case "master's":
    case "msc":
    case "mba":
    case "bootcamp":
      return true;
    default:
      return false;
  }
}
