import { describe, expect, it } from "vitest";

import type { Profile } from "../types.js";
import { applicationGoal, applyBlocker, blockerSentence, interpretRun, missingAnswerLabels, readApplicationResult, skipsSignIn, stepFailureText, studentStopText } from "./apply.js";

const profile: Profile = {
  userJid: "15550002222@s.whatsapp.net",
  name: "Ada Lovelace",
  email: "ada@university.edu",
  phone: "+2348012345678",
  cvUrl: "https://example.com/ada.pdf",
  skills: "python, sql",
  education: "bsc",
  studyYear: null,
  field: "nursing",
  basedCountry: "NG",
  nationality: "NG",
  workAuth: "unknown",
  wantsRemote: null,
  experience: "Intern, City Hospital. Supported the ward team.",
  cvToken: "",
  cvFileName: "",
  cvMime: "",
  updatedAt: 1,
};

describe("applicationGoal", () => {
  it("includes the student details and tells the agent to submit", () => {
    const goal = applicationGoal(profile, { title: "Ward nurse", url: "https://boards.greenhouse.io/acme/jobs/9" });
    expect(goal).toContain("Ada Lovelace");
    expect(goal).toContain("ada@university.edu");
    expect(goal).toContain("https://example.com/ada.pdf");
    expect(goal).toContain("submit");
    expect(goal).toContain("Do not invent");
    expect(goal).toContain("Intern, City Hospital");
  });

  it("describes an upload, a pasted link, and a file that stays on this machine", () => {
    const job = { title: "Ward nurse", url: "https://boards.greenhouse.io/acme/jobs/9" };
    const upload = applicationGoal(profile, job, { mode: "upload", url: "https://cv.example.com/cv/abc" });
    expect(upload).toContain("https://cv.example.com/cv/abc");
    expect(upload.toLowerCase()).toContain("upload");
    expect(upload.toLowerCase()).toContain("paste that same url");
    const marked = applicationGoal(profile, job, { mode: "upload", url: "https://cv.example.com/cv/abc" }, {}, { uploadField: true });
    expect(marked).toContain("CV upload field");
    expect(marked.toLowerCase()).toContain("paste that same url");
    const linked = applicationGoal({ ...profile, links: "https://linkedin.com/in/ada" }, job);
    expect(linked).toContain("https://linkedin.com/in/ada");

    const link = applicationGoal(profile, job, { mode: "link", url: "https://example.com/ada.pdf" });
    expect(link).toContain("https://example.com/ada.pdf");
    expect(link.toLowerCase()).toContain("do not invent a file");

    const local = applicationGoal(
      { ...profile, cvUrl: "", cvToken: "ab".repeat(16) },
      job,
      { mode: "local" },
    );
    expect(local.toLowerCase()).toContain("attached to this fill");
    expect(local.toLowerCase()).toContain("do not say that no cv file or link is available");
  });
});

describe("interpretRun", () => {
  it("waits while a run is in progress", () => {
    expect(interpretRun({ runId: "run-1", status: "RUNNING" })).toEqual({ kind: "pending" });
    expect(interpretRun({ runId: "run-1", status: "PENDING" })).toEqual({ kind: "pending" });
  });

  it("reads a structured submission result, including a nested result object", () => {
    expect(
      interpretRun({
        runId: "run-1",
        status: "COMPLETED",
        result: { submitted: true, confirmation: "Application received", notes: "" },
      }),
    ).toEqual({ kind: "done", status: "submitted", summary: "Application received" });

    expect(
      interpretRun({
        runId: "run-1",
        status: "COMPLETED",
        result: { result: { submitted: false, confirmation: "", notes: "Login wall" } },
      }),
    ).toEqual({ kind: "done", status: "failed", summary: "Login wall" });

    expect(readApplicationResult({ result: "plain text" }).confirmation).toBe("plain text");
  });

  it("maps failed and cancelled runs", () => {
    expect(interpretRun({ runId: "run-1", status: "FAILED", errorMessage: "Browser crashed" })).toEqual({
      kind: "done",
      status: "failed",
      summary: "Browser crashed",
    });
    expect(interpretRun({ runId: "run-1", status: "CANCELLED" }).kind).toBe("done");
    expect(
      interpretRun({ runId: "run-1", status: "COMPLETED", result: { notes: "unclear" } }),
    ).toMatchObject({ status: "failed" });
  });

  it("pauses for confirm or one screening question, and names the failed step", () => {
    expect(
      interpretRun({
        runId: "run-1",
        status: "COMPLETED",
        result: { submitted: false, ready: true, confirmation: "Filled. Waiting for confirm.", notes: "", step: "confirm" },
      }),
    ).toEqual({ kind: "ready", summary: "Filled. Waiting for confirm." });
    expect(
      interpretRun({
        runId: "run-1",
        status: "COMPLETED",
        result: { submitted: false, asks: [{ label: "Work authorization", options: ["Yes", "No"] }], notes: "asked" },
      }),
    ).toEqual({ kind: "ask", label: "Work authorization", options: ["Yes", "No"] });
    expect(stepFailureText("upload_cv", "The form requires a CV file.")).toContain("Uploading the CV failed");
    expect(stepFailureText("upload_cv", "The form requires a CV file.")).toContain("Reply retry");
  });

  it("recognises a login, captcha, or account wall", () => {
    expect(applyBlocker({ confirmation: "Please solve the captcha", notes: "", screenshot: "" })).toBe("captcha");
    expect(applyBlocker({ confirmation: "", notes: "Create an account to continue", screenshot: "" })).toBe("account");
    expect(applyBlocker({ confirmation: "Login wall", notes: "", screenshot: "" })).toBe("login");
    expect(applyBlocker({ confirmation: "Application received", notes: "", screenshot: "" })).toBeNull();
    expect(blockerSentence("captcha")).toContain("captcha");
  });

  it("turns filler reasoning into the missing fields and skips sign-in on public boards", () => {
    const notes = "Per the task instructions, no CV file or link is available. The form requires a phone, an address, a salary, and a notice period.";
    expect(missingAnswerLabels(notes)).toEqual(["Phone", "Address", "Salary", "Notice period", "CV"]);
    expect(studentStopText(notes)).toContain("Phone");
    expect(studentStopText(notes)).not.toContain("Per the task");
    expect(
      interpretRun({
        runId: "run-1",
        status: "COMPLETED",
        result: { submitted: false, confirmation: "", notes, screenshot: "" },
      }),
    ).toMatchObject({ kind: "needs", labels: ["Phone", "Address", "Salary", "Notice period", "CV"] });
    expect(skipsSignIn("https://jobs.ashbyhq.com/netic/d9bcb6a2")).toBe(true);
    expect(skipsSignIn("https://boards.greenhouse.io/acme/jobs/9")).toBe(true);
    expect(skipsSignIn("https://jobs.lever.co/acme/1")).toBe(true);
    expect(skipsSignIn("https://apply.workable.com/kuda")).toBe(false);
    expect(skipsSignIn("https://nvidia.wd5.myworkdayjobs.com/job/1")).toBe(false);
  });
});
