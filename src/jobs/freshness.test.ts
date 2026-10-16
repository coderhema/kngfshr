import { describe, expect, it } from "vitest";

import { FRESH_WINDOW_MS, isRecentOpening } from "./freshness.js";

const NOW = Date.UTC(2026, 9, 15);

describe("isRecentOpening", () => {
  it("keeps an open ATS role with no date and drops a 2015 aggregator", () => {
    expect(
      isRecentOpening(
        { postedAt: null, url: "https://boards.greenhouse.io/stripe/jobs/1", sourceId: "tinyfish:live", deadlineAt: null, atsOpen: true },
        NOW,
      ),
    ).toBe(true);
    expect(
      isRecentOpening(
        { postedAt: null, url: "https://boards.greenhouse.io/stripe/jobs/1", sourceId: "greenhouse:stripe", deadlineAt: null },
        NOW,
      ),
    ).toBe(true);
    expect(
      isRecentOpening(
        {
          postedAt: Date.UTC(2015, 0, 1),
          url: "https://www.myjobmag.com/job/old",
          sourceId: "tinyfish:live",
          deadlineAt: null,
        },
        NOW,
      ),
    ).toBe(false);
    expect(
      isRecentOpening(
        { postedAt: NOW - 10 * 86_400_000, url: "https://www.linkedin.com/jobs/view/1", sourceId: "tinyfish:live", deadlineAt: null },
        NOW,
      ),
    ).toBe(true);
    expect(
      isRecentOpening(
        {
          postedAt: NOW - FRESH_WINDOW_MS - 86_400_000,
          url: "https://www.linkedin.com/jobs/view/2",
          sourceId: "tinyfish:live",
          deadlineAt: null,
        },
        NOW,
      ),
    ).toBe(false);
    expect(
      isRecentOpening(
        { postedAt: null, url: "https://www.linkedin.com/jobs/view/3", sourceId: "tinyfish:live", deadlineAt: null },
        NOW,
      ),
    ).toBe(false);
  });
});
