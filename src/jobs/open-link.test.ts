import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { configForTests } from "../config.js";
import { formatListingMessages } from "../messages.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { RateLimiter } from "../rate-limit.js";
import { RuleRanker } from "../rank/rule-ranker.js";
import { posting } from "../sources/posting.js";
import { Store } from "../store.js";
import type { Listing } from "../types.js";
import { linkedOpenings, probeApplyLink } from "./open-link.js";
import { emptyDraft } from "./search-draft.js";
import { META_CACHE_STALE_MS, useSlowBoardCache, writeSlowBoardJobs } from "./slow-board.js";
import { runStudentSearch } from "./student-search.js";

const NOW = 1_700_000_000_000;
const META_JOB = "https://www.metacareers.com/profile/job_details/1981788412485869";

afterEach(() => {
  useSlowBoardCache(null);
});

describe("probeApplyLink", () => {
  it("strips tracking params and keeps a 200 posting", async () => {
    const seen: string[] = [];
    const probe = await probeApplyLink(
      "https://www.apply.workable.com/j/nurse/?utm_source=wa&fbclid=abc&igshid=1&gclid=2#form",
      async (url, init) => {
        seen.push(`${init?.method ?? "GET"} ${String(url)}`);
        return new Response("Ward nurse. Open to students in Lagos.", { status: 200 });
      },
    );
    expect(probe).toEqual({ ok: true, url: "https://apply.workable.com/j/nurse", dead: false });
    expect(seen[0]).toBe("HEAD https://apply.workable.com/j/nurse");
    expect(seen.some((line) => line.startsWith("GET "))).toBe(true);
    expect(seen.join("\n")).not.toContain("utm_");
  });

  it("follows a redirect onto the employer posting and prefers that over LinkedIn", async () => {
    const probe = await probeApplyLink("https://www.linkedin.com/jobs/view/react-developer-123?utm_source=wa", async (url) => {
      const target = String(url);
      if (target.includes("linkedin.com")) {
        return new Response(null, { status: 302, headers: { location: "https://boards.greenhouse.io/acme/jobs/9?utm_source=li" } });
      }
      return new Response("Data intern. Open to students.", { status: 200 });
    });
    expect(probe).toEqual({ ok: true, url: "https://boards.greenhouse.io/acme/jobs/9", dead: false });
  });

  it("rejects 404, 410, a soft 404, and an index page", async () => {
    const missing = await probeApplyLink("https://jobs.example/missing-role", async () => new Response("gone", { status: 404 }));
    expect(missing).toEqual({ ok: false, url: "", dead: true });
    const gone = await probeApplyLink("https://jobs.example/gone-role", async () => new Response("gone", { status: 410 }));
    expect(gone).toEqual({ ok: false, url: "", dead: true });
    const soft = await probeApplyLink("https://jobs.example/closed-role", async () =>
      new Response("<title>Ward nurse</title><p>This job is no longer available.</p>", { status: 200 }),
    );
    expect(soft).toEqual({ ok: false, url: "", dead: true });
    let called = 0;
    const index = await probeApplyLink("https://acme.example/careers/search", async () => {
      called += 1;
      return new Response("ok", { status: 200 });
    });
    expect(index).toEqual({ ok: false, url: "", dead: true });
    expect(called).toBe(0);
    const home = await probeApplyLink("https://acme.example/home", async () => new Response("ok", { status: 200 }));
    expect(home.dead).toBe(true);
    expect(home.ok).toBe(false);
  });

  it("uses a short GET when HEAD is not allowed", async () => {
    const methods: string[] = [];
    const probe = await probeApplyLink("https://jobs.example/nurse-role", async (_url, init) => {
      const method = init?.method ?? "GET";
      methods.push(method);
      if (method === "HEAD") return new Response(null, { status: 405 });
      return new Response("Ward nurse for students in Lagos.", { status: 200 });
    });
    expect(methods).toEqual(["HEAD", "GET"]);
    expect(probe.ok).toBe(true);
    expect(probe.url).toBe("https://jobs.example/nurse-role");
  });

  it("follows a www redirect and stores the final HTTP 200", async () => {
    const cases = [
      "https://www.google.com/about/careers/applications/jobs/results/80291213365650118-software-engineer",
      "https://www.ycombinator.com/companies/infinity/jobs/OFwxm4z-software-engineer-backend",
      "https://www.ycombinator.com/companies/raven/jobs/abc123-software-engineer",
    ];
    for (const finalUrl of cases) {
      const bare = finalUrl.replace("://www.", "://");
      const seen: string[] = [];
      const probe = await probeApplyLink(finalUrl, async (url, init) => {
        const target = String(url);
        seen.push(`${init?.method ?? "GET"} ${target}`);
        if (target.startsWith(bare)) {
          return new Response(null, { status: 301, headers: { location: finalUrl } });
        }
        return new Response("Software Engineer. Open role.", { status: 200 });
      });
      expect(probe).toEqual({ ok: true, url: finalUrl, dead: false });
      expect(seen.filter((line) => line.includes(bare)).length).toBeLessThan(4);
      expect(seen.some((line) => line.startsWith("GET ") && line.includes(finalUrl))).toBe(true);
    }
  });

  it("does not call a transport error dead", async () => {
    const probe = await probeApplyLink("https://jobs.example/nurse-role", async () => {
      throw new Error("timeout");
    });
    expect(probe).toEqual({ ok: false, url: "", dead: false });
  });

  it("trusts a fresh Meta cache job when a direct request returns HTTP 400", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    writeSlowBoardJobs(file, [{ title: "Software Engineer, Product", url: META_JOB, location: "London, UK", fetchedAt: NOW }]);
    useSlowBoardCache(file);
    let called = 0;
    const probe = await probeApplyLink(META_JOB, async () => {
      called += 1;
      return new Response("blocked", { status: 400 });
    }, { now: NOW });
    expect(called).toBe(0);
    expect(probe).toEqual({
      ok: true,
      url: "https://metacareers.com/profile/job_details/1981788412485869",
      dead: false,
    });
  });

  it("does not trust a stale Meta cache URL, and a bare HTTP 400 is not a dead link", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    writeSlowBoardJobs(file, [{
      title: "Software Engineer, Product",
      url: META_JOB,
      location: "London, UK",
      fetchedAt: NOW - META_CACHE_STALE_MS - 1,
    }]);
    useSlowBoardCache(file);
    const stale = await probeApplyLink(META_JOB, async () => new Response("blocked", { status: 400 }), { now: NOW });
    expect(stale).toEqual({ ok: false, url: "", dead: false });
    useSlowBoardCache(null);
    const missing = await probeApplyLink(
      "https://www.metacareers.com/profile/job_details/893276690137821",
      async () => new Response("blocked", { status: 400 }),
      { now: NOW },
    );
    expect(missing).toEqual({ ok: false, url: "", dead: false });
  });

  it("validates a blocked Meta host with TinyFish Fetch", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    writeSlowBoardJobs(file, []);
    useSlowBoardCache(file);
    let direct = 0;
    const live = await probeApplyLink(META_JOB, async () => {
      direct += 1;
      return new Response("blocked", { status: 400 });
    }, {
      now: NOW,
      fetchPage: async () => "<html><title>Software Engineer, Product</title><p>Apply</p></html>",
    });
    expect(direct).toBe(0);
    expect(live.ok).toBe(true);
    expect(live.dead).toBe(false);
    expect(live.url).toContain("/job_details/1981788412485869");
    const closed = await probeApplyLink(META_JOB, async () => new Response("blocked", { status: 400 }), {
      now: NOW,
      fetchPage: async () => "This job is no longer available.",
    });
    expect(closed).toEqual({ ok: false, url: "", dead: true });
  });

  it("still rejects HTTP 400 on a host that does not block bots", async () => {
    let fetched = 0;
    const probe = await probeApplyLink("https://boards.greenhouse.io/acme/jobs/9", async () => new Response("no", { status: 400 }), {
      fetchPage: async () => {
        fetched += 1;
        return "Software Engineer. Apply.";
      },
    });
    expect(fetched).toBe(0);
    expect(probe).toEqual({ ok: false, url: "", dead: false });
  });
});

describe("kept links", () => {
  it("drops a 404 and keeps the posting that returns HTTP 200", async () => {
    const store = Store.open(":memory:");
    const live = row("live", "Stripe", "https://stripe.com/careers/listing/senior-software-engineer/8175099");
    const missing = row("missing", "Stripe", "https://stripe.com/careers/listing/missing-role/404");
    store.upsertCatalog([live, missing]);
    const kept = await linkedOpenings({
      hits: [live, missing].map((listing) => ({ listing, score: 1, eligible: true, reasons: [], band: "recommend" })),
      store,
      now: NOW,
      fetchImpl: async (url) => {
        if (String(url).includes("/missing-role/")) return new Response("missing", { status: 404 });
        return new Response("Senior software engineer. Open role.", { status: 200 });
      },
    });
    expect(kept.map((hit) => hit.listing.url)).toEqual(["https://stripe.com/careers/listing/senior-software-engineer/8175099"]);
    expect(store.listRankableCatalog(NOW).map((item) => item.externalId)).toEqual(["live"]);
    store.close();
  });

  it("keeps a fresh Meta cache link when the direct probe is HTTP 400", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kngfshr-meta-")), "slow-boards.json");
    writeSlowBoardJobs(file, [{ title: "Software Engineer, Product", url: META_JOB, location: "London, UK", fetchedAt: NOW }]);
    useSlowBoardCache(file);
    const store = Store.open(":memory:");
    const listing = row("meta", "Meta", META_JOB);
    store.upsertCatalog([listing]);
    const kept = await linkedOpenings({
      hits: [{ listing, score: 1, eligible: true, reasons: [], band: "recommend" }],
      store,
      now: NOW,
      fetchImpl: async () => new Response("blocked", { status: 400 }),
    });
    expect(kept.map((hit) => hit.listing.url)).toEqual(["https://metacareers.com/profile/job_details/1981788412485869"]);
    expect(store.listRankableCatalog(NOW).map((item) => item.externalId)).toEqual(["meta"]);
    store.close();
  });
});

describe("WhatsApp results links", () => {
  it("lists only a working direct link and deactivates the dead rows", async () => {
    const store = Store.open(":memory:");
    store.upsertCatalog([
      row("kuda", "Kuda", "https://www.apply.workable.com/j/nurse?utm_source=wa&fbclid=abc"),
      row("missing", "Missing Hospital", "https://jobs.example/missing-role"),
      row("closed", "Closed Clinic", "https://jobs.example/closed-role"),
      row("index", "Index Board", "https://acme.example/careers/search"),
      row("down", "Down Hospital", "https://jobs.example/down-role"),
    ]);
    const outcome = await runStudentSearch({
      store,
      ranker: new RuleRanker(),
      tinyfish: null,
      limiter: new RateLimiter(),
      config: configForTests(),
      userJid: "student@s.whatsapp.net",
      draft: { ...emptyDraft(NOW), role: "nurse", location: "Lagos" },
      now: NOW,
      fetchImpl: async (url) => {
        const target = String(url);
        if (target.includes("/missing-role")) return new Response("nope", { status: 404 });
        if (target.includes("/closed-role")) return new Response("This position has been filled.", { status: 200 });
        if (target.includes("/down-role")) throw new Error("timeout");
        return new Response("Ward nurse. Open to students in Lagos.", { status: 200 });
      },
    });
    expect(outcome.kind).toBe("found");
    if (outcome.kind !== "found") throw new Error("expected a list");
    const page = outcome.pages.join("\n");
    expect(page).toContain("https://apply.workable.com/j/nurse");
    expect(page).not.toContain("utm_");
    expect(page).not.toContain("fbclid");
    expect(page).not.toContain("missing-role");
    expect(page).not.toContain("closed-role");
    expect(page).not.toContain("careers/search");
    expect(page).not.toContain("down-role");
    const active = store.listRankableCatalog(NOW).map((item) => item.url);
    expect(active).toContain("https://jobs.example/down-role");
    expect(active).not.toContain("https://jobs.example/missing-role");
    expect(active).not.toContain("https://jobs.example/closed-role");
    store.close();
  });

  it("omits an opening that has no posting link", () => {
    const pages = formatListingMessages([
      sample(1, "https://www.jobs.example/nurse-role?utm_medium=share&fbclid=1"),
      sample(2, "https://jobs.example/careers"),
      sample(3, ""),
    ]);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain("https://jobs.example/nurse-role");
    expect(pages[0]).not.toContain("utm_");
    expect(pages[0]).not.toContain("careers");
    expect(pages[0]).not.toContain("Role 3");
  });
});

function row(id: string, organisation: string, url: string) {
  return toCatalogListing(
    posting({
      sourceId: "workable:kuda",
      externalId: id,
      title: "Ward nurse",
      organisation,
      url,
      locationText: "Lagos, Nigeria",
      description: "Entry-level ward nurse. Bachelor degree.",
      department: "Health",
      educationText: "BSc",
    }),
    NOW,
  );
}

function sample(rank: number, url: string): Listing {
  return {
    id: `id-${rank}`,
    searchId: "search",
    rank,
    title: `Role ${rank}`,
    siteName: "Kuda",
    url,
    snippet: "",
    place: "Lagos",
    deadline: "",
    postedAt: null,
    commitment: "",
    workplace: "",
    summary: "",
  };
}
