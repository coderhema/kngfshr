import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { fetchKnownBoard } from "./ats-live.js";
import { curatedBoard } from "./board-resolve.js";
import type { OpportunityQuery } from "../opportunities/types.js";
import { isJobPosting } from "./search.js";
import {
  freshSlowBoardJobs,
  META_AGENT_TIMEOUT_MS,
  META_CACHE_INTERVAL_MS,
  META_CACHE_ROLES,
  META_CACHE_STALE_MS,
  META_LINKEDIN_COMPANY_ID,
  metaCacheFile,
  readSlowBoardJobs,
  metaCacheRoles,
  refreshMetaCache,
  slowBoardCachePath,
  startMetaCacheRefresh,
  useSlowBoardCache,
  writeSlowBoardJobs,
  type SlowBoardJob,
} from "./slow-board.js";

const LONDON = "https://www.metacareers.com/profile/job_details/1981788412485869";
const NEW_YORK = "https://www.metacareers.com/profile/job_details/893276690137821";
const INTERN = "https://www.metacareers.com/profile/job_details/1810961883657738";
const DESIGN = "https://www.metacareers.com/profile/job_details/2148057996116046";

const GUEST = `
<ul>
<li>
  <a href="https://www.linkedin.com/jobs/view/1111111">
    <h3>Software Engineer, Product</h3>
    <h4>Meta</h4>
    <span class="job-search-card__location">London, United Kingdom</span>
  </a>
  <a href="${LONDON}">Apply</a>
</li>
<li>
  <a href="https://www.linkedin.com/jobs/view/2222222">
    <h3>Software Engineer, Infrastructure</h3>
    <h4>Meta</h4>
    <span class="job-search-card__location">New York, NY</span>
  </a>
  <a href="${NEW_YORK}">Apply</a>
</li>
<li>
  <a href="https://www.linkedin.com/jobs/view/3333333">
    <h3>Software Engineer</h3>
    <h4>Google</h4>
    <span class="job-search-card__location">London, United Kingdom</span>
  </a>
  <a href="https://www.metacareers.com/profile/job_details/1">Apply</a>
</li>
</ul>
`;

afterEach(() => {
  useSlowBoardCache(null);
});

describe("Meta slow-board cache", () => {
  it("refreshes common roles into the data dir and drops a stale entry", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    expect(metaCacheFile("")).toBe(join("data", "slow-boards.json"));
    expect(META_AGENT_TIMEOUT_MS).toBe(120_000);
    expect(META_CACHE_INTERVAL_MS).toBe(6 * 60 * 60 * 1000);
    expect(META_LINKEDIN_COMPANY_ID).toBe("10667");
    const now = Date.now();
    const seen: string[] = [];
    const lines: string[] = [];
    const saved = await refreshMetaCache({
      file,
      now,
      log: { info: (message) => lines.push(message) },
      scrape: async (url) => {
        seen.push(url);
        if (url.includes("q=design")) return "not-json";
        return JSON.stringify({
          jobs: [
            { title: "Software Engineer, Product", url: LONDON, location: "London, UK" },
            { title: "Meta Careers", url: NEW_YORK, location: "New York, NY" },
            { title: "Product Designer", url: "https://example.com/not-meta", location: "London" },
          ],
        });
      },
    });
    expect(seen[0]).toBe("https://www.metacareers.com/jobs?q=software%20engineer");
    expect(seen.some((url) => url.includes("+"))).toBe(false);
    expect(seen.map((url) => new URL(url).searchParams.get("q"))).toEqual([...META_CACHE_ROLES]);
    expect(lines).toEqual([
      "Meta cache role=software engineer rows=1",
      "Meta cache role=intern rows=1",
      "Meta cache role=data rows=1",
      "Meta cache role=product rows=1",
      "Meta cache role=design rows=0",
      "Meta cache role=research rows=1",
    ]);
    expect(saved).toBe(1);
    const jobs = readSlowBoardJobs(file);
    expect(jobs).toEqual([{ title: "Software Engineer, Product", url: LONDON, location: "London, UK", fetchedAt: now }]);
    const raw = JSON.parse(readFileSync(file, "utf8")) as { meta: Array<Record<string, unknown>> };
    expect(Object.keys(raw.meta[0] ?? {}).sort()).toEqual(["fetchedAt", "location", "title", "url"]);
    expect(freshSlowBoardJobs(jobs, now + META_CACHE_STALE_MS)).toEqual(jobs);
    expect(freshSlowBoardJobs(jobs, now + META_CACHE_STALE_MS + 1)).toEqual([]);

    const missed: string[] = [];
    const kept = await refreshMetaCache({
      file,
      now,
      timeoutMs: 20,
      log: { info: (message) => missed.push(message) },
      scrape: async (url) => {
        if (url.includes("q=software%20engineer")) return new Promise(() => undefined);
        throw new Error("blocked");
      },
    });
    expect(kept).toBe(1);
    expect(readSlowBoardJobs(file)).toEqual(jobs);
    expect(missed).toEqual(META_CACHE_ROLES.map((role) => `Meta cache role=${role} rows=0`));
  });

  it("refreshes one role from roles, ROLES, or --role", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    const seen: string[] = [];
    const lines: string[] = [];
    await refreshMetaCache({
      file,
      now: Date.now(),
      roles: ["software engineer"],
      log: { info: (message) => lines.push(message) },
      scrape: async (url) => {
        seen.push(url);
        return JSON.stringify({ jobs: [] });
      },
    });
    expect(seen).toEqual(["https://www.metacareers.com/jobs?q=software%20engineer"]);
    expect(lines).toEqual(["Meta cache role=software engineer rows=0"]);
    expect(metaCacheRoles({ env: { ROLES: "intern, data" }, argv: ["node", "bot"] })).toEqual(["intern", "data"]);
    expect(metaCacheRoles({ argv: ["node", "bot", "--role", "product"] })).toEqual(["product"]);
    expect(metaCacheRoles({ argv: ["node", "bot", "--role=design"] })).toEqual(["design"]);
    expect(metaCacheRoles({ env: { ROLES: "intern" }, argv: ["node", "bot", "--role", "research"] })).toEqual(["research"]);
    expect(metaCacheRoles({ roles: ["software engineer"], env: { ROLES: "intern" }, argv: ["node", "--role", "data"] })).toEqual([
      "software engineer",
    ]);
    expect(metaCacheRoles({ env: {}, argv: ["node", "bot"] })).toEqual([...META_CACHE_ROLES]);
  });

  it("runs at startup and every 6 hours", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    const scheduled: number[] = [];
    const lines: string[] = [];
    let calls = 0;
    const refresh = startMetaCacheRefresh({
      file,
      intervalMs: META_CACHE_INTERVAL_MS,
      log: {
        info: (message) => lines.push(message),
        warn: (message) => lines.push(message),
      },
      scrape: async () => {
        calls += 1;
        return JSON.stringify({ jobs: [] });
      },
      schedule(ms) {
        scheduled.push(ms);
        return { stop: () => scheduled.push(-1) };
      },
    });
    await refresh.started;
    expect(calls).toBe(META_CACHE_ROLES.length);
    expect(lines).toContain("Meta cache role=software engineer rows=0");
    expect(lines).toContain("Meta cache role=research rows=0");
    expect(lines).toContain("Meta job cache refreshes every 6 hours.");
    expect(scheduled).toEqual([META_CACHE_INTERVAL_MS]);
    refresh.stop();
    expect(scheduled).toEqual([META_CACHE_INTERVAL_MS, -1]);
    expect(slowBoardCachePath()).toBe(file);
  });

  it("reads a fresh cache without calling the agent, and uses LinkedIn while the cache is cold", async () => {
    const meta = curatedBoard("Meta");
    if (!meta) throw new Error("missing Meta");
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    const now = Date.now();
    const jobs: SlowBoardJob[] = [
      { title: "Software Engineer, Product", url: LONDON, location: "London, UK", fetchedAt: now },
      { title: "Software Engineer, Infrastructure", url: NEW_YORK, location: "New York, NY", fetchedAt: now },
      { title: "Product Designer", url: DESIGN, location: "London, UK", fetchedAt: now },
      { title: "Software Engineer, Intern", url: INTERN, location: "London, UK", fetchedAt: now - META_CACHE_STALE_MS - 1 },
    ];
    writeSlowBoardJobs(file, jobs);
    useSlowBoardCache(file);
    const cached = await fetchKnownBoard(meta, async () => {
      throw new Error("a fresh cache does not fetch");
    }, londonQuery(), {
      async fetchPage() {
        throw new Error("a fresh cache does not fetch a page");
      },
      async scrapeMetaJobs() {
        throw new Error("a live search must not call the Meta agent");
      },
    });
    expect(cached.map((hit) => hit.url)).toEqual([LONDON]);
    expect(cached[0]?.snippet).toBe("London, UK");
    expect(isJobPosting(cached[0] ?? { url: "", title: "" })).toBe(true);

    const stale = jobs[3];
    if (!stale) throw new Error("missing stale job");
    writeSlowBoardJobs(file, [stale]);
    const urls: string[] = [];
    const linked = await fetchKnownBoard(meta, async (url, init) => {
      const target = String(url);
      urls.push(target);
      expect(new Headers(init?.headers).get("cookie")).toBeNull();
      return new Response(GUEST, { status: 200, headers: { "content-type": "text/html" } });
    }, londonQuery(), {
      async fetchPage() {
        throw new Error("a cold cache does not open a browser");
      },
      async scrapeMetaJobs() {
        throw new Error("a live search must not call the Meta agent");
      },
    });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("f_C=10667");
    expect(urls[0]).toContain("keywords=software+engineer");
    expect(urls[0]).toContain("location=London");
    expect(linked.map((hit) => hit.url)).toEqual([LONDON]);
    expect(linked.some((hit) => hit.url.includes("linkedin.com"))).toBe(false);
  });

  it("follows a Meta guest card to a metacareers apply link and drops other hosts", async () => {
    const meta = curatedBoard("Meta");
    if (!meta) throw new Error("missing Meta");
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    useSlowBoardCache(file);
    const card = `
<li>
  <a href="https://www.linkedin.com/jobs/view/4444444">
    <h3>Software Engineer, Product</h3>
    <h4>Meta</h4>
    <span class="job-search-card__location">London, United Kingdom</span>
  </a>
</li>
<li>
  <a href="https://www.linkedin.com/jobs/view/5555555">
    <h3>Software Engineer</h3>
    <h4>Meta</h4>
    <span class="job-search-card__location">London, United Kingdom</span>
  </a>
</li>`;
    const hits = await fetchKnownBoard(meta, async (url) => {
      const target = String(url);
      if (target.includes("/seeMoreJobPostings/")) return new Response(`<ul>${card}</ul>`, { status: 200 });
      if (target.endsWith("/4444444")) {
        return new Response(`{"companyApplyUrl":"${LONDON}"}`, { status: 200 });
      }
      return new Response(`{"companyApplyUrl":"https://boards.greenhouse.io/acme/jobs/9"}`, { status: 200 });
    }, londonQuery());
    expect(hits.map((hit) => hit.url)).toEqual(["https://metacareers.com/profile/job_details/1981788412485869"]);
    expect(isJobPosting(hits[0] ?? { url: "", title: "" })).toBe(true);
  });

  it("tries the company name when the company id search has no metacareers link", async () => {
    const meta = curatedBoard("Meta");
    if (!meta) throw new Error("missing Meta");
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    useSlowBoardCache(file);
    const urls: string[] = [];
    const hits = await fetchKnownBoard(meta, async (url) => {
      const target = String(url);
      urls.push(target);
      if (target.includes("f_C=10667")) return new Response("<ul></ul>", { status: 200 });
      return new Response(GUEST, { status: 200 });
    }, londonQuery());
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("keywords=software+engineer");
    expect(urls[0]).toContain("f_C=10667");
    expect(urls[1]).toContain("keywords=Meta+software+engineer");
    expect(urls[1]).not.toContain("f_C=");
    expect(hits.map((hit) => hit.url)).toEqual([LONDON]);
    expect(hits.some((hit) => hit.url.includes("linkedin.com"))).toBe(false);
  });
});

function londonQuery(): OpportunityQuery {
  return {
    role: "software engineer",
    location: "London",
    type: null,
    country: null,
    level: null,
    remoteOnly: false,
    company: "Meta",
    programme: null,
    stage: null,
  };
}
