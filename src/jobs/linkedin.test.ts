import { describe, expect, it } from "vitest";

import {
  LINKEDIN_GUEST_HEADERS,
  LinkedInGuest,
  linkedInSearchUrl,
  parseLinkedInGuestHtml,
} from "./linkedin.js";

const NOW = Date.UTC(2026, 9, 15);

const FIXTURE = `
<ul>
<li>
  <a href="https://www.linkedin.com/jobs/view/382910?refId=abc&amp;trackingId=1">
    <h3 class="base-search-card__title">Summer Analyst Internship</h3>
    <h4 class="base-search-card__subtitle">Bloomberg</h4>
    <span class="job-search-card__location">London, United Kingdom</span>
    <time datetime="2026-09-02">Sep 2, 2026</time>
  </a>
</li>
<li>
  <a href="https://www.linkedin.com/jobs/international-internship-jobs">
    <h3>15000+ International Internship jobs</h3>
    <h4>LinkedIn</h4>
    <span class="job-search-card__location">Remote</span>
  </a>
</li>
<li>
  <a href="https://uk.linkedin.com/jobs/view/99001">
    <h3>Markets Internship</h3>
    <h4>Bloomberg L.P.</h4>
    <span class="job-search-card__location">Remote</span>
    <time datetime="2026-07-01">Jul 1, 2026</time>
  </a>
</li>
</ul>
`;

describe("LinkedIn guest search", () => {
  it("builds a public recency search and never sends a cookie", () => {
    const placed = linkedInSearchUrl({
      keywords: "Bloomberg internship",
      location: "United Kingdom",
      now: NOW,
    });
    expect(placed).toContain("https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?");
    expect(placed).toContain("sortBy=DD");
    expect(placed).toContain("f_TPR=r2592000");
    expect(placed).not.toContain("f_E=");
    const intern = linkedInSearchUrl({ keywords: "software engineer internship", location: "", now: NOW, internship: true });
    expect(intern).toContain("f_E=1");
    expect(intern).toContain("f_TPR=r2592000");
    expect(placed).toContain("location=United+Kingdom");
    const open = linkedInSearchUrl({ keywords: "Bloomberg internship", location: "", now: NOW });
    expect(open).not.toContain("location=");
    expect(Object.keys(LINKEDIN_GUEST_HEADERS)).not.toContain("Cookie");
    expect(LINKEDIN_GUEST_HEADERS.Accept).toBe("text/html");
  });

  it("keeps individual job cards and drops keyword landing pages", () => {
    const cards = parseLinkedInGuestHtml(FIXTURE, NOW);
    expect(cards.map((card) => card.url)).toEqual([
      "https://www.linkedin.com/jobs/view/382910",
      "https://uk.linkedin.com/jobs/view/99001",
    ]);
    expect(cards[0]).toMatchObject({
      title: "Summer Analyst Internship",
      company: "Bloomberg",
      location: "London, United Kingdom",
      remote: false,
      postedAt: Date.parse("2026-09-02"),
    });
    expect(cards[1]?.remote).toBe(true);
  });

  it("caches a search, spaces requests, and returns nothing when LinkedIn blocks", async () => {
    let fetches = 0;
    const guest = new LinkedInGuest({
      now: () => NOW,
      sleep: async () => undefined,
      fetchImpl: async (_url, init) => {
        fetches += 1;
        const headers = new Headers(init?.headers);
        expect(headers.get("cookie")).toBeNull();
        return new Response(FIXTURE, { status: 200, headers: { "content-type": "text/html" } });
      },
    });
    const first = await guest.search({ keywords: "Bloomberg internship", location: "United Kingdom", now: NOW });
    const second = await guest.search({ keywords: "Bloomberg internship", location: "United Kingdom", now: NOW });
    expect(fetches).toBe(1);
    expect(second).toEqual(first);
    expect(first[0]?.url).toBe("https://www.linkedin.com/jobs/view/382910");
    expect(first[0]?.siteName).toBe("Bloomberg");
    expect(first.some((hit) => hit.url.includes("international-internship-jobs"))).toBe(false);

    const blocked = new LinkedInGuest({
      now: () => NOW,
      sleep: async () => undefined,
      fetchImpl: async () => new Response("blocked", { status: 999 }),
    });
    expect(await blocked.search({ keywords: "Bloomberg internship", location: "", now: NOW })).toEqual([]);
  });
});
