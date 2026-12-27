import { afterEach, describe, expect, it, vi } from "vitest";

import { PAGE_FETCH_TIMEOUT_MS, readJobPageFast } from "./page.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("readJobPageFast", () => {
  it("reads JSON-LD and keeps the Open Graph title when that is all the page has", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const html = `<html><head>
      <title>Loading</title>
      <meta property="og:title" content="Data intern at Kuda" />
      <meta property="og:site_name" content="Kuda" />
      <meta property="og:description" content="Student internship on the data team in Lagos." />
      <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [{
            "@type": "JobPosting",
            "title": "Data intern",
            "description": "<p>Excel and SQL. Open to BSc students.</p>",
            "datePosted": "2024-06-01",
            "validThrough": "2024-07-01",
            "hiringOrganization": { "name": "Kuda" },
            "jobLocation": { "address": { "addressLocality": "Lagos", "addressCountry": "Nigeria" } },
            "jobLocationType": "TELECOMMUTE",
            "baseSalary": { "currency": "NGN", "value": { "value": 150000, "unitText": "MONTH" } },
            "url": "https://jobs.example/data-intern/apply"
          }]
        }
      </script>
    </head></html>`;
    const page = await readJobPageFast("https://jobs.example/data-intern", async (url, init) => {
      seen.push({ url: String(url), init });
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    });
    expect(page?.page).toMatchObject({
      title: "Data intern",
      company: "Kuda",
      location: "Lagos, Nigeria",
      remote: "remote",
      deadline: "2024-07-01",
      posted: "2024-06-01",
      salary: "NGN 150000 MONTH",
      applyUrl: "https://jobs.example/data-intern/apply",
    });
    expect(page?.page.requirements).toContain("Excel and SQL");
    expect(seen).toHaveLength(1);
    expect(new Headers(seen[0]?.init?.headers).get("User-Agent")).toContain("kngfshr");
    expect(timeout).toHaveBeenCalledWith(PAGE_FETCH_TIMEOUT_MS);
    expect(PAGE_FETCH_TIMEOUT_MS).toBe(10_000);

    const metaOnly = await readJobPageFast("https://jobs.example/meta", async () =>
      new Response(
        `<meta property="og:title" content="Lab analyst" /><meta name="description" content="A hospital internship for students in Lagos." />`,
        { status: 200 },
      ),
    );
    expect(metaOnly?.page.title).toBe("Lab analyst");
    expect(metaOnly?.page.requirements).toContain("hospital internship");
  });

  it("returns null for a block page or a JavaScript shell", async () => {
    const blocked = await readJobPageFast("https://jobs.example/cloudflare", async () =>
      new Response("<title>Just a moment...</title><meta property=\"og:description\" content=\"Checking your browser before the job page.\" />", {
        status: 200,
      }),
    );
    expect(blocked).toBeNull();
    const shell = await readJobPageFast("https://jobs.example/app", async () =>
      new Response("<html><head><title>Careers</title></head><body><div id=\"root\"></div></body></html>", { status: 200 }),
    );
    expect(shell).toBeNull();
    const down = await readJobPageFast("https://jobs.example/down", async () => {
      throw new Error("timeout");
    });
    expect(down).toBeNull();
  });

  it("uses each ATS API and does not open the HTML page", async () => {
    const cases: Array<{ page: string; api: string; body: unknown; title: string; company: string }> = [
      {
        page: "https://boards.greenhouse.io/acme/jobs/9",
        api: "https://boards-api.greenhouse.io/v1/boards/acme/jobs/9?questions=true",
        body: {
          id: 9,
          title: "Data intern",
          company_name: "Acme",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/9",
          location: { name: "Lagos, Nigeria" },
          content: "<p>Excel</p>",
          updated_at: "2024-06-01T00:00:00.000Z",
          questions: [
            { label: "Email", required: true },
            { label: "Resume", required: true },
            { label: "LinkedIn", required: false },
          ],
        },
        title: "Data intern",
        company: "Acme",
      },
      {
        page: "https://job-boards.eu.greenhouse.io/acme/jobs/12",
        api: "https://boards-api.eu.greenhouse.io/v1/boards/acme/jobs/12?questions=true",
        body: { title: "Analyst", company_name: "Acme", location: { name: "Berlin" } },
        title: "Analyst",
        company: "Acme",
      },
      {
        page: "https://jobs.lever.co/kuda/11111111-1111-1111-1111-111111111111",
        api: "https://api.lever.co/v0/postings/kuda/11111111-1111-1111-1111-111111111111",
        body: {
          text: "Backend intern",
          categories: { location: "Lagos" },
          workplaceType: "hybrid",
          descriptionPlain: "TypeScript",
          applyUrl: "https://jobs.lever.co/kuda/11111111-1111-1111-1111-111111111111/apply",
          createdAt: 1_700_000_000_000,
        },
        title: "Backend intern",
        company: "Kuda",
      },
      {
        page: "https://jobs.eu.lever.co/noma/abc123",
        api: "https://api.eu.lever.co/v0/postings/noma/abc123",
        body: { text: "Designer", categories: { location: "Remote" }, workplaceType: "remote" },
        title: "Designer",
        company: "Noma",
      },
      {
        page: "https://jobs.ashbyhq.com/andela/uuid-1",
        api: "https://api.ashbyhq.com/posting-api/job-board/andela",
        body: {
          jobs: [
            { id: "other", title: "Ignore me", applyUrl: "https://jobs.ashbyhq.com/andela/other" },
            {
              id: "uuid-1",
              title: "Backend intern",
              location: "Lagos",
              isRemote: false,
              descriptionPlain: "Python",
              applyUrl: "https://jobs.ashbyhq.com/andela/uuid-1/apply",
              publishedDate: "2024-05-01",
            },
          ],
        },
        title: "Backend intern",
        company: "Andela",
      },
      {
        page: "https://apply.workable.com/flutterwave/j/ABC123",
        api: "https://apply.workable.com/api/v2/accounts/flutterwave/jobs/ABC123",
        body: {
          title: "Nurse",
          shortcode: "ABC123",
          application_url: "https://apply.workable.com/flutterwave/j/ABC123/apply",
          location: { city: "Lagos", country: "Nigeria" },
          description: "Ward support",
          created_at: "2024-02-01",
        },
        title: "Nurse",
        company: "Flutterwave",
      },
      {
        page: "https://jobs.smartrecruiters.com/Paystack/12345",
        api: "https://api.smartrecruiters.com/v1/companies/Paystack/postings/12345",
        body: {
          name: "Finance intern",
          company: { name: "Paystack" },
          location: { fullLocation: "Lagos, Nigeria", remote: false },
          releasedDate: "2024-03-01",
          jobAd: { sections: { jobDescription: { text: "Spreadsheets" } } },
        },
        title: "Finance intern",
        company: "Paystack",
      },
      {
        page: "https://flutterwavego.bamboohr.com/careers/18",
        api: "https://flutterwavego.bamboohr.com/careers/18/detail",
        body: {
          result: {
            jobOpening: {
              jobOpeningName: "Support intern",
              description: "<p>Help customers</p>",
              atsLocation: { city: "Lagos", country: "Nigeria" },
              datePosted: "2024-04-01",
            },
          },
        },
        title: "Support intern",
        company: "Flutterwavego",
      },
    ];

    for (const sample of cases) {
      const calls: string[] = [];
      const read = await readJobPageFast(sample.page, async (url) => {
        calls.push(String(url));
        return jsonResponse(sample.body);
      });
      expect(calls, sample.page).toEqual([sample.api]);
      expect(read?.page.title, sample.page).toBe(sample.title);
      expect(read?.page.company, sample.page).toBe(sample.company);
    }

    const greenhouse = await readJobPageFast("https://boards.greenhouse.io/acme/jobs/9", async () =>
      jsonResponse({
        title: "Data intern",
        company_name: "Acme",
        questions: [
          { label: "Email", required: true },
          { label: "Resume", required: true },
          { label: "LinkedIn", required: false },
        ],
      }),
    );
    expect(greenhouse?.fields.map((field) => field.key)).toEqual(["email", "cv"]);
  });

  it("keeps the full country list so a typed country matches deep in the list", async () => {
    const countries = Array.from({ length: 45 }, (_, i) => {
      const names = ["Afghanistan", "Albania", "Algeria", "Andorra", "Angola", "Antigua and Barbuda", "Argentina", "Armenia", "Australia", "Austria", "Azerbaijan", "Bahamas", "Bahrain", "Bangladesh", "Barbados", "Belarus", "Belgium", "Belize", "Benin", "Bolivia", "Bosnia and Herzegovina", "Botswana", "Brazil", "Bulgaria", "Cambodia", "Cameroon", "Canada", "Cape Verde", "Chad", "Chile", "Colombia", "Costa Rica", "Croatia", "Cuba", "Cyprus", "Czechia", "Denmark", "Dominican Republic", "Ecuador", "Egypt", "El Salvador", "Estonia", "Ethiopia", "Fiji", "Finland"];
      return names[i % names.length];
    });
    countries.push("Nigeria");
    const read = await readJobPageFast("https://boards.greenhouse.io/acme/jobs/9", async () =>
      jsonResponse({
        title: "Data intern",
        company_name: "Acme",
        questions: [
          {
            label: "What is your current country of residence?",
            required: true,
            fields: [{ values: countries.map((label) => ({ label })) }],
          },
        ],
      }),
    );
    const countryField = read?.fields.find((field) => /\bcountry\b/i.test(field.label));
    expect(countryField?.options).toContain("Nigeria");
    expect((countryField?.options ?? []).length).toBeGreaterThan(20);
  });

  it("reads the HTML when the ATS API misses", async () => {
    const calls: string[] = [];
    const read = await readJobPageFast("https://boards.greenhouse.io/acme/jobs/9", async (url) => {
      calls.push(String(url));
      if (calls.length < 3) return new Response("missing", { status: 404 });
      return new Response(
        `<script type="application/ld+json">{"@type":"JobPosting","title":"Data intern","hiringOrganization":{"name":"Acme"},"description":"Excel"}</script>`,
        { status: 200 },
      );
    });
    expect(calls).toEqual([
      "https://boards-api.greenhouse.io/v1/boards/acme/jobs/9?questions=true",
      "https://boards-api.eu.greenhouse.io/v1/boards/acme/jobs/9?questions=true",
      "https://boards.greenhouse.io/acme/jobs/9",
    ]);
    expect(read?.page.title).toBe("Data intern");
    expect(read?.page.company).toBe("Acme");
  });

  it("follows Avature Apply Now to the form and leaves a login link on the posting", async () => {
    const job = "https://kpmgireland.avature.net/careers/JobDetail/Business-Analyst-Cork/4479081798";
    const form = `${job}/apply`;
    const read = await readJobPageFast(job, async (url) => {
      if (String(url) === form) {
        return new Response(
          `<form>
            <label for="name">Full name</label><input id="name" name="name" required>
            <label for="email">Email</label><input id="email" type="email" required>
            <label for="phone">Phone</label><input id="phone" type="tel" required>
          </form>`,
          { status: 200 },
        );
      }
      return new Response(
        `<html><head>
          <meta property="og:title" content="Business Analyst - Cork" />
          <meta property="og:site_name" content="KPMG Ireland" />
          <meta property="og:description" content="Business analyst role in Cork for students finishing a degree this year." />
        </head><body>
          <a class="button button--primary" href="${form}">APPLY NOW</a>
        </body></html>`,
        { status: 200 },
      );
    });
    expect(read?.page.applyUrl).toBe(form);
    expect(read?.page.title).toBe("Business Analyst - Cork");
    expect(read?.fields.map((field) => field.key)).toEqual(["name", "email", "phone"]);

    const login = await readJobPageFast(
      "https://bloomberg.avature.net/careers/JobDetail/Summer-Analyst/45256",
      async () =>
        new Response(
          `<html><head>
            <meta property="og:title" content="Summer Analyst" />
            <meta property="og:site_name" content="Bloomberg" />
            <meta property="og:description" content="Summer analyst internship in London for students in their penultimate year." />
          </head><body>
            <a href="https://bloomberg.avature.net/careers/Login?jobId=45256">Apply Now</a>
          </body></html>`,
          { status: 200 },
        ),
    );
    expect(login?.page.applyUrl).toBe("https://bloomberg.avature.net/careers/JobDetail/Summer-Analyst/45256");
    expect(login?.fields).toEqual([]);
  });
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}
