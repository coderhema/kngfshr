import { describe, expect, it } from "vitest";

import type { FillProfile } from "../browser/fill.js";
import type { GreenhouseJob } from "./greenhouse.js";
import { greenhouseFieldValues, parseGreenhouseApplicationForm, submitGreenhouseApplication } from "./greenhouse-submit.js";

const PROFILE: FillProfile = {
  name: "Ada Tester",
  email: "ada@example.com",
  phone: "+15555550100",
  school: "Test University",
  field: "Computer Science",
  level: "BSc",
  graduationYear: "2027",
  city: "London",
  links: "https://example.com/ada",
  skills: "TypeScript",
  extras: {},
};

const JOB: GreenhouseJob = {
  ref: { board: "cloudflare", jobId: "8245211" },
  title: "Software Engineer Intern",
  location: "London",
  absoluteUrl: "https://job-boards.greenhouse.io/cloudflare/jobs/8245211",
  updatedAt: "",
  content: "",
  questions: [
    { label: "First Name", required: true, fields: [{ name: "first_name", type: "input_text" }] },
    { label: "Resume", required: true, fields: [{ name: "resume", type: "input_file" }] },
    { label: "Why us?", required: true, fields: [{ name: "job_application[answers_attributes][0][answer_text]", type: "input_text" }] },
  ],
};

const FORM = `<!doctype html><html><body>
<form id="application_form" action="/cloudflare/jobs/8245211" method="post" enctype="multipart/form-data">
  <input type="hidden" name="authenticity_token" value="tok-123">
  <input type="text" name="first_name" required>
  <input type="text" name="last_name">
  <input type="email" name="email">
  <input type="file" name="resume" required>
  <textarea name="job_application[answers_attributes][0][answer_text]"></textarea>
  <input type="submit" value="Submit application">
</form></body></html>`;

describe("Greenhouse application form", () => {
  it("reads the action, token, and fields, and resolves the action against the page", () => {
    const form = parseGreenhouseApplicationForm(FORM, "https://job-boards.greenhouse.io/cloudflare/jobs/8245211");
    expect(form?.action).toBe("https://job-boards.greenhouse.io/cloudflare/jobs/8245211");
    expect(form?.authenticityToken).toBe("tok-123");
    expect(form?.fields.map((field) => field.name)).toEqual([
      "first_name",
      "last_name",
      "email",
      "resume",
      "job_application[answers_attributes][0][answer_text]",
    ]);
    expect(form?.fields.find((field) => field.name === "resume")?.type).toBe("file");
  });

  it("maps the profile and saved answers onto the form's own names", () => {
    const form = parseGreenhouseApplicationForm(FORM, "https://job-boards.greenhouse.io/cloudflare/jobs/8245211")!;
    const values = greenhouseFieldValues(form, JOB, PROFILE, { "Why us?": "I like small browsers." });
    expect(values).toEqual({
      first_name: "Ada",
      last_name: "Tester",
      email: "ada@example.com",
      "job_application[answers_attributes][0][answer_text]": "I like small browsers.",
    });
  });
});

describe("submitGreenhouseApplication", () => {
  function mock(post: (body: FormData) => Response) {
    const calls: string[] = [];
    let posted: FormData | null = null;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (init?.method === "POST") {
        posted = init.body as FormData;
        return post(posted);
      }
      return new Response(FORM, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    return { fetchImpl, calls, posted: () => posted };
  }

  it("posts once with the token, values, and CV, and trusts only a confirmation page", async () => {
    const { fetchImpl, calls, posted } = mock(() => new Response("<h1>Thank you for applying!</h1>", { status: 200 }));
    const result = await submitGreenhouseApplication({
      url: "https://job-boards.greenhouse.io/cloudflare/jobs/8245211",
      job: JOB,
      profile: PROFILE,
      extras: { "Why us?": "Small browsers." },
      cv: { bytes: Uint8Array.from([0x25, 0x50, 0x44, 0x46]), fileName: "ada.pdf", mime: "application/pdf" },
      fetchImpl,
    });
    expect(result.submitted).toBe(true);
    expect(calls).toEqual([
      "GET https://job-boards.greenhouse.io/cloudflare/jobs/8245211",
      "POST https://job-boards.greenhouse.io/cloudflare/jobs/8245211",
    ]);
    expect(posted()?.get("authenticity_token")).toBe("tok-123");
    expect(posted()?.get("first_name")).toBe("Ada");
    expect(posted()?.get("job_application[answers_attributes][0][answer_text]")).toBe("Small browsers.");
    expect((posted()?.get("resume") as File).name).toBe("ada.pdf");
  });

  it("does not count a page without a confirmation, and never retries", async () => {
    const { fetchImpl, calls } = mock(() => new Response("<p>Something went wrong.</p>", { status: 200 }));
    const result = await submitGreenhouseApplication({ url: "https://job-boards.greenhouse.io/cloudflare/jobs/8245211", job: JOB, profile: PROFILE, fetchImpl });
    expect(result.submitted).toBe(false);
    expect(result.notes).toContain("does not count");
    expect(calls.filter((call) => call.startsWith("POST"))).toHaveLength(1);
  });
});
