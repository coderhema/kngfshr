import { describe, expect, it } from "vitest";

import { fetchGreenhouseJob, greenhouseJobFromUrl, requiredQuestionLabels } from "./greenhouse.js";

describe("greenhouseJobFromUrl", () => {
  it("reads the board and job id from every Greenhouse link shape", () => {
    expect(greenhouseJobFromUrl("https://boards.greenhouse.io/cloudflare/jobs/8245211?gh_jid=8245211")).toEqual({ board: "cloudflare", jobId: "8245211" });
    expect(greenhouseJobFromUrl("https://job-boards.greenhouse.io/cloudflare/jobs/8245211")).toEqual({ board: "cloudflare", jobId: "8245211" });
    expect(greenhouseJobFromUrl("https://boards.greenhouse.io/embed/job_app?for=cloudflare&token=8245211")).toEqual({ board: "cloudflare", jobId: "8245211" });
  });

  it("ignores links that are not one Greenhouse job", () => {
    expect(greenhouseJobFromUrl("https://example.com/cloudflare/jobs/1")).toBeNull();
    expect(greenhouseJobFromUrl("https://boards.greenhouse.io/cloudflare")).toBeNull();
    expect(greenhouseJobFromUrl("not a url")).toBeNull();
  });
});

describe("fetchGreenhouseJob", () => {
  const body = {
    id: 8245211,
    title: "Software Engineer Intern",
    location: { name: "London, UK" },
    absolute_url: "https://job-boards.greenhouse.io/cloudflare/jobs/8245211",
    updated_at: "2026-12-01T10:00:00Z",
    content: "<p>Join the team.</p>",
    questions: [
      { label: "First name", required: true, fields: [{ name: "first_name", type: "input_text" }] },
      { label: "Resume", required: true, fields: [{ name: "resume", type: "input_file" }] },
      { label: "LinkedIn", required: false, fields: [{ name: "urls[LinkedIn]", type: "input_text" }] },
    ],
  };

  it("calls the public board API and reads the job and its questions", async () => {
    const seen: string[] = [];
    const job = await fetchGreenhouseJob(
      { board: "cloudflare", jobId: "8245211" },
      {
        fetchImpl: (async (input: string | URL | Request) => {
          seen.push(String(input));
          return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
        }) as typeof fetch,
      },
    );
    expect(seen).toEqual(["https://boards-api.greenhouse.io/v1/boards/cloudflare/jobs/8245211?questions=true"]);
    expect(job).toMatchObject({ title: "Software Engineer Intern", location: "London, UK" });
    expect(job?.questions).toHaveLength(3);
    expect(requiredQuestionLabels(job!)).toEqual(["First name", "Resume"]);
  });

  it("returns null when the API refuses or the network fails", async () => {
    const notFound = await fetchGreenhouseJob({ board: "x", jobId: "1" }, { fetchImpl: (async () => new Response("nope", { status: 404 })) as typeof fetch });
    expect(notFound).toBeNull();
    const broken = await fetchGreenhouseJob(
      { board: "x", jobId: "1" },
      {
        fetchImpl: (async () => {
          throw new Error("offline");
        }) as typeof fetch,
      },
    );
    expect(broken).toBeNull();
  });
});
