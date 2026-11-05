import type { ExaClient } from "../exa/client.js";
import { searchPeople, type PersonHit } from "../people/context-dev.js";
import { findPeople } from "../people/exa-people.js";
import { worksAt } from "../people/lookup.js";
import type { OutreachLookups } from "./flow.js";

const PRIORITY = [/found|ceo|co-?founder/i, /cto|chief/i, /recruit|talent|people/i, /hiring|manager|head|lead|director/i];

/**
 * Context.dev for the person (name and title only; it returns no emails), with Exa people search as the fallback
 * when Context.dev errors or finds nobody at the company. Exa news for one real recent headline.
 */
export function outreachLookups(input: {
  contextDevApiKey: string;
  exa: Pick<ExaClient, "search"> | null;
  now?: () => number;
  fetchImpl?: typeof fetch;
}): OutreachLookups {
  const now = input.now ?? Date.now;
  return {
    async person(company, role) {
      if (!company.trim()) return null;
      let people: PersonHit[] = [];
      let failure: unknown = null;
      if (input.contextDevApiKey) {
        try {
          const result = await searchPeople({
            apiKey: input.contextDevApiKey,
            query: `founders, recruiters or hiring managers${role ? ` for ${role}` : ""} at ${company}`.slice(0, 500),
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          });
          people = result.people.filter((person) => worksAt(person, company));
        } catch (error) {
          failure = error;
        }
      }
      if (people.length === 0 && input.exa) {
        const found = await findPeople({
          exa: input.exa,
          company,
          roles: ["founders", "CEO", "CTO", "recruiters", `hiring managers${role ? ` for ${role}` : ""}`],
        });
        people = found.filter((person) => worksAt(person, company));
        failure = null;
      }
      if (failure) throw failure;
      for (const pattern of PRIORITY) {
        const hit = people.find((person) => (pattern === PRIORITY[0] && person.isFounder) || pattern.test(person.title));
        if (hit) return { name: hit.name, title: hit.title };
      }
      const first = people[0];
      return first ? { name: first.name, title: first.title } : null;
    },
    async news(company) {
      if (!input.exa || !company.trim()) return "";
      const results = await input.exa.search({
        query: `${company} news`,
        category: "news",
        numResults: 5,
        startPublishedDate: new Date(now() - 120 * 86_400_000).toISOString(),
      });
      const key = company.toLowerCase().replace(/[^a-z0-9]+/g, "");
      const hit = results.find((result) => result.title && result.title.toLowerCase().replace(/[^a-z0-9]+/g, "").includes(key));
      return hit ? hit.title.replace(/\s+[|–-]\s+[^|–-]{2,40}$/, "").trim() : "";
    },
  };
}
