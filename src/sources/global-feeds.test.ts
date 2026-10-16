import { describe, expect, it } from "vitest";

import { isJobPosting } from "../jobs/search.js";
import { postingsFromRemoteOk, postingsFromRemotive } from "./ats.js";
import { linkedInCatalogSource, postingsFromLinkedInHtml } from "./linkedin.js";
import type { SourceSpec } from "./types.js";

const remotive = spec("remotive:remote", "remotive");
const remoteOk = spec("remoteok:remote", "remoteok");
const linkedin = spec("linkedin:internships", "linkedin");

describe("global feeds", () => {
  it("reads a Remotive job and a Remote OK job, and skips the legal banner", () => {
    const remote = postingsFromRemotive(remotive, {
      jobs: [
        {
          id: 1680495,
          url: "https://remotive.com/remote-jobs/marketing/remote-office-assistant-1680495",
          title: "Remote Office Assistant",
          company_name: "Coalition Technologies",
          candidate_required_location: "Worldwide",
          job_type: "full_time",
          publication_date: "2026-10-11T20:17:27",
          category: "Marketing",
        },
      ],
    });
    expect(remote?.[0]).toMatchObject({
      title: "Remote Office Assistant",
      organisation: "Coalition Technologies",
      url: "https://remotive.com/remote-jobs/marketing/remote-office-assistant-1680495",
      workplace: "remote",
    });
    expect(
      isJobPosting({
        url: remote?.[0]?.url ?? "",
        title: remote?.[0]?.title,
      }),
    ).toBe(true);

    const ok = postingsFromRemoteOk(remoteOk, [
      { legal: "Please link back." },
      {
        id: "1137512",
        position: "Customer Support Specialist",
        company: "Ultimate Marketing",
        url: "https://remoteok.com/remote-jobs/remote-customer-support-specialist-1137512",
        date: "2026-10-14T01:31:49+00:00",
        location: "",
      },
    ]);
    expect(ok).toHaveLength(1);
    expect(ok?.[0]).toMatchObject({
      title: "Customer Support Specialist",
      organisation: "Ultimate Marketing",
      workplace: "remote",
    });
    expect(isJobPosting({ url: ok?.[0]?.url ?? "", title: ok?.[0]?.title })).toBe(true);
  });

  it("keeps LinkedIn guest cards and does not fetch during tests", async () => {
    const html = `
      <li>
        <a href="https://www.linkedin.com/jobs/view/382910">
          <h3>Summer Analyst Internship</h3>
          <h4>Bloomberg</h4>
          <span class="job-search-card__location">London, United Kingdom</span>
          <time datetime="2026-09-02">Sep 2, 2026</time>
        </a>
      </li>`;
    const postings = postingsFromLinkedInHtml(linkedin, html, Date.UTC(2026, 9, 15));
    expect(postings[0]).toMatchObject({
      title: "Summer Analyst Internship",
      organisation: "Bloomberg",
      url: "https://www.linkedin.com/jobs/view/382910",
      locationText: "London, United Kingdom",
    });
    expect(isJobPosting({ url: postings[0]?.url ?? "", title: postings[0]?.title })).toBe(true);
    const collected = await linkedInCatalogSource(linkedin).collect({
      async getJson() {
        throw new Error("network");
      },
      async fetchPage() {
        throw new Error("network");
      },
      async searchWeb() {
        return [];
      },
    });
    expect(collected).toEqual({ complete: false, postings: [] });
  });
});

function spec(id: string, adapter: SourceSpec["adapter"]): SourceSpec {
  return {
    id,
    adapter,
    organisation: id,
    board: "",
    url: "",
    audienceHint: "general",
    query: "internship",
    country: "",
  };
}
