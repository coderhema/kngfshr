import { looksLikeInternship } from "../jobs/constraints.js";
import { oneLineSummary } from "../sources/posted.js";
import { countryCodeFor, countryName, normalizeCountryCode } from "./places.js";
import type {
  AccessFlag,
  CatalogListing,
  EducationLevel,
  IngestedPosting,
  OpportunityType,
  RemoteMode,
} from "./types.js";

const SKILL_WORDS = [
  "python", "sql", "javascript", "typescript", "excel", "react", "vue", "angular", "frontend", "java", "figma",
  "accounting", "writing", "research", "communication", "cad", "aws", "salesforce", "nurse", "nursing",
];

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function toCatalogListing(posting: IngestedPosting, now: number): CatalogListing {
  const blob = [posting.title, posting.locationText, posting.workplace, posting.department, posting.employmentType, posting.description]
    .join("\n");
  const country =
    normalizeCountryCode(posting.countryCode ?? "") ??
    countryCodeFor(posting.locationText) ??
    countryCodeFor(posting.description.slice(0, 280)) ??
    "";
  const remote = detectRemote(posting.locationText, posting.workplace, blob);
  const visa = detectVisa(blob);
  const international = detectInternational(blob, visa);
  const educationLevels = detectEducation(`${posting.educationText}\n${posting.title}\n${posting.employmentType}\n${posting.description.slice(0, 800)}`);
  const finalYearOnly = /final[- ]year|penultimate|graduating student/.test(blob.toLowerCase());
  const senior = isSenior(posting);
  const postgradOnly = requiresPostgrad(`${posting.educationText}\n${posting.description.slice(0, 800)}`);
  const deadlineAt = parseDeadline(posting.deadlineText);
  const type = posting.typeHint ?? detectType(posting.title, posting.employmentType, blob);
  const postedAt = finitePosted(posting.postedAt);
  const field = detectField(`${posting.title} ${posting.department}`);
  const city = cityFrom(posting.locationText);
  const summary = snippetFor({ type, city, country, remote, visa, international, educationLevels, field });
  const detail = posting.description.replace(/\s+/g, " ").trim().slice(0, 400);
  return {
    id: `${posting.sourceId}:${posting.externalId}`.slice(0, 220),
    sourceId: posting.sourceId,
    externalId: posting.externalId,
    title: posting.title.replace(/\s+/g, " ").trim().slice(0, 180),
    organisation: posting.organisation.replace(/\s+/g, " ").trim().slice(0, 120) || posting.sourceId,
    url: posting.url,
    type,
    field,
    skills: detectSkills(blob),
    country,
    city,
    remote,
    visa,
    international,
    educationLevels,
    finalYearOnly,
    studentEligible: !senior && !postgradOnly,
    deadlineAt,
    postedAt,
    commitment: commitmentLabel(type, posting.employmentType),
    summary: oneLineSummary(posting.description, posting.title),
    snippet: [summary, detail].filter(Boolean).join(" — ").slice(0, 500),
    active: deadlineAt === null || deadlineAt >= now,
    fetchedAt: now,
  };
}

function detectRemote(location: string, workplace: string, blob: string): RemoteMode {
  const workplaceKey = workplace.trim().toLowerCase();
  if (workplaceKey === "remote") return "remote";
  if (workplaceKey === "hybrid") return "hybrid";
  if (workplaceKey === "onsite" || workplaceKey === "on-site") return "onsite";
  const text = `${location}\n${blob}`.toLowerCase();
  if (/\bremote\b|work from home|anywhere in the world|distributed team/.test(text)) return "remote";
  if (/\bhybrid\b/.test(text)) return "hybrid";
  if (location.trim()) return "onsite";
  return "unknown";
}

function detectVisa(blob: string): AccessFlag {
  const text = blob.toLowerCase();
  if (/no sponsorship|cannot sponsor|can't sponsor|will not sponsor|not able to sponsor|must have the right to work|citizens only|nationals only/.test(text)) {
    return "no";
  }
  if (/visa sponsorship|sponsor(?:s| a)? visa|sponsorship is available|we will sponsor|we'll sponsor|relocation support/.test(text)) {
    return "yes";
  }
  return "unknown";
}

function detectInternational(blob: string, visa: AccessFlag): AccessFlag {
  const text = blob.toLowerCase();
  if (/citizens only|nationals only|must have the right to work|no sponsorship/.test(text)) return "no";
  if (/open to international|international applicants|applicants from anywhere|any country|worldwide applicants/.test(text)) return "yes";
  if (visa === "yes") return "yes";
  return "unknown";
}

const STUDENT_BAND: readonly EducationLevel[] = [
  "high_school",
  "diploma",
  "associate",
  "ond",
  "hnd",
  "bsc",
  "masters",
  "bootcamp",
  "fresh_grad",
];

function detectEducation(text: string): EducationLevel[] {
  const value = text.toLowerCase();
  const levels = new Set<EducationLevel>();
  if (/\bhigh school\b|\bsecondary school\b|\ba-?levels?\b/.test(value)) levels.add("high_school");
  if (/\bond\b|\bordinary national diploma\b/.test(value)) levels.add("ond");
  if (/\bhnd\b|\bhigher national diploma\b/.test(value)) levels.add("hnd");
  else if (/\bnational diploma\b/.test(value)) levels.add("ond");
  if (/\bdiploma\b/.test(value) && !/\bnational diploma\b/.test(value)) levels.add("diploma");
  if (/\bassociate(?:'s)? degree\b/.test(value)) levels.add("associate");
  if (/\bbsc\b|\bb\.sc\b|\bbachelor/.test(value) || /\bundergraduate\b/.test(value)) levels.add("bsc");
  if (/\bmaster(?:'s|s)\b|\bmaster of\b|\bm\.?\s?sc\b|\bmba\b/.test(value)) levels.add("masters");
  if (/\bboot\s?camps?\b/.test(value)) levels.add("bootcamp");
  if (/fresh graduate|recent graduate|graduate (?:programme|program|scheme)|entry[- ]level|nysc|0-2 years/.test(value)) {
    levels.add("fresh_grad");
    levels.add("bsc");
  }
  if (/\bintern/.test(value)) {
    if (levels.size === 0) {
      for (const level of STUDENT_BAND) levels.add(level);
    } else {
      levels.add("ond");
      levels.add("hnd");
      levels.add("bsc");
    }
  }
  return STUDENT_BAND.filter((level) => levels.has(level));
}

function requiresPostgrad(text: string): boolean {
  const value = text.toLowerCase();
  const doctorate = /phd required|doctorate required/.test(value);
  if (!doctorate) return false;
  const allowsStudentBand = /bachelor|\bbsc\b|\bhnd\b|\bond\b|undergraduate|master/.test(value);
  return !allowsStudentBand;
}

function isSenior(posting: IngestedPosting): boolean {
  const title = posting.title.toLowerCase();
  const experience = posting.experienceText.toLowerCase();
  const friendly = /intern|graduate|junior|entry[- ]level|trainee|nysc|siwes|summer analyst|early professional/.test(title);
  if (friendly) return false;
  if (/mid-senior|director|principal|head of|\bvp\b|vice president|staff engineer/.test(title)) return true;
  if (/^senior\b|\bsenior\b/.test(title)) return true;
  if (/mid-senior|director|executive|[5-9]\+ years|10\+ years/.test(experience)) return true;
  return false;
}

export function commitmentLabel(type: OpportunityType, employmentType: string): string {
  const employment = employmentType.trim().toLowerCase().replace(/[_-]+/g, " ");
  if (/\bintern/.test(employment) || type === "internship") return "internship";
  if (/full\s*time/.test(employment)) return "full-time";
  if (/part\s*time/.test(employment)) return "part-time";
  if (/\bcontract\b/.test(employment)) return "contract";
  if (type === "opportunity") return "programme";
  if (type === "job") return "job";
  const neverType: never = type;
  return neverType;
}

function finitePosted(value: number | null): number | null {
  if (value === null || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

function detectType(title: string, employment: string, blob: string): OpportunityType {
  const text = `${title}\n${employment}\n${blob.slice(0, 400)}`.toLowerCase();
  const seniorTitle = /\b(?:senior|director|principal|head of|vice president|\bvp\b)\b/.test(title.toLowerCase());
  if (looksLikeInternship(text) && !seniorTitle) return "internship";
  if (/fellowship|scholarship|graduate (?:programme|program|scheme)|leadership programme|call for applications/.test(text)) {
    return "opportunity";
  }
  return "job";
}

function detectField(text: string): string {
  const value = text.toLowerCase();
  const fields: Array<[string, RegExp]> = [
    ["software", /software|developer|engineer|frontend|backend|full[- ]stack/],
    ["data", /data analyst|data science|machine learning|analytics/],
    ["design", /designer|\bux\b|\bui\b/],
    ["finance", /finance|accounting|audit/],
    ["marketing", /marketing|brand|growth|communications/],
    ["business", /business|operations|product manager|consult/],
    ["health", /health|nurse|clinical|medical/],
    ["law", /\blaw\b|legal/],
    ["agriculture", /agricultur|agronom/],
  ];
  for (const [field, pattern] of fields) {
    if (pattern.test(value)) return field;
  }
  return "";
}

function detectSkills(blob: string): string[] {
  const value = blob.toLowerCase();
  return SKILL_WORDS.filter((skill) => value.includes(skill));
}

function cityFrom(location: string): string {
  const first = location.split(",")[0]?.trim() ?? "";
  if (!first || /remote|hybrid|anywhere/i.test(first)) return "";
  return first.slice(0, 80);
}

function parseDeadline(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const iso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso?.[1] && iso[2] && iso[3]) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const named = text.match(/\b(\d{1,2})\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+(20\d{2})\b/i);
  if (named?.[1] && named[2] && named[3]) {
    return Date.UTC(Number(named[3]), MONTHS.indexOf(named[2].toLowerCase()), Number(named[1]));
  }
  return null;
}

function snippetFor(input: {
  type: OpportunityType;
  city: string;
  country: string;
  remote: RemoteMode;
  visa: AccessFlag;
  international: AccessFlag;
  educationLevels: EducationLevel[];
  field: string;
}): string {
  const bits: string[] = [input.type];
  const place = [input.city, countryName(input.country)].filter(Boolean).join(", ");
  if (place) bits.push(place);
  if (input.remote === "remote" || input.remote === "hybrid") bits.push(input.remote);
  if (input.visa === "yes") bits.push("visa sponsorship");
  else if (input.international === "yes") bits.push("open to international applicants");
  if (input.field) bits.push(input.field);
  if (input.educationLevels.length) bits.push(input.educationLevels.join("/"));
  return bits.join(" · ").slice(0, 240);
}
