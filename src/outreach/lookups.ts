import type { ExaClient } from "../exa/client.js";
import { findPeople } from "../people/exa-people.js";
import { worksAt } from "../people/lookup.js";
import type { OutreachLookups } from "./flow.js";

const PRIORITY = [/found|ceo|co-?founder/i, /cto|chief/i, /recruit|talent|people/i, /hiring|manager|head|lead|director/i];

/** Exa people search for the person (name and title only; never an email), Exa news for one real recent headline. */
export function outreachLookups(input: { exa: Pick<ExaClient, "search"> | null; now?: () => number }): OutreachLookups {
  const now = input.now ?? Date.now;
  return {
    async person(company, role) {
      if (!input.exa || !company.trim()) return null;
      const found = await findPeople({
        exa: input.exa,
        company,
        roles: ["founders", "CEO", "CTO", "recruiters", `hiring managers${role ? ` for ${role}` : ""}`],
      });
      const people = found.filter((person) => worksAt(person, company));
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
