import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { liveHitReason, parseSearchText, roleRelevance } from "./constraints.js";
import { fetchGoogle, fetchKnownBoard, fetchOracle, fetchRoleAcrossBoards, fetchWorkday, parseMetaJobs, titleMatches } from "./ats-live.js";
import { curatedBoard } from "./board-resolve.js";
import type { OpportunityQuery } from "../opportunities/types.js";
import { isJobPosting } from "./search.js";

describe("ATS readers", () => {
  it("posts the Workday CXS jobs API", async () => {
    const board = curatedBoard("Shell");
    if (!board) throw new Error("missing Shell");
    let seen = "";
    const hits = await fetchWorkday(board, "engineer", async (url, init) => {
      seen = `${init?.method ?? "GET"} ${String(url)} ${typeof init?.body === "string" ? init.body : ""}`;
      expect(new Headers(init?.headers).get("User-Agent")).toContain("Chrome/");
      return Response.json({
        jobPostings: [{ title: "Process Engineer", externalPath: "/job/London/Process-Engineer_R1", locationsText: "London" }],
      });
    });
    expect(seen).toContain("POST https://shell.wd3.myworkdayjobs.com/wday/cxs/shell/ShellCareers/jobs");
    expect(seen).toContain('"searchText":"engineer"');
    expect(hits[0]).toMatchObject({
      title: "Process Engineer",
      atsOpen: true,
      url: "https://shell.wd3.myworkdayjobs.com/ShellCareers/job/London/Process-Engineer_R1",
    });
    expect(parseSearchText("Shell engineer").company).toBe("Shell");
    expect(parseSearchText("Shell engineer").role.toLowerCase()).toContain("engineer");
  });

  it("reads Google and Oracle job JSON", async () => {
    const google = await fetchGoogle("https://careers.google.com/api/v3/search/", "software engineer", async () =>
      Response.json({ jobs: [{ id: "123", title: "Software Engineer", locations: [{ display: "London, UK" }] }] }),
    );
    expect(google[0]?.url).toBe("https://www.google.com/about/careers/applications/jobs/results/123");
    expect(google[0]?.atsOpen).toBe(true);
    expect(google[0]?.posted).toBeUndefined();
    const dated = await fetchGoogle("https://careers.google.com/api/v3/search/", "software engineer", async () =>
      Response.json({
        jobs: [{ id: "123", title: "Software Engineer", publish_date: "2026-09-12", locations: [{ display: "London, UK" }] }],
      }),
    );
    expect(dated[0]?.posted).toBe("2026-09-12");
    const board = curatedBoard("JPMorgan");
    if (!board) throw new Error("missing JPMorgan");
    const oracle = await fetchOracle(board, "data science", async (url) => {
      expect(String(url)).toContain("siteNumber=CX_1001");
      expect(String(url)).toContain("keyword=");
      return Response.json({ items: [{ requisitionList: [{ Title: "Data Science Intern", Id: "99", PrimaryLocation: "London" }] }] });
    });
    expect(oracle[0]?.title).toBe("Data Science Intern");
    expect(oracle[0]?.url).toContain("/sites/CX_1001/job/99");
  });

  it("fans out public boards and keeps title matches", async () => {
    expect(titleMatches("Software Engineer Intern", "software engineer internship")).toBe(true);
    expect(titleMatches("Customer Support", "software engineer internship")).toBe(false);
    expect(titleMatches("Data Scientist", "software engineer or data scientist")).toBe(true);
    expect(titleMatches("Software Engineer", "software engineer or data scientist")).toBe(true);
    expect(titleMatches("Nurse", "software engineer or data scientist")).toBe(false);
    const calls: string[] = [];
    const hits = await fetchRoleAcrossBoards({
      role: "software engineer internship",
      fetchImpl: async (url) => {
        calls.push(String(url));
        if (String(url).includes("/boards/stripe/")) {
          return Response.json({
            jobs: [
              { id: 1, title: "Software Engineer Intern", absolute_url: "https://boards.greenhouse.io/stripe/jobs/1", location: { name: "London" } },
              { id: 2, title: "Account Executive", absolute_url: "https://boards.greenhouse.io/stripe/jobs/2", location: { name: "London" } },
            ],
          });
        }
        return Response.json({ jobs: [] });
      },
    });
    expect(calls.length).toBeGreaterThan(10);
    expect(calls.length).toBeLessThanOrEqual(36);
    expect(hits.map((hit) => hit.title)).toEqual(["Software Engineer Intern"]);
    expect(hits[0]?.atsOpen).toBe(true);
  });

  it("filters Greenhouse titles before the per-board cap", async () => {
    const board = curatedBoard("Stripe");
    if (!board) throw new Error("missing Stripe");
    const jobs = Array.from({ length: 24 }, (_, index) => ({
      id: index + 1,
      title: `Account Executive ${index + 1}`,
      absolute_url: `https://boards.greenhouse.io/stripe/jobs/${index + 1}`,
      location: { name: "Remote" },
    }));
    jobs.push({
      id: 99,
      title: "Software Engineer",
      absolute_url: "https://boards.greenhouse.io/stripe/jobs/99",
      location: { name: "London" },
    });
    const hits = await fetchKnownBoard(board, async () => Response.json({ jobs }), ask("software engineer", "Stripe"));
    expect(hits.map((hit) => hit.title)).toEqual(["Software Engineer"]);
  });

  it("keeps JPMorgan internships that are not in the first Oracle page of titles", async () => {
    const board = curatedBoard("JPMorgan");
    if (!board) throw new Error("missing JPMorgan");
    const requisitionList = Array.from({ length: 22 }, (_, index) => ({
      Title: "Data Scientist",
      Id: String(index + 1),
      PrimaryLocation: "London",
      ShortDescriptionStr: "Build production models for the trading desk.",
    }));
    requisitionList.push({
      Title: "2027 Data & AI - Summer Internship",
      Id: "900",
      PrimaryLocation: "London",
      ShortDescriptionStr: "Summer internship at the intersection of data science and industry expertise.",
    });
    requisitionList.push({
      Title: "Data Science Intern",
      Id: "901",
      PrimaryLocation: "London",
      ShortDescriptionStr: "Data science internship.",
    });
    let seen = "";
    const query = ask("data scientist", "JPMorgan", "internship");
    const hits = await fetchOracle(board, "data scientist", async (url) => {
      seen = String(url);
      return Response.json({ items: [{ requisitionList }] });
    }, { internship: true });
    expect(seen).toContain("limit=40");
    expect(seen).toContain("data%20science%20internship");
    expect(hits.map((hit) => hit.title)).toEqual(["2027 Data & AI - Summer Internship", "Data Science Intern"]);
    expect(roleRelevance("2027 Data & AI - Summer Internship", "Summer internship at the intersection of data science", "data scientist")).toBe(2);
    expect(roleRelevance("Operations Summer Internship", "Join the operations team", "data scientist")).toBe(0);
    expect(hits.every((hit) => liveHitReason(hit, query) === null)).toBe(true);
    expect(hits.every((hit) => isJobPosting(hit))).toBe(true);
    expect(liveHitReason({ title: "Data Scientist", snippet: "London Build production models", siteName: "JPMorgan" }, query)).toBe("stage");
  });

  it("reads the next Oracle page when the first page is only full-time roles", async () => {
    const board = curatedBoard("JPMorgan");
    if (!board) throw new Error("missing JPMorgan");
    const calls: string[] = [];
    const hits = await fetchOracle(board, "data scientist", async (url) => {
      calls.push(String(url));
      if (!String(url).includes("offset=")) {
        return Response.json({
          items: [{
            TotalJobsCount: 80,
            requisitionList: [{ Title: "Data Scientist Senior Associate", Id: "1", PrimaryLocation: "London", ShortDescriptionStr: "Build production models." }],
          }],
        });
      }
      return Response.json({
        items: [{
          TotalJobsCount: 80,
          requisitionList: [{
            Title: "2027 Data & AI Program - Summer Internship",
            Id: "900",
            PrimaryLocation: "London",
            ShortDescriptionStr: "Summer internship at the intersection of data science and industry expertise.",
          }],
        }],
      });
    }, { internship: true });
    expect(calls.some((url) => url.includes("offset=1"))).toBe(true);
    expect(hits.map((hit) => hit.title)).toEqual(["2027 Data & AI Program - Summer Internship"]);
    expect(isJobPosting(hits[0] ?? { url: "", title: "" })).toBe(true);
  });

  it("rewrites Stripe gh_jid search links into careers listings", async () => {
    const board = curatedBoard("Stripe");
    if (!board) throw new Error("missing Stripe");
    const hits = await fetchKnownBoard(
      board,
      async () =>
        Response.json({
          jobs: [
            {
              id: 8175099,
              title: "Senior Software Engineer",
              absolute_url: "https://stripe.com/jobs/search?gh_jid=8175099",
              location: { name: "South San Francisco" },
            },
          ],
        }),
      ask("software engineer", "Stripe"),
    );
    expect(hits[0]?.url).toBe("https://stripe.com/careers/listing/senior-software-engineer/8175099");
    expect(isJobPosting({ url: hits[0]?.url ?? "", title: "Senior Software Engineer" })).toBe(true);
    expect(isJobPosting({ url: "https://stripe.com/jobs/search?gh_jid=8175099", title: "Senior Software Engineer" })).toBe(true);
    expect(isJobPosting({ url: "https://stripe.com/jobs/search", title: "Search jobs" })).toBe(false);
  });

  it("keeps Stripe student roles when the first Greenhouse matches are senior", async () => {
    const board = curatedBoard("Stripe");
    if (!board) throw new Error("missing Stripe");
    const jobs = Array.from({ length: 20 }, (_, index) => ({
      id: 8_000_000 + index,
      title: "Senior Software Engineer",
      absolute_url: `https://stripe.com/jobs/search?gh_jid=${8_000_000 + index}`,
      location: { name: "South San Francisco" },
    }));
    jobs.push(
      {
        id: 8212508,
        title: "Software Engineer, Early Career — Immediate Start",
        absolute_url: "https://stripe.com/jobs/search?gh_jid=8212508",
        location: { name: "South San Francisco" },
      },
      {
        id: 8130867,
        title: "Software Engineer, Intern",
        absolute_url: "https://stripe.com/jobs/search?gh_jid=8130867",
        location: { name: "London" },
      },
    );
    const hits = await fetchKnownBoard(board, async () => Response.json({ jobs }), ask("software engineer", "Stripe"));
    expect(hits.map((hit) => hit.title)).toEqual([
      "Software Engineer, Early Career — Immediate Start",
      "Software Engineer, Intern",
    ]);
    expect(hits.every((hit) => isJobPosting(hit))).toBe(true);
    expect(hits[0]?.url).toBe("https://stripe.com/careers/listing/software-engineer-early-career-immediate-start/8212508");
    expect(isJobPosting({ url: "https://careers.cisco.com/global/en/early-careers", title: "Early Careers" })).toBe(false);
  });

  it("reads Flutterwave from BambooHR and Meta and Google from page fixtures", async () => {
    const flutterwave = curatedBoard("Flutterwave");
    const meta = curatedBoard("Meta");
    if (!flutterwave || !meta) throw new Error("missing board");
    const bamboo = await fetchKnownBoard(
      flutterwave,
      async (url) => {
        expect(String(url)).toBe("https://flutterwavego.bamboohr.com/careers/list");
        return Response.json({
          result: [
            { id: "1370", jobOpeningName: "Backend Engineer", location: { city: "Lagos", state: "Lagos" } },
            { id: "1256", jobOpeningName: "Senior Manager, Financial Reporting", location: { city: "Lekki", state: "Lagos" } },
          ],
        });
      },
      ask("engineer", "Flutterwave"),
    );
    expect(bamboo.map((hit) => hit.url)).toEqual(["https://flutterwavego.bamboohr.com/careers/1370"]);
    const metaHits = await fetchKnownBoard(
      meta,
      async () =>
        new Response(
          '<a href="https://www.metacareers.com/jobs/1234567890">Software Engineer</a><a href="/jobs/222">Product Designer</a>',
          { status: 200, headers: { "Content-Type": "text/html" } },
        ),
      ask("software engineer", "Meta"),
    );
    expect(metaHits.map((hit) => hit.title)).toEqual(["Software Engineer"]);
    expect(metaHits[0]?.url).toBe("https://www.metacareers.com/jobs/1234567890");
    const rendered =
      '<a href="/profile/job_details/1981788412485869"><div>Software Engineer, Product</div><div>London, UK</div></a>' +
      '<a href="/profile/job_details/893276690137821">Product Designer</a>';
    expect(parseMetaJobs(rendered).map((hit) => hit.url)).toEqual([
      "https://www.metacareers.com/profile/job_details/1981788412485869",
      "https://www.metacareers.com/profile/job_details/893276690137821",
    ]);
    const lsd = '<html><script>["LSD",[],{"token":"AdTestLsdToken"}]</script></html>';
    const fromApi = await fetchKnownBoard(
      meta,
      async (url, init) => {
        const target = String(url);
        if (target.includes("/graphql")) {
          expect(init?.method).toBe("POST");
          expect(String(init?.body)).toContain("doc_id=27129360303422352");
          expect(String(init?.body)).toContain("software+engineer");
          return Response.json({
            data: {
              job_search_with_featured_jobs_v2: {
                all_jobs: [
                  { id: "1981788412485869", title: "Software Engineer, Product", locations: ["London, UK"] },
                  { id: "2", title: "Product Designer", locations: ["New York, NY"] },
                ],
              },
            },
          });
        }
        return new Response(lsd, { status: 200, headers: { "Content-Type": "text/html" } });
      },
      ask("software engineer", "Meta"),
    );
    expect(fromApi.map((hit) => hit.title)).toEqual(["Software Engineer, Product"]);
    expect(fromApi[0]?.url).toBe("https://www.metacareers.com/profile/job_details/1981788412485869");
    const fromFetch = await fetchKnownBoard(
      meta,
      async () => {
        throw new Error("metacareers HTTP should not run when the rendered page has jobs");
      },
      ask("software engineer", "Meta"),
      {
        fetchPage: async (url) => {
          expect(String(url)).toContain("metacareers.com/jobsearch");
          return rendered;
        },
      },
    );
    expect(fromFetch.map((hit) => hit.title)).toEqual(["Software Engineer, Product"]);
    const markdown = [
      ...Array.from({ length: 9 }, (_, index) => {
        const id = String(7_000_000_000_000_000 + index);
        return `[Product Designer](https://www.metacareers.com/profile/job_details/${id})`;
      }),
      "Software Engineer, Product",
      "[1981788412485869](https://www.metacareers.com/profile/job_details/1981788412485869)",
    ].join("\n");
    const fromMarkdown = parseMetaJobs(markdown);
    expect(fromMarkdown).toHaveLength(10);
    expect(fromMarkdown[9]).toMatchObject({
      title: "Software Engineer, Product",
      url: "https://www.metacareers.com/profile/job_details/1981788412485869",
    });
    const keptMarkdown = await fetchKnownBoard(
      meta,
      async () => {
        throw new Error("metacareers HTTP should not run when markdown links are on the rendered page");
      },
      ask("software engineer", "Meta"),
      { fetchPage: async () => markdown },
    );
    expect(keptMarkdown.map((hit) => hit.title)).toEqual(["Software Engineer, Product"]);
    const html =
      '<h3 class="QJPWVe">Software Engineer</h3><span class="r0wTof ">Atlanta, GA, USA</span>' +
      '<a href="jobs/results/80291213365650118-software-engineer?q=software+engineer">Learn more</a>';
    const google = await fetchGoogle("https://www.google.com/about/careers/applications/jobs/results/", "software engineer", async () =>
      new Response(html, { status: 200, headers: { "Content-Type": "text/html" } }),
    );
    expect(google[0]?.url).toBe("https://www.google.com/about/careers/applications/jobs/results/80291213365650118-software-engineer");
    expect(google[0]?.snippet).toBe("Atlanta, GA, USA");
    expect(google[0]?.posted).toBeUndefined();
    const datedHtml =
      '<h3 class="QJPWVe">Software Engineer</h3><span class="r0wTof ">London, UK</span>' +
      "<span>Posted Sep 12, 2026</span>" +
      '<a href="jobs/results/80291213365650118-software-engineer">Learn more</a>';
    const dated = await fetchGoogle("https://www.google.com/about/careers/applications/jobs/results/", "software engineer", async () =>
      new Response(datedHtml, { status: 200, headers: { "Content-Type": "text/html" } }),
    );
    expect(dated[0]?.posted).toBe("Posted Sep 12, 2026");
  });

  it("reads job titles from a rendered Meta page instead of nav or URL labels", async () => {
    const rendered = readFileSync(new URL("./fixtures/meta-rendered.md", import.meta.url), "utf8");
    const titles = parseMetaJobs(rendered).map((hit) => hit.title);
    expect(titles).toEqual([
      "Software Engineer, Embedded Systems",
      "Software Engineer, Product",
      "Embedded Software Engineer, Firmware",
      "Embedded Software Engineer, Connectivity/Wireless",
      "Embedded Software Engineer",
      "Software Engineer, HW/SW Co-Design",
      "Software Engineer, Systems ML",
      "Software Engineer, GenAI Frameworks - MTIA",
      "Software Engineer, Wearables Interfaces Engineering",
      "Software Engineer, ML Infrastructure, Reality Labs Research",
    ]);
    expect(titles.some((title) => /jobs|teams|apply now|job_details|https?:/i.test(title))).toBe(false);
    const meta = curatedBoard("Meta");
    if (!meta) throw new Error("missing Meta");
    const pages: string[] = [];
    const hits = await fetchKnownBoard(meta, async () => {
      throw new Error("metacareers HTTP should not run when the rendered cards have titles");
    }, ask("software engineer", "Meta"), {
      async fetchPage(url) {
        pages.push(String(url));
        return rendered;
      },
    });
    expect(hits).toHaveLength(10);
    expect(hits[1]?.title).toBe("Software Engineer, Product");
    expect(pages).toEqual([expect.stringContaining("metacareers.com/jobsearch")]);
  });

  it("reads a Meta title from the job page when the search card has none", async () => {
    const meta = curatedBoard("Meta");
    if (!meta) throw new Error("missing Meta");
    const search =
      "[Jobs](https://www.metacareers.com/jobsearch/)\n[Teams](https://www.metacareers.com/teams/)\n" +
      "[1981788412485869](https://www.metacareers.com/profile/job_details/1981788412485869)";
    const detail = [
      "Skip to main content",
      "Jobs",
      "Teams",
      "Career Programs",
      "Software Engineer, Product",
      "London, UK",
      "Games",
      "Apply now",
      "Meta is seeking a Software Engineer to build and scale product experiences used by billions of people across Meta's family of apps.",
    ].join("\n");
    const pages: string[] = [];
    const hits = await fetchKnownBoard(meta, async () => {
      throw new Error("graphql should not run once the job page has a title");
    }, ask("software engineer", "Meta"), {
      async fetchPage(url) {
        const target = String(url);
        pages.push(target);
        return target.includes("/job_details/") ? detail : search;
      },
    });
    expect(hits.map((hit) => hit.title)).toEqual(["Software Engineer, Product"]);
    expect(hits[0]?.url).toBe("https://www.metacareers.com/profile/job_details/1981788412485869");
    expect(pages.some((url) => url.includes("/job_details/1981788412485869"))).toBe(true);
  });

  it("reads a Meta title from og:title, then JSON-LD, and does not call the agent", async () => {
    const meta = curatedBoard("Meta");
    if (!meta) throw new Error("missing Meta");
    const search = readFileSync(new URL("./fixtures/meta-tinyfish.md", import.meta.url), "utf8");
    const detail = readFileSync(new URL("./fixtures/meta-detail-eeo.html", import.meta.url), "utf8");
    expect(parseMetaJobs(search)).toEqual([]);
    const pages: string[] = [];
    const fromPage = await fetchKnownBoard(meta, async () => {
      throw new Error("graphql should not run once og:title has the role");
    }, ask("software engineer", "Meta"), {
      async fetchPage(url) {
        const target = String(url);
        pages.push(target);
        if (!target.includes("/job_details/")) return search;
        return target.includes("1981788412485869") ? detail : "<title>Meta Careers</title><p>Equal Employment Opportunity employer.</p>";
      },
      async scrapeMetaJobs() {
        throw new Error("live search must not call the Meta agent");
      },
    });
    expect(fromPage.map((hit) => hit.title)).toEqual(["Software Engineer, Product"]);
    expect(fromPage.some((hit) => /equal opportunity|json-ld|applicants are welcome/i.test(hit.title))).toBe(false);
    expect(pages.some((url) => url.includes("/job_details/1981788412485869"))).toBe(true);

    const fromLd = await fetchKnownBoard(meta, async () => {
      throw new Error("graphql should not run once JSON-LD has the role");
    }, ask("software engineer", "Meta"), {
      async fetchPage(url) {
        const target = String(url);
        if (!target.includes("1981788412485869")) return target.includes("/job_details/") ? "<title>Meta Careers</title>" : search;
        return detail.replace('content="Software Engineer, Product"', 'content="Meta Careers"');
      },
    });
    expect(fromLd.map((hit) => hit.title)).toEqual(["Software Engineer, JSON-LD"]);
  });

  it("reads Deloitte consultant roles from the Avature SearchJobs board", async () => {
    const board = curatedBoard("Deloitte");
    if (!board) throw new Error("missing Deloitte");
    expect(board.kind).toBe("avature");
    expect(board.host).toBe("apply.deloitte.com");
    const html =
      '<article class="article--result "><h3><a href="https://apply.deloitte.com/en_US/careers/JobDetail/MES-Functional-Consultant/371581">MES Functional Consultant</a></h3></article>' +
      '<article class="article--result "><h3><a href="https://apply.deloitte.com/en_US/careers/JobDetail/Tax-Intern/371999">Tax Intern</a></h3></article>';
    const query = ask("consultant", "Deloitte");
    const hits = await fetchKnownBoard(
      board,
      async (url) => {
        const target = String(url);
        expect(target).toContain("https://apply.deloitte.com/careers/SearchJobs");
        expect(target).toContain("consultant");
        return new Response(html, { status: 200, headers: { "Content-Type": "text/html" } });
      },
      query,
    );
    const kept = hits.filter((hit) => liveHitReason(hit, query) === null);
    expect(kept.map((hit) => hit.title)).toEqual(["MES Functional Consultant"]);
    expect(kept[0]?.url).toBe("https://apply.deloitte.com/en_US/careers/JobDetail/MES-Functional-Consultant/371581");
  });
});

function ask(role: string, company: string, type: OpportunityQuery["type"] = null): OpportunityQuery {
  return {
    role,
    location: "",
    type,
    country: null,
    level: null,
    remoteOnly: false,
    company,
    programme: null,
    stage: type === "internship" ? "internship" : null,
  };
}
