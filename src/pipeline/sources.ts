export const X_DOMAINS = ["x.com", "twitter.com"] as const;

export type SourceKind =
  | "ats_api"
  | "enterprise_ats"
  | "early_career"
  | "aggregator"
  | "startup"
  | "remote"
  | "regional"
  | "x";

export interface SourceDef {
  id: string;
  kind: SourceKind;
  domains: readonly string[];
  /** `{title}`, `{location}`, and `{company}` are filled in code. No site: operator. */
  query: string;
  /** Empty matches every place. Otherwise one location key must be listed. */
  places: readonly string[];
  remoteOnly?: boolean;
}

/**
 * Public ATS APIs, enterprise career sites, early-career boards, aggregators,
 * startups, remote boards, regional boards, and X. X is searched through
 * The search client with include_domains, not the X API.
 */
export const SOURCE_REGISTRY: readonly SourceDef[] = [
  {
    id: "ats",
    kind: "ats_api",
    domains: ["greenhouse.io", "lever.co", "ashbyhq.com"],
    query: "{title} {location} {company}",
    places: [],
  },
  {
    id: "enterprise",
    kind: "enterprise_ats",
    domains: ["myworkdayjobs.com", "avature.net", "smartrecruiters.com"],
    query: "{title} {location} {company}",
    places: [],
  },
  {
    id: "early",
    kind: "early_career",
    domains: ["targetjobs.co.uk", "prospects.ac.uk", "gradcracker.com"],
    query: "{title} internship {location}",
    places: [],
  },
  {
    id: "aggregator",
    kind: "aggregator",
    domains: ["linkedin.com", "indeed.com"],
    query: "{title} {location} {company}",
    places: [],
  },
  {
    id: "startup",
    kind: "startup",
    domains: ["wellfound.com", "otta.com"],
    query: "{title} {location} {company}",
    places: [],
  },
  {
    id: "yc",
    kind: "startup",
    domains: ["ycombinator.com", "workatastartup.com"],
    query: "{company} {title} jobs",
    places: [],
  },
  {
    id: "remote",
    kind: "remote",
    domains: ["weworkremotely.com", "remoteok.com"],
    query: "{title} remote {company}",
    places: [],
    remoteOnly: true,
  },
  {
    id: "nigeria",
    kind: "regional",
    domains: ["jobberman.com", "myjobmag.com"],
    query: "{title} {location} {company}",
    places: ["ng", "ng-lagos"],
  },
  {
    id: "uk",
    kind: "regional",
    domains: ["cwjobs.co.uk", "reed.co.uk"],
    query: "{title} {location} {company}",
    places: ["gb", "gb-london"],
  },
  {
    id: "x",
    kind: "x",
    domains: X_DOMAINS,
    query: "{title} {place} hiring apply",
    places: [],
  },
];

export function sourcesFor(input: { locationKeys: readonly string[][]; workMode: string | null }): SourceDef[] {
  return SOURCE_REGISTRY.filter((source) => source.kind !== "x" && sourceFits(source, input));
}

function sourceFits(source: SourceDef, input: { locationKeys: readonly string[][]; workMode: string | null }): boolean {
  if (source.remoteOnly && input.workMode !== "remote") return false;
  if (source.places.length === 0) return true;
  const keys = new Set(input.locationKeys.flat());
  return source.places.some((place) => keys.has(place));
}
