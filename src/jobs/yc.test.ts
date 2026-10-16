import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { classifyJobUrl } from "../pipeline/classify.js";
import { runJobPipeline } from "../pipeline/run.js";
import { normalizeSpec } from "../pipeline/normalize.js";
import { emptySpec } from "../pipeline/spec.js";
import { knownEmployerAt } from "./employers.js";
import { liveHitReason } from "./constraints.js";
import { isJobPosting } from "./search.js";
import { collectYcRoles, parseYcJobsHtml } from "./yc.js";
import { contactConfidence, redactEmails, splitYcSheet } from "./yc-sheet.js";

const YC_HTML = `<div data-page="{&quot;component&quot;:&quot;WaasShowJobsPage&quot;,&quot;props&quot;:{&quot;jobPostings&quot;:[{&quot;title&quot;:&quot;Software Engineer&quot;,&quot;url&quot;:&quot;/companies/clinikally/jobs/AbC123-software-engineer&quot;,&quot;applyUrl&quot;:&quot;https://account.ycombinator.com/authenticate?continue=https://www.ycombinator.com/companies/clinikally/jobs/AbC123-software-engineer&quot;,&quot;location&quot;:&quot;Gurugram, India&quot;,&quot;type&quot;:&quot;Full-time&quot;,&quot;companyName&quot;:&quot;Clinikally&quot;},{&quot;title&quot;:&quot;Account only&quot;,&quot;url&quot;:&quot;https://account.ycombinator.com/authenticate&quot;,&quot;location&quot;:&quot;Remote&quot;}]}}"></div>`;

const WAAS_HTML = `<div data-page="{&quot;component&quot;:&quot;CompanyV2Page&quot;,&quot;props&quot;:{&quot;company&quot;:{&quot;name&quot;:&quot;Clinikally&quot;,&quot;slug&quot;:&quot;clinikally&quot;,&quot;jobs&quot;:[{&quot;id&quot;:116605,&quot;title&quot;:&quot;Formulation Scientist&quot;,&quot;location&quot;:&quot;Gurugram&quot;,&quot;jobType&quot;:&quot;Full-time&quot;}]}}}"></div>`;

const SHEET = `Looking for work,,,,,,,,,,,
Company,Public contact email,Open roles / YC batch,Location / restrictions,Work setup,Roles / eligibility,Apply / careers link,Founder / company profile,Pay (see posting),Hiring checked,Hiring / contact sources,Contact provenance
Clinikally,person@clinikally.example,"YC S22 · 2 listed roles
Software Engineer ; Formulation Scientist","Gurugram, India",Remote option,Engineering,View role / apply,Arjun Soin · Founder,Salary not stated,2026-10-07,YC hiring page,"Public YC launch contact; hiring ownership unconfirmed
Email post: 2022-08-27"
Published Co,talent@published.example,"YC W22 · 1 listed roles
Backend Engineer",Bangalore,Remote option,Engineering,View role / apply,Founder Name · Founder,Salary not stated,2026-10-07,YC hiring page,Published company hiring mailbox
No Mail,,"YC S21 · 1 listed roles
Designer",London,On-site,Design,View role / apply,Founder · Founder,Salary not stated,2026-10-07,YC hiring page,No public mailbox
`;

describe("YC sheet", () => {
  it("keeps emails out of the public rows and marks confidence from provenance", () => {
    const split = splitYcSheet(SHEET);
    expect(split.publicRows.map((row) => row.name)).toEqual(["Clinikally", "Published Co", "No Mail"]);
    expect(JSON.stringify(split.publicRows)).not.toContain("@");
    expect(split.publicRows[0]?.sampleRoles).toEqual(["Software Engineer", "Formulation Scientist"]);
    expect(split.contacts.map((row) => row.confidence)).toEqual(["unconfirmed", "published"]);
    expect(split.contacts.some((row) => row.name === "No Mail")).toBe(false);
    expect(contactConfidence("a@b.co", "hiring ownership unconfirmed")).toBe("unconfirmed");
    expect(contactConfidence("", "Published company hiring mailbox")).toBe("none");
    expect(redactEmails("write talent@published.example today")).toBe("write [redacted] today");
  });

  it("commits a public catalog with no email addresses", () => {
    const file = join(dirname(fileURLToPath(import.meta.url)), "yc-public.json");
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("@");
    const rows = JSON.parse(text) as { name: string; slug: string }[];
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.some((row) => row.slug === "clinikally")).toBe(true);
    expect(text.toLowerCase()).not.toContain("textbackdoor");
  });
});

describe("YC jobs", () => {
  it("uses the public role URL and drops the account login link", () => {
    const roles = parseYcJobsHtml(YC_HTML);
    expect(roles.map((role) => role.url)).toEqual(["https://www.ycombinator.com/companies/clinikally/jobs/AbC123-software-engineer"]);
    expect(parseYcJobsHtml(WAAS_HTML).map((role) => role.url)).toEqual(["https://www.workatastartup.com/jobs/116605"]);
  });

  it("classifies a YC role, a YC board, and a Work at a Startup job", () => {
    expect(classifyJobUrl("https://www.ycombinator.com/companies/clinikally/jobs/AbC123-software-engineer")).toBe("posting");
    expect(classifyJobUrl("https://www.ycombinator.com/companies/clinikally/jobs")).toBe("board");
    expect(classifyJobUrl("https://www.workatastartup.com/jobs/116605")).toBe("posting");
    expect(classifyJobUrl("https://www.workatastartup.com/companies/clinikally")).toBe("board");
    expect(classifyJobUrl("https://account.ycombinator.com/authenticate")).toBe("discard");
  });

  it("keeps a live role that is on the page and does not invent the sheet's other titles", async () => {
    const hits = await collectYcRoles({
      company: "Clinikally",
      titles: ["Software Engineer"],
      now: Date.parse("2026-10-15T12:00:00Z"),
      fetchImpl: async (url) => new Response(String(url).includes("workatastartup") ? "" : YC_HTML),
    });
    expect(hits.map((hit) => hit.url)).toEqual(["https://www.ycombinator.com/companies/clinikally/jobs/AbC123-software-engineer"]);
    expect(hits[0]?.posted).toBe("2026-10-15T12:00:00.000Z");
    expect(hits[0]?.atsOpen).toBe(true);
    const spec = normalizeSpec({ ...emptySpec(), titles: ["Software Engineer"], company: "Clinikally" }, "Clinikally software engineer");
    const pipeline = await runJobPipeline(spec, {
      search: async () => [],
      fetchImpl: async () => new Response(YC_HTML),
      now: Date.parse("2026-10-15T12:00:00Z"),
    });
    expect(pipeline.listings.map((item) => item.posting.applyUrl)).toContain(
      "https://www.ycombinator.com/companies/clinikally/jobs/AbC123-software-engineer",
    );
    expect(pipeline.listings[0]?.posting.postedAt).toBe(Date.parse("2026-10-15T12:00:00Z"));
  });

  it("reads a live jobs page when the role text no longer says startup", async () => {
    const hits = await collectYcRoles({
      company: "",
      titles: ["software engineer"],
      startupOnly: true,
      now: Date.parse("2026-10-16T12:00:00Z"),
      fetchPage: async () => "<html>jobs</html>",
      fetchImpl: async (url) => new Response(String(url).includes("ycombinator.com/companies") ? YC_HTML : WAAS_HTML),
    });
    expect(hits.map((hit) => hit.url)).toContain("https://www.ycombinator.com/companies/clinikally/jobs/AbC123-software-engineer");
    expect(hits.some((hit) => hit.url.includes("?role="))).toBe(false);
  });

  it("reads a Work at a Startup job when the YC jobs page is empty", async () => {
    const hits = await collectYcRoles({
      company: "Clinikally",
      titles: ["Formulation Scientist"],
      startupOnly: true,
      now: Date.parse("2026-10-16T12:00:00Z"),
      fetchImpl: async (url) => new Response(String(url).includes("workatastartup.com") ? WAAS_HTML : ""),
    });
    expect(hits.map((hit) => hit.url)).toEqual(["https://www.workatastartup.com/jobs/116605"]);
  });

  it("uses catalog sample roles when the live jobs page is empty", async () => {
    const hits = await collectYcRoles({
      company: "",
      titles: ["yc startup software engineer"],
      now: Date.parse("2026-10-16T12:00:00Z"),
      fetchImpl: async () => new Response(""),
    });
    const engineer = hits.find((hit) => /software engineer/i.test(hit.title));
    expect(engineer?.url).toMatch(/ycombinator\.com\/companies\/[^/]+\/jobs\?role=/);
    expect(engineer && isJobPosting(engineer)).toBe(true);
    expect(
      engineer &&
        liveHitReason(engineer, {
          role: "yc startup software engineer",
          location: "",
          type: null,
          country: null,
          level: null,
          remoteOnly: false,
          company: "",
          programme: null,
        }),
    ).toBeNull();
    expect(JSON.stringify(hits)).not.toContain("@");
  });

  it("seeds a YC company without taking a curated name or an ordinary word", () => {
    expect(knownEmployerAt(["clinikally"], 0)?.label).toBe("Clinikally");
    expect(knownEmployerAt(["google"], 0)?.label).toBe("Google");
    expect(knownEmployerAt(["visa"], 0)).toBeNull();
    expect(knownEmployerAt(["target"], 0)).toBeNull();
  });
});
