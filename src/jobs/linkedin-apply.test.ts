import { describe, expect, it } from "vitest";

import { ApplyBrowsers, type ApplyFiller } from "./apply-browsers.js";
import {
  employerUrlFromPages,
  guestJobPostingUrl,
  linkedInHandoffReason,
  linkedInJobId,
  parseLinkedInApplyTarget,
  parseLinkedInPostingFacts,
  resolveLinkedInApply,
  unwrapLinkedInRedirect,
} from "./linkedin-apply.js";
import { upgradeListedApplyUrls } from "./read-posting.js";
import { BOT, message, saveRichProfile, setup } from "../testing/bot-harness.js";
import type { RankedHit } from "../opportunities/types.js";

const LINKEDIN = "https://ie.linkedin.com/jobs/view/business-analyst-cork-at-kpmg-ireland-4479081798";
const JOB = "https://kpmgireland.avature.net/careers/JobDetail/Business-Analyst-Cork/4479081798";
const FORM = `${JOB}/apply`;

const OFFSITE = `
<button class="sign-up-modal__outlet" data-tracking-control-name="public_jobs_apply-link-offsite">
  Apply
  <icon class="apply-button__offsite-apply-icon-svg"></icon>
</button>
<p>Responses managed off LinkedIn</p>
`;

const STRIPE_OFFSITE = `
${OFFSITE}
<h2 class="topcard__title">Software Engineer, Intern</h2>
<a class="topcard__org-name-link" href="https://www.linkedin.com/company/stripe">Stripe</a>
<span class="topcard__flavor topcard__flavor--bullet">London, England, United Kingdom</span>
`;

describe("LinkedIn offsite apply", () => {
  it("reads the job id and unwraps a LinkedIn redirect to the employer", () => {
    expect(linkedInJobId(LINKEDIN)).toBe("4479081798");
    expect(linkedInJobId("https://www.linkedin.com/jobs/view/1234567")).toBe("1234567");
    expect(guestJobPostingUrl("4479081798")).toBe("https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/4479081798");
    const wrapped = `https://www.linkedin.com/redir/redirect?url=${encodeURIComponent(JOB)}&urlhash=AbC`;
    expect(unwrapLinkedInRedirect(wrapped)).toBe(JOB);
    expect(employerUrlFromPages([LINKEDIN, wrapped])).toBe(JOB);
  });

  it("reads companyApplyUrl from guest HTML and treats Easy Apply as a login", () => {
    const html = `${OFFSITE}<code id="companyApplyUrl" style="display: none"><!--"${JOB}"--></code>`;
    expect(parseLinkedInApplyTarget(html, LINKEDIN)).toEqual({ kind: "external", url: JOB });
    const json = `${OFFSITE}"companyApplyUrl":"${JOB.replaceAll("/", "\\/")}"`;
    expect(parseLinkedInApplyTarget(json, LINKEDIN)).toEqual({ kind: "external", url: JOB });
    expect(parseLinkedInApplyTarget(`${OFFSITE}<a href="${wrappedHref()}">Apply</a>`, LINKEDIN)).toEqual({
      kind: "external",
      url: JOB,
    });
    expect(parseLinkedInApplyTarget("<button>Easy Apply</button>", LINKEDIN)).toEqual({ kind: "easy_apply" });
    expect(parseLinkedInApplyTarget(OFFSITE, LINKEDIN)).toEqual({ kind: "offsite" });
  });

  it("uses the browser click only when the employer URL is not in the HTML", async () => {
    const fetched: string[] = [];
    const fetchImpl: typeof fetch = async (url) => {
      fetched.push(String(url));
      return new Response(OFFSITE, { status: 200 });
    };
    const opened: string[] = [];
    const resolved = await resolveLinkedInApply({
      url: LINKEDIN,
      fetchImpl,
      browser: "offsite",
      openOffsite: async (url) => {
        opened.push(url);
        return FORM;
      },
    });
    expect(resolved).toEqual({ url: FORM, easyApply: false });
    expect(opened).toEqual([LINKEDIN]);
    expect(fetched[0]).toContain("/jobs-guest/jobs/api/jobPosting/4479081798");

    const easy = await resolveLinkedInApply({
      url: LINKEDIN,
      fetchImpl: async () => new Response("<button>Easy Apply</button>", { status: 200 }),
      browser: "any",
      openOffsite: async () => FORM,
    });
    expect(easy).toEqual({ url: LINKEDIN, easyApply: true });
    expect(await linkedInHandoffReason(LINKEDIN, async () => new Response(OFFSITE, { status: 200 }))).toBe("offsite");
    expect(await linkedInHandoffReason(LINKEDIN, async () => new Response("", { status: 200 }))).toBe("linkedin");
  });

  it("opens the employer's Greenhouse form when Apply stays on LinkedIn", async () => {
    const facts = parseLinkedInPostingFacts(STRIPE_OFFSITE);
    expect(facts).toEqual({ title: "Software Engineer, Intern", company: "Stripe", location: "London, England, United Kingdom" });
    const resolved = await resolveLinkedInApply({
      url: LINKEDIN,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("boards-api.greenhouse.io")) {
          return new Response(
            JSON.stringify({
              jobs: [
                {
                  id: 8130867,
                  title: "Software Engineer, Intern",
                  absolute_url: "https://stripe.com/jobs/search?gh_jid=8130867",
                  location: { name: "London" },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(STRIPE_OFFSITE, { status: 200 });
      },
      browser: "offsite",
      openOffsite: async () => null,
    });
    expect(resolved).toEqual({
      url: "https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=8130867",
      easyApply: false,
    });
  });

  it("replaces LinkedIn links at search time", async () => {
    const hits = [ranked(LINKEDIN)];
    const upgraded = await upgradeListedApplyUrls(null, hits, {
      fetchImpl: async () => new Response(`<code id="applyUrl"><!--"${JOB}"--></code>`, { status: 200 }),
    });
    expect(upgraded.hits[0]?.listing.url).toBe(JOB);
    expect(upgraded.unresolvedLinkedIn).toBe(false);

    let clicks = 0;
    const clicked = await upgradeListedApplyUrls(null, hits, {
      fetchImpl: async () => new Response(OFFSITE, { status: 200 }),
      openOffsite: async () => {
        clicks += 1;
        return FORM;
      },
    });
    expect(clicks).toBe(1);
    expect(clicked.hits[0]?.listing.url).toBe(FORM);
    expect(clicked.unresolvedLinkedIn).toBe(false);

    const stayed = await upgradeListedApplyUrls(null, hits, {
      fetchImpl: async () => new Response("<button>Easy Apply</button>", { status: 200 }),
    });
    expect(stayed.hits[0]?.listing.url).toBe(LINKEDIN);
    expect(stayed.unresolvedLinkedIn).toBe(true);
  });

  it("resolves LinkedIn to the Avature page and flags its account wall upfront", async () => {
    const filler: ApplyFiller = {
      async startApplication() {
        return null;
      },
      async applicationRun() {
        return null;
      },
      async cancelApplication() {},
      async confirmationImage() {
        return null;
      },
      async readPage() {
        return null;
      },
      async captureApplyUrl() {
        return JOB;
      },
    };
    const { bot, tinyfish } = setup(
      {},
      {
        catalog: false,
        browser: new ApplyBrowsers(filler, null),
        fetchImpl: async (url) => {
          const target = String(url);
          if (target.includes("linkedin.com")) return new Response(OFFSITE, { status: 200 });
          if (target === FORM) {
            return new Response(
              `<form>
                <label for="name">Full name</label><input id="name" required>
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
            </head><body><a href="${FORM}">APPLY NOW</a></body></html>`,
            { status: 200 },
          );
        },
      },
    );
    await saveRichProfile(bot);
    const replies = await bot.handle(message({ id: "apply-link", text: LINKEDIN }), BOT);
    const text = replies.map((reply) => reply.text).join("\n");
    // Avature forms sit behind an account, so the student gets the employer link upfront.
    expect(text).toContain("needs an account on Avature");
    expect(text).toContain("avature.net");
    expect(text).not.toContain("needs a LinkedIn login");
    expect(tinyfish.inspected).toEqual([]);
  });
});

function wrappedHref(): string {
  return `https://www.linkedin.com/redir/redirect?url=${encodeURIComponent(JOB)}&urlhash=AbC`;
}

function ranked(url: string): RankedHit {
  return {
    listing: {
      id: "listing-1",
      sourceId: "board:linkedin",
      externalId: "4479081798",
      title: "Business Analyst - Cork",
      organisation: "KPMG Ireland",
      url,
      type: "job",
      field: "",
      skills: [],
      country: "IE",
      city: "Cork",
      remote: "unknown",
      visa: "unknown",
      international: "unknown",
      educationLevels: [],
      finalYearOnly: false,
      studentEligible: true,
      deadlineAt: null,
      postedAt: null,
      commitment: "",
      summary: "",
      snippet: "Off LinkedIn",
      active: true,
      fetchedAt: 0,
    },
    score: 1,
    eligible: true,
    reasons: [],
    band: "recommend",
  };
}
