import { describe, expect, it } from "vitest";

import { Store } from "../store.js";
import { TinyFishError, type FetchedPage, type JobPage, type TinyFish } from "../tinyfish/client.js";
import { checkJobLink, jobLinkNextStep, jobLinkRequest, linkReportText, needLinkReport } from "./link.js";

describe("jobLinkRequest", () => {
  it("reads a job URL and the check-this-job phrase", () => {
    expect(jobLinkRequest("check this job https://jobs.example/data-intern")).toEqual({
      url: "https://jobs.example/data-intern",
      asked: true,
    });
    expect(jobLinkRequest("check this job")).toEqual({ url: "", asked: true });
    expect(jobLinkRequest("see https://jobs.example/role)")).toEqual({
      url: "https://jobs.example/role",
      asked: false,
    });
  });

  it("ignores WhatsApp links and ordinary chat", () => {
    expect(jobLinkRequest("join https://chat.whatsapp.com/AbCdEfGh12")).toBeNull();
    expect(jobLinkRequest("https://wa.me/2348000000000")).toBeNull();
    expect(jobLinkRequest("how far, any nurse jobs?")).toBeNull();
  });
});

describe("linkReportText", () => {
  it("asks for a link without the model instruction", () => {
    const spoken = linkReportText(needLinkReport());
    expect(spoken).toBe("Paste the job link and I'll open it.");
    expect(spoken.toLowerCase()).not.toContain("ask them");
  });

  it("passes a timeout through and summarizes a saved page", () => {
    const timeout = linkReportText(
      JSON.stringify({ ok: false, error: "timeout", message: jobLinkNextStep("https://jobs.example/role", null) }),
    );
    expect(timeout).toContain("apply on the company site");
    expect(timeout).toContain("https://jobs.example/role");
    expect(timeout).not.toContain("Nothing was saved");
    expect(timeout).not.toContain("Send the link again");
    const spoken = linkReportText(
      JSON.stringify({
        ok: true,
        title: "Data intern",
        company: "Kuda",
        location: "Lagos",
        remote: "hybrid",
        verdict: { reason: "The posting looks open to students." },
      }),
    );
    expect(spoken).toContain("Data intern at Kuda");
    expect(spoken).toContain("open to students");
    expect(spoken).toContain("Nothing is submitted until you confirm");
    expect(spoken).not.toContain("1. Confirm");
  });
});

describe("checkJobLink", () => {
  it("saves a JSON-LD page without calling TinyFish", async () => {
    const store = Store.open(":memory:");
    let inspected = 0;
    const report = await checkJobLink({
      tinyfish: linkTinyFish(async () => {
        inspected += 1;
        return samplePage("https://jobs.example/data-intern");
      }),
      store,
      userJid: "user",
      url: "https://jobs.example/data-intern",
      now: 1_700_000_000_000,
      audience: "dm",
      profile: null,
      fetchImpl: async () =>
        new Response(
          `<script type="application/ld+json">${JSON.stringify({
            "@type": "JobPosting",
            title: "Data intern",
            hiringOrganization: { name: "Kuda" },
            description: "Excel. Open to BSc students in EMEA.",
            jobLocation: { address: { addressLocality: "Lagos", addressCountry: "Nigeria" } },
          })}</script>`,
          { status: 200, headers: { "content-type": "text/html" } },
        ),
    });
    expect(inspected).toBe(0);
    expect(report).toContain('"ok":true');
    expect(report).toContain("Data intern");
    expect(store.latestSearch("user")?.listings[0]?.title).toBe("Data intern");
    store.close();
  });

  it("falls through to TinyFish when the HTML is only a block page", async () => {
    const store = Store.open(":memory:");
    let inspected = 0;
    const report = await checkJobLink({
      tinyfish: linkTinyFish(async () => {
        inspected += 1;
        return samplePage("https://jobs.example/slow");
      }),
      store,
      userJid: "user",
      url: "https://jobs.example/slow",
      now: 1_700_000_000_000,
      audience: "dm",
      profile: null,
      fetchImpl: async () => new Response("<title>Just a moment...</title>", { status: 200 }),
    });
    expect(inspected).toBe(1);
    expect(report).toContain("Data intern");
    store.close();
  });

  it("keeps a partial page and tells the student what to do when the read times out", async () => {
    const store = Store.open(":memory:");
    const notes: string[] = [];
    const report = await checkJobLink({
      tinyfish: linkTinyFish(async (_url, hooks) => {
        await hooks?.onStillReading?.({
          runId: "run-9",
          status: "TIMEOUT",
          partial: { title: "Ward nurse", company: "Kuda" },
        });
        throw new TinyFishError("The job page took too long to open", "TIMEOUT", 0, "still running", "run-9", {
          title: "Ward nurse",
          company: "Kuda",
        });
      }),
      store,
      userJid: "user",
      url: "https://jobs.example/slow",
      now: 1_700_000_000_000,
      audience: "dm",
      profile: null,
      fetchImpl: async () => {
        throw new Error("no network");
      },
      onStillReading: (text) => {
        notes.push(text);
      },
    });
    expect(notes[0]).toContain("don't need to send the link again");
    expect(notes[0]).toContain("Ward nurse at Kuda");
    expect(notes[0]).not.toContain("Send the link again");
    expect(report).toContain('"error":"timeout"');
    expect(report).toContain('"saved":true');
    expect(report).toContain("apply on the company site");
    expect(report).not.toContain("Nothing was saved");
    expect(store.latestSearch("user")?.listings[0]?.title).toBe("Ward nurse");
    store.close();
  });

  it("tries Fetch before the agent when the fast read misses", async () => {
    const store = Store.open(":memory:");
    const order: string[] = [];
    const report = await checkJobLink({
      tinyfish: linkTinyFish(
        async () => {
          order.push("agent");
          return samplePage("https://jobs.example/slow");
        },
        async () => {
          order.push("fetch");
          return null;
        },
      ),
      store,
      userJid: "user",
      url: "https://jobs.example/slow",
      now: 1_700_000_000_000,
      audience: "dm",
      profile: null,
      fetchImpl: async () => {
        throw new Error("no network");
      },
    });
    expect(order).toEqual(["fetch", "agent"]);
    expect(report).toContain("Data intern");
    store.close();
  });

  it("does not start an agent run when Fetch already read the posting", async () => {
    const store = Store.open(":memory:");
    const order: string[] = [];
    const report = await checkJobLink({
      tinyfish: linkTinyFish(
        async () => {
          order.push("agent");
          return samplePage("https://jobs.example/slow");
        },
        async () => {
          order.push("fetch");
          return fetchedPosting("https://www.linkedin.com/jobs/view/data-intern?utm_source=wa");
        },
      ),
      store,
      userJid: "user",
      url: "https://www.linkedin.com/jobs/view/data-intern?utm_source=wa",
      now: 1_700_000_000_000,
      audience: "dm",
      profile: null,
      fetchImpl: async () => new Response("<title>Just a moment...</title>", { status: 200 }),
    });
    expect(order).toEqual(["fetch"]);
    expect(report).toContain("Data intern");
    expect(report).toContain("https://boards.greenhouse.io/acme/jobs/9");
    expect(report).not.toContain("utm_source");
    store.close();
  });

  it("asks TinyFish to inspect when the fast fetch is a challenge page", async () => {
    const store = Store.open(":memory:");
    let inspected = 0;
    const report = await checkJobLink({
      tinyfish: linkTinyFish(async () => {
        inspected += 1;
        return samplePage("https://jobs.example/role");
      }),
      store,
      userJid: "user",
      url: "https://jobs.example/role",
      now: 1_700_000_000_000,
      audience: "dm",
      profile: null,
      fetchImpl: async () => new Response("<title>Just a moment...</title>", { status: 200 }),
    });
    expect(inspected).toBe(1);
    expect(report).toContain("Data intern");
    store.close();
  });

  it("reads a slow page with Steel when TinyFish times out", async () => {
    const store = Store.open(":memory:");
    const html = `<title>Ward nurse</title><meta name="description" content="Entry-level ward nurse for students in Lagos, Nigeria.">`;
    const report = await checkJobLink({
      tinyfish: linkTinyFish(async () => {
        throw new TinyFishError("The job page took too long to open", "TIMEOUT", 0, "still running", "run-9");
      }),
      store,
      userJid: "user",
      url: "https://jobs.example/nurse",
      now: 1_700_000_000_000,
      audience: "dm",
      profile: null,
      fetchImpl: async () => {
        throw new Error("no network");
      },
      pageBackup: { readPage: async () => html },
    });
    expect(report).toContain('"ok":true');
    expect(report).toContain("Ward nurse");
    expect(store.latestSearch("user")?.listings[0]?.title).toBe("Ward nurse");
    store.close();
  });
});

function samplePage(url: string): JobPage {
  return {
    title: "Data intern",
    company: "Kuda",
    location: "Lagos",
    remote: "hybrid",
    deadline: "",
    requirements: "Excel",
    eligibility: "OND to BSc",
    salary: "",
    applyUrl: url,
    pageUrl: url,
  };
}

function fetchedPosting(url: string): FetchedPage {
  return {
    url,
    finalUrl: url,
    title: "Data intern",
    description: "Excel and SQL for students in Lagos, Nigeria.",
    text: "# Data intern\n\nExcel and SQL. Open to BSc students in Lagos, Nigeria.",
    publishedDate: "2026-03-02",
    links: ["https://boards.greenhouse.io/acme/jobs/9"],
    iframeLinks: [],
  };
}

function linkTinyFish(inspectJob: TinyFish["inspectJob"], readPosting?: TinyFish["readPosting"]): TinyFish {
  return {
    async search() {
      return [];
    },
    async fetchPage() {
      return "";
    },
    async scrapeListings() {
      return "";
    },
    ...(readPosting ? { readPosting } : {}),
    inspectJob,
    async inspectApplication(url) {
      return { ...samplePage(url), blocker: "none", blockerNote: "", fields: [] };
    },
    async startApplication() {
      return { runId: "run-1" };
    },
    async getRun() {
      return { runId: "run-1", status: "RUNNING" };
    },
    async cancelRun() {},
  };
}
