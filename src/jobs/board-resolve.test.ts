import { describe, expect, it } from "vitest";

import { BOARD_ROWS } from "./board-catalog.js";
import { clearBoardCache, curatedBoard, detectBoard, learnBoards, lookupBoard } from "./board-resolve.js";
import { officialSearchHosts } from "./employers.js";

describe("board catalog", () => {
  it("covers the employers the live eval asked for", () => {
    expect(BOARD_ROWS.length).toBeGreaterThanOrEqual(300);
    expect(curatedBoard("Stripe")).toMatchObject({ kind: "greenhouse", slug: "stripe" });
    expect(curatedBoard("Meta")?.host).toBe("metacareers.com");
    expect(curatedBoard("Google")?.endpoint).toContain("/about/careers/applications/jobs/results");
    expect(curatedBoard("JPMorgan")).toMatchObject({ kind: "oracle", host: "jpmc.fa.oraclecloud.com", site: "CX_1001" });
    expect(curatedBoard("Shell")).toMatchObject({ kind: "workday", host: "shell.wd3.myworkdayjobs.com", site: "ShellCareers" });
    expect(curatedBoard("Flutterwave")).toMatchObject({
      kind: "custom",
      slug: "flutterwavego",
      endpoint: "https://flutterwavego.bamboohr.com/careers/list",
    });
    expect(curatedBoard("Meta")?.endpoint).toContain("metacareers.com/jobsearch");
    expect(curatedBoard("Deloitte")?.host).toContain("deloitte.com");
    expect(officialSearchHosts("Meta")).toContain("metacareers.com");
    expect(officialSearchHosts("Google")).toContain("careers.google.com");
  });
});

describe("ATS detection", () => {
  it("reads the board from the URL", () => {
    expect(detectBoard("https://boards.greenhouse.io/stripe/jobs/8130867")).toMatchObject({ kind: "greenhouse", slug: "stripe" });
    expect(detectBoard("https://jobs.lever.co/spotify/abc")).toMatchObject({ kind: "lever", slug: "spotify" });
    expect(detectBoard("https://jobs.ashbyhq.com/openai/role")).toMatchObject({ kind: "ashby", slug: "openai" });
    expect(detectBoard("https://jobs.smartrecruiters.com/Visa/123")).toMatchObject({ kind: "smartrecruiters", slug: "Visa" });
    expect(detectBoard("https://shell.wd3.myworkdayjobs.com/en-US/Shell/job/London/Engineer_R1")).toMatchObject({
      kind: "workday",
      slug: "shell",
      site: "Shell",
    });
    expect(detectBoard("https://bloomberg.avature.net/careers/SearchJobs")).toMatchObject({ kind: "avature" });
    expect(detectBoard("https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/99")).toMatchObject({
      kind: "oracle",
      slug: "jpmc",
      site: "CX_1001",
    });
    expect(detectBoard("https://acme.eightfold.ai/api/apply/v2/jobs")).toMatchObject({ kind: "eightfold" });
    expect(detectBoard("https://acme.icims.com/jobs/1/engineer")).toMatchObject({ kind: "icims", slug: "acme" });
    expect(detectBoard("https://www.linkedin.com/jobs/view/1")).toBeNull();
  });

  it("caches an ATS learned from search and does not replace a curated JSON board", () => {
    clearBoardCache();
    const learned = learnBoards("Acme Widgets", [{ url: "https://boards.greenhouse.io/acmewidgets/jobs/42" }]);
    expect(learned?.kind).toBe("greenhouse");
    expect(lookupBoard("Acme Widgets")?.slug).toBe("acmewidgets");
    learnBoards("Stripe", [{ url: "https://jobs.lever.co/notstripe/1" }]);
    expect(lookupBoard("Stripe")?.kind).toBe("greenhouse");
    clearBoardCache();
  });
});
