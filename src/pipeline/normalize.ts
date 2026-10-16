import type { SearchSpec, Stage } from "./spec.js";

const TITLE_ALIAS: Record<string, string> = {
  swe: "Software Engineer",
  sde: "Software Development Engineer",
  ds: "Data Scientist",
  ml: "Machine Learning Engineer",
  pm: "Product Manager",
  ba: "Business Analyst",
  qa: "QA Engineer",
};

interface Place {
  label: string;
  keys: string[];
}

const PLACES: Record<string, Place> = {
  emea: { label: "EMEA", keys: ["emea"] },
  "europe middle east and africa": { label: "EMEA", keys: ["emea"] },
  apac: { label: "APAC", keys: ["apac"] },
  "asia pacific": { label: "APAC", keys: ["apac"] },
  latam: { label: "LATAM", keys: ["latam"] },
  "latin america": { label: "LATAM", keys: ["latam"] },
  dach: { label: "DACH", keys: ["dach"] },
  nordics: { label: "Nordics", keys: ["nordics"] },
  "nordic countries": { label: "Nordics", keys: ["nordics"] },
  gcc: { label: "GCC", keys: ["gcc"] },
  "bay area": { label: "San Francisco Bay Area", keys: ["us-bay"] },
  "san francisco bay area": { label: "San Francisco Bay Area", keys: ["us-bay"] },
  "silicon valley": { label: "Silicon Valley", keys: ["us-bay"] },
  nyc: { label: "New York", keys: ["us-nyc"] },
  "new york": { label: "New York", keys: ["us-nyc"] },
  "new york city": { label: "New York", keys: ["us-nyc"] },
  uk: { label: "United Kingdom", keys: ["gb"] },
  "u k": { label: "United Kingdom", keys: ["gb"] },
  "united kingdom": { label: "United Kingdom", keys: ["gb"] },
  britain: { label: "United Kingdom", keys: ["gb"] },
  "great britain": { label: "United Kingdom", keys: ["gb"] },
  england: { label: "United Kingdom", keys: ["gb"] },
  scotland: { label: "United Kingdom", keys: ["gb"] },
  wales: { label: "United Kingdom", keys: ["gb"] },
  london: { label: "London", keys: ["gb-london"] },
  berlin: { label: "Berlin", keys: ["de-berlin"] },
  germany: { label: "Germany", keys: ["de"] },
  nigeria: { label: "Nigeria", keys: ["ng"] },
  ng: { label: "Nigeria", keys: ["ng"] },
  lagos: { label: "Lagos", keys: ["ng-lagos"] },
  remote: { label: "Remote", keys: ["remote"] },
  "united states": { label: "United States", keys: ["us"] },
  usa: { label: "United States", keys: ["us"] },
  us: { label: "United States", keys: ["us"] },
};

/** A parent covers its children. Shared continents do not make two cities the same place. */
const COVERS: Record<string, readonly string[]> = {
  emea: ["gb", "gb-london", "de", "de-berlin", "ng", "ng-lagos", "dach"],
  dach: ["de", "de-berlin"],
  gb: ["gb-london"],
  de: ["de-berlin"],
  ng: ["ng-lagos"],
  us: ["us-bay", "us-nyc"],
  apac: ["sg", "jp", "au", "in"],
  latam: ["br", "mx"],
  gcc: ["ae", "sa", "qa"],
  nordics: ["se", "no", "dk", "fi"],
};

export interface NormalizedSearch {
  titles: string[];
  company: string | null;
  industry: string | null;
  seniority: SearchSpec["seniority"];
  stage: Stage | null;
  locations: string[];
  locationKeys: string[][];
  workMode: SearchSpec["work_mode"];
  employmentType: SearchSpec["employment_type"];
  salaryMin: number | null;
  salaryCurrency: string | null;
  mustHave: string[];
  exclude: string[];
  postedWithinDays: number | null;
}

export interface SearchConflict {
  kind: "location" | "stage";
  question: string;
  options: [string, string];
}

export function normalizeSpec(raw: SearchSpec, text: string): NormalizedSearch {
  const titles: string[] = [];
  let stage = raw.stage === "any" ? null : raw.stage;
  for (const title of raw.titles) {
    const expanded = expandTitle(title);
    const stripped = stripStage(expanded);
    if (stripped.stage && !stage) stage = stripped.stage;
    const clean = stripped.title.replace(/\s+/g, " ").trim();
    if (clean) titles.push(clean);
  }
  if (/\bundergrad(uate)?s?\b/i.test(text) && !stage) {
    stage = /\bplacement\b/i.test(text) ? "placement" : "internship";
  }
  const places = raw.locations.map(normalizePlace).filter((place) => place.label.length > 0);
  const company = cleanName(raw.company);
  return {
    titles: unique(titles),
    company,
    industry: cleanName(raw.industry),
    seniority: raw.seniority === "any" ? null : raw.seniority,
    stage,
    locations: places.map((place) => place.label),
    locationKeys: places.map((place) => place.keys),
    workMode: raw.work_mode === "any" ? null : raw.work_mode,
    employmentType: raw.employment_type === "any" ? null : raw.employment_type,
    salaryMin: raw.salary_min,
    salaryCurrency: cleanName(raw.salary_currency),
    mustHave: cleanList(raw.must_have_keywords),
    exclude: cleanList(raw.exclude_keywords),
    postedWithinDays: raw.posted_within_days,
  };
}

/** A profile country fills an empty place. It is not a second location they asked for. */
export function withDefaultCountry(spec: NormalizedSearch, country: string): NormalizedSearch {
  if (spec.locations.length > 0 || !country.trim()) return spec;
  const place = normalizePlace(country);
  if (!place.label) return spec;
  return { ...spec, locations: [place.label], locationKeys: [place.keys] };
}

export function findConflict(text: string, spec: NormalizedSearch): SearchConflict | null {
  for (let left = 0; left < spec.locations.length; left += 1) {
    for (let right = left + 1; right < spec.locations.length; right += 1) {
      const a = spec.locationKeys[left] ?? [];
      const b = spec.locationKeys[right] ?? [];
      if (overlaps(a, b)) continue;
      const first = spec.locations[left] ?? "A";
      const second = spec.locations[right] ?? "B";
      return {
        kind: "location",
        question: `${first} or ${second}?`,
        options: [first, second],
      };
    }
  }
  const intern = /\b(intern(ship)?s?|placements?|undergrad(uate)?s?)\b/i.test(text);
  const permanent = /\bfull[-\s]?time\b|\bpermanent\b/i.test(text);
  if (intern && permanent) {
    return { kind: "stage", question: "Internship or full-time?", options: ["Internship", "Full-time"] };
  }
  return null;
}

export function applyPick(spec: NormalizedSearch, conflict: SearchConflict, choice: 0 | 1 | "both"): NormalizedSearch {
  if (choice === "both") {
    if (conflict.kind === "stage") return { ...spec, stage: null };
    return spec;
  }
  if (conflict.kind === "location") {
    const label = conflict.options[choice];
    const index = spec.locations.findIndex((item) => item.toLowerCase() === label.toLowerCase());
    const keys = (index >= 0 ? spec.locationKeys[index] : spec.locationKeys[choice]) ?? [];
    return { ...spec, locations: [label], locationKeys: [keys] };
  }
  return { ...spec, stage: choice === 0 ? "internship" : "full_time" };
}

/** Changed fields replace the previous search. Blank fields stay. A named company is never dropped by an empty one. */
export function mergeSpecs(prior: NormalizedSearch, next: NormalizedSearch): NormalizedSearch {
  return {
    titles: next.titles.length > 0 ? next.titles : prior.titles,
    company: next.company ?? prior.company,
    industry: next.industry ?? prior.industry,
    seniority: next.seniority ?? prior.seniority,
    stage: next.stage ?? prior.stage,
    locations: next.locations.length > 0 ? next.locations : prior.locations,
    locationKeys: next.locations.length > 0 ? next.locationKeys : prior.locationKeys,
    workMode: next.workMode ?? prior.workMode,
    employmentType: next.employmentType ?? prior.employmentType,
    salaryMin: next.salaryMin ?? prior.salaryMin,
    salaryCurrency: next.salaryCurrency ?? prior.salaryCurrency,
    mustHave: next.mustHave.length > 0 ? next.mustHave : prior.mustHave,
    exclude: next.exclude.length > 0 ? next.exclude : prior.exclude,
    postedWithinDays: next.postedWithinDays ?? prior.postedWithinDays,
  };
}

export function canSearch(spec: NormalizedSearch): boolean {
  return spec.titles.length > 0 || Boolean(spec.company);
}

export function expandTitle(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((part) => TITLE_ALIAS[part.toLowerCase().replace(/[.,]/g, "")] ?? part)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizePlace(raw: string): Place {
  const tidy = raw.trim().replace(/\s+/g, " ");
  if (!tidy) return { label: "", keys: [] };
  const key = tidy.toLowerCase().replace(/\./g, "");
  const known = PLACES[key];
  if (known) return known;
  const parts = tidy.split(",").map((part) => part.trim().toLowerCase().replace(/\./g, ""));
  if (parts.length > 1) {
    const city = PLACES[parts[0] ?? ""];
    if (city) return city;
  }
  return { label: tidy, keys: [key] };
}

function stripStage(title: string): { title: string; stage: "internship" | "placement" | null } {
  if (/\bintern(ship)?s?\b/i.test(title)) {
    return { title: title.replace(/\bintern(ship)?s?\b/gi, "").trim(), stage: "internship" };
  }
  if (/\bplacement\b/i.test(title)) {
    return { title: title.replace(/\bplacements?\b/gi, "").trim(), stage: "placement" };
  }
  return { title, stage: null };
}

function overlaps(left: readonly string[], right: readonly string[]): boolean {
  if (left.includes("remote") || right.includes("remote")) return true;
  const a = new Set(left);
  const b = new Set(right);
  for (const key of a) if (b.has(key)) return true;
  return covers(left, right) || covers(right, left);
}

function covers(parent: readonly string[], child: readonly string[]): boolean {
  const covered = new Set<string>();
  for (const key of parent) {
    covered.add(key);
    for (const item of COVERS[key] ?? []) covered.add(item);
  }
  return child.every((key) => covered.has(key));
}

function cleanName(value: string | null): string | null {
  const text = value?.trim() ?? "";
  return text ? text : null;
}

function cleanList(values: readonly string[]): string[] {
  return unique(values.map((value) => value.trim()).filter(Boolean));
}

function unique(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}
