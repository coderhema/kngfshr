/**
 * Live web smoke search. Runs each query through the same slot parser and retrieval pipeline the bot uses,
 * and prints the raw Search API result count, latency, and hosts, then the pipeline's ranked list.
 *
 *   npm run smoke:search
 *   npm run smoke:search -- "data analyst internship Lagos" "Google SWE London"
 *
 * Reads EXA_API_KEY from the environment or .env. The key is never printed.
 */
import { loadEnvFile } from "../src/config.js";
import { worldwideRequests } from "../src/jobs/careers.js";
import { mergeSearchQuery } from "../src/jobs/constraints.js";
import { findRankedListings } from "../src/jobs/find.js";
import { publicSourcesForRuntime } from "../src/jobs/public.js";
import { advanceSearch, commandFromDraft } from "../src/jobs/search-draft.js";
import { filterEcho } from "../src/messages.js";
import { signalsFromProfile } from "../src/opportunities/student.js";
import type { OpportunityQuery } from "../src/opportunities/types.js";
import { RuleRanker } from "../src/rank/rule-ranker.js";
import { Store } from "../src/store.js";
import { ExaClient } from "../src/exa/client.js";
import { ExaWeb } from "../src/exa/web.js";
import { WebError } from "../src/web/tools.js";
import type { Logger } from "../src/types.js";

const DEFAULT_QUERIES = ["SWE internship UK", "KPMG UK internship"];

loadEnvFile(".env");
const apiKey = process.env.EXA_API_KEY?.trim() ?? "";
if (!apiKey) {
  process.stderr.write("EXA_API_KEY is not set. Add it to .env or export it, then rerun. Nothing was called.\n");
  process.exit(2);
}

const log: Logger = {
  info: (line) => process.stderr.write(`  · ${line}\n`),
  warn: (line) => process.stderr.write(`  ! ${line}\n`),
  error: (line) => process.stderr.write(`  ✗ ${line}\n`),
};
const client = new ExaWeb({ exa: new ExaClient({ apiKey, log }), log });
const queries = process.argv.slice(2).filter((arg) => arg.trim());
let failed = false;

for (const text of queries.length > 0 ? queries : DEFAULT_QUERIES) {
  process.stdout.write(`\n=== ${text}\n`);
  const query = queryFor(text);
  if (!query) {
    process.stdout.write("The slot parser found no role or company, so the bot would ask first. Skipped.\n");
    continue;
  }
  process.stdout.write(`${filterEcho(query)}\n`);

  for (const request of worldwideRequests(query)) {
    const started = Date.now();
    try {
      const hits = await client.search(request);
      const hosts = [...new Set(hits.map((hit) => hostOf(hit.url)))];
      process.stdout.write(
        `Search API  "${request.query}"${request.countryCode ? ` location=${request.countryCode}` : ""}: ${hits.length} results in ${Date.now() - started} ms\n`,
      );
      process.stdout.write(`  hosts: ${hosts.slice(0, 10).join(", ") || "none"}\n`);
    } catch (error) {
      failed = true;
      process.stdout.write(`Search API  "${request.query}": failed after ${Date.now() - started} ms (${describe(error)})\n`);
    }
  }

  const store = Store.open(":memory:");
  const started = Date.now();
  try {
    const found = await findRankedListings({
      store,
      ranker: new RuleRanker(),
      web: client,
      sources: publicSourcesForRuntime(),
      query,
      student: signalsFromProfile(null),
      now: Date.now(),
      log,
    });
    process.stdout.write(`Pipeline: ${found.ranked.length} listings in ${Date.now() - started} ms\n`);
    for (const [index, hit] of found.ranked.slice(0, 8).entries()) {
      process.stdout.write(`  ${index + 1}. ${hit.listing.title} — ${hit.listing.organisation} (${hostOf(hit.listing.url)})\n`);
    }
    if (found.miss) process.stdout.write(`  miss: ${found.miss}\n`);
  } catch (error) {
    failed = true;
    process.stdout.write(`Pipeline failed after ${Date.now() - started} ms (${describe(error)})\n`);
  } finally {
    store.close();
  }
}
process.exit(failed ? 1 : 0);

function queryFor(text: string): OpportunityQuery | null {
  const turn = advanceSearch(text, null, Date.now());
  if (turn.action !== "search") return null;
  return mergeSearchQuery(commandFromDraft(turn.draft), null);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "invalid-url";
  }
}

function describe(error: unknown): string {
  if (error instanceof WebError) return `${error.code}${error.status ? ` HTTP ${error.status}` : ""}`;
  return error instanceof Error ? error.name : "error";
}
