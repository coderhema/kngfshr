import { ycCompanyByName } from "../jobs/yc-catalog.js";
import { wantsYcBlob } from "../jobs/yc.js";
import type { JobSearchRequest } from "../jobs/search.js";
import type { NormalizedSearch } from "./normalize.js";
import { sourcesFor, X_DOMAINS, type SourceDef } from "./sources.js";

export const MAX_PIPELINE_QUERIES = 8;

export interface BuiltQuery {
  source: string;
  request: JobSearchRequest;
}

/** One query per title and place, then X. X keeps a slot inside the shared cap. */
export function buildQueries(spec: NormalizedSearch): BuiltQuery[] {
  const x = xQueries(spec);
  const rest = sourceQueries(spec);
  const room = Math.max(0, MAX_PIPELINE_QUERIES - x.length);
  return [...rest.slice(0, room), ...x];
}

export function xQueries(spec: NormalizedSearch): BuiltQuery[] {
  const place = spec.titles.length > 0 ? spec.company || spec.locations[0] || "" : spec.locations[0] || "";
  const heads = spec.titles.length > 0 ? spec.titles.slice(0, 2) : spec.company ? [spec.company] : [];
  return heads.map((title) => ({
    source: "x",
    request: {
      query: `${title} ${place} hiring apply`.replace(/\s+/g, " ").trim(),
      purpose: "Find indexed hiring posts that link to an open job application",
      includeDomains: [...X_DOMAINS],
    },
  }));
}

function sourceQueries(spec: NormalizedSearch): BuiltQuery[] {
  const blob = `${spec.company ?? ""} ${spec.titles.join(" ")}`;
  const yc = wantsYcBlob(blob) || Boolean(spec.company && ycCompanyByName(spec.company));
  const matched = sourcesFor({ locationKeys: spec.locationKeys, workMode: spec.workMode }).filter((source) => source.id !== "yc" || yc);
  const sources = yc ? [...matched.filter((source) => source.id === "yc"), ...matched.filter((source) => source.id !== "yc")] : matched;
  const titles = spec.titles.length > 0 ? spec.titles.slice(0, 2) : [""];
  const places = (spec.locations.length > 0 ? spec.locations : [""]).slice(0, 2);
  const queries: BuiltQuery[] = [];
  for (const source of sources) {
    for (const title of titles) {
      for (const place of places) {
        queries.push(fillSource(source, title, place, spec.company ?? ""));
      }
    }
  }
  return queries;
}

function fillSource(source: SourceDef, title: string, location: string, company: string): BuiltQuery {
  const query = source.query
    .replaceAll("{title}", title)
    .replaceAll("{location}", location)
    .replaceAll("{company}", company)
    .replace(/\s+/g, " ")
    .trim();
  return {
    source: source.id,
    request: {
      query,
      purpose: `Find open ${title || company || "student"} roles`,
      includeDomains: [...source.domains],
    },
  };
}
