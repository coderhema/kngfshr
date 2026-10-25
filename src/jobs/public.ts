import type { OpportunityQuery, OpportunityType } from "../opportunities/types.js";
import { fetchOpenBoards } from "./careers.js";
import type { PublicJobSources } from "./find.js";
import { LinkedInGuest } from "./linkedin.js";
import { liveContext } from "./live-context.js";

let shared: PublicJobSources | null = null;

function createPublicSources(options?: {
  fetchImpl?: typeof fetch;
  linkedin?: LinkedInGuest;
  now?: () => number;
}): PublicJobSources {
  const linkedin = options?.linkedin ?? new LinkedInGuest({ fetchImpl: options?.fetchImpl });
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const now = options?.now ?? (() => Date.now());
  return {
    linkedin(query) {
      return linkedin.search({
        keywords: linkedInKeywords(query),
        location: query.remoteOnly ? "" : query.location.trim(),
        now: now(),
        internship: query.type === "internship" || /\bintern/.test(query.role),
        ...(query.remoteOnly ? { remote: true } : {}),
        ...(query.posted ? { pastSeconds: query.posted.hours * 3600 } : {}),
      });
    },
    boards(company) {
      const context = liveContext();
      return fetchOpenBoards(company, fetchImpl, { query: context?.query ?? null, reader: context?.reader ?? null });
    },
  };
}

export function sharedPublicSources(): PublicJobSources {
  shared ??= createPublicSources();
  return shared;
}

/** Off during vitest so catalog tests never call LinkedIn or an ATS host. */
export function publicSourcesForRuntime(): PublicJobSources | null {
  if (process.env.VITEST) return null;
  return sharedPublicSources();
}

function linkedInKeywords(query: OpportunityQuery): string {
  return [query.company.trim(), query.role.trim(), kindWord(query.type)].filter(Boolean).join(" ");
}

function kindWord(type: OpportunityType | null): string {
  switch (type) {
    case "internship":
      return "internship";
    case "job":
      return "job";
    case "opportunity":
      return "graduate";
    case null:
      return "";
    default: {
      const neverType: never = type;
      return neverType;
    }
  }
}
