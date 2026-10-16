import { describe, expect, it } from "vitest";

import { chooseBoardOpening, publicBoardApplyUrl } from "./employer-board.js";

const FACTS = { title: "Software Engineer, Intern", company: "Stripe", location: "London, England, United Kingdom" };
const LONDON = "https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=8130867";
const SINGAPORE = "https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=2";

describe("public employer board", () => {
  it("keeps the one opening with the same title and city", () => {
    expect(
      chooseBoardOpening(FACTS, [
        { title: "Software Engineer, Intern", location: "London", url: LONDON },
        { title: "Software Engineer, Intern", location: "Singapore", url: SINGAPORE },
        { title: "Designer", location: "London", url: "https://example.com/other" },
      ]),
    ).toBe(LONDON);
    expect(
      chooseBoardOpening(FACTS, [
        { title: "Software Engineer, Intern", location: "London", url: LONDON },
        { title: "Software Engineer, Intern", location: "London, UK", url: SINGAPORE },
      ]),
    ).toBe("");
    expect(chooseBoardOpening({ ...FACTS, location: "" }, [{ title: "Software Engineer, Intern", location: "London", url: LONDON }])).toBe(LONDON);
  });

  it("reads a Greenhouse board and uses the hosted form when the company site is not the form", async () => {
    const fetched: string[] = [];
    const url = await publicBoardApplyUrl(FACTS, async (input) => {
      fetched.push(String(input));
      return new Response(
        JSON.stringify({
          jobs: [
            { id: 8130867, title: "Software Engineer, Intern", absolute_url: "https://stripe.com/jobs/search?gh_jid=8130867", location: { name: "London" } },
            { id: 2, title: "Software Engineer, Intern", absolute_url: "https://stripe.com/jobs/search?gh_jid=2", location: { name: "Singapore" } },
          ],
        }),
        { status: 200 },
      );
    });
    expect(url).toBe(LONDON);
    expect(fetched).toEqual(["https://boards-api.greenhouse.io/v1/boards/stripe/jobs"]);
  });
});
