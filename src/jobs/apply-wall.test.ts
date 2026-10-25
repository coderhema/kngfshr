import { describe, expect, it } from "vitest";

import { applyabilityBonus, applyWallFor, applyWallText, autoApplySite, wallKey, WALL_SUMMARY } from "./apply-wall.js";

describe("apply walls", () => {
  it("flags account-only sites from the URL before any fill", () => {
    expect(applyWallFor("https://kiongroup.wd3.myworkdayjobs.com/en-US/careers/job/123")).toEqual({ site: "Workday", kind: "account" });
    expect(applyWallFor("https://simon.wd1.myworkdayjobs.com/x")).toMatchObject({ site: "Workday" });
    expect(applyWallFor("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/jobsearch/job/1")).toMatchObject({ site: "Oracle" });
    expect(applyWallFor("https://kpmgireland.avature.net/careers/JobDetail/1")).toMatchObject({ site: "Avature" });
    expect(applyWallFor("https://uk.linkedin.com/jobs/view/analyst-123")).toMatchObject({ site: "LinkedIn" });
    expect(applyWallFor("https://boards.greenhouse.io/gitlab/jobs/1")).toBeNull();
    expect(applyWallFor("https://jobs.ashbyhq.com/netic/abc")).toBeNull();
    expect(applyWallFor("not a url")).toBeNull();
  });

  it("learns captcha walls per tenant on shared boards", () => {
    expect(wallKey("https://jobs.ashbyhq.com/Roadrunner/abc/application")).toBe("jobs.ashbyhq.com/roadrunner");
    expect(wallKey("https://www.example.com/jobs/1")).toBe("example.com");
    const learned = new Set(["jobs.ashbyhq.com/roadrunner"]);
    expect(applyWallFor("https://jobs.ashbyhq.com/roadrunner/xyz", learned)).toEqual({ site: "Ashby", kind: "captcha" });
    expect(applyWallFor("https://jobs.ashbyhq.com/netic/xyz", learned)).toBeNull();
    expect(WALL_SUMMARY.test("The form asked for a captcha.")).toBe(true);
    expect(WALL_SUMMARY.test("Apply button not found")).toBe(false);
  });

  it("ranks auto-applyable boards up and walled ones down", () => {
    expect(autoApplySite("https://apply.workable.com/kuda/j/1")).toBe("Workable");
    expect(applyabilityBonus("https://jobs.lever.co/spotify/1")).toBe(3);
    expect(applyabilityBonus("https://acme.wd5.myworkdayjobs.com/x")).toBe(-4);
    expect(applyabilityBonus("https://acme.example/jobs/1")).toBe(0);
  });

  it("tells the student upfront with the link and an offer, without claiming a submit", () => {
    const text = applyWallText({ site: "Workday", kind: "account" }, { title: "Analyst", company: "KION", url: "https://kiongroup.wd3.myworkdayjobs.com/x" });
    expect(text).toContain("🔒 *Analyst* at KION needs an account on Workday");
    expect(text).toContain("Nothing was submitted.");
    expect(text).toContain("https://kiongroup.wd3.myworkdayjobs.com/x");
    expect(text).toContain("*cover note*");
    expect(text).toContain("*prep answers*");
  });
});
