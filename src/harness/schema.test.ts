import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { applyProposal } from "./apply-proposal.js";
import { loadQuerySet, overlappingQueries } from "./query-sets.js";
import { proposePatch } from "./propose.js";
import { reviewProposal } from "./schema.js";

describe("proposal schema", () => {
  it("accepts board rows, domains, and thresholds inside the hard limits", () => {
    const reviewed = reviewProposal({
      thresholds: { recencyDays: 45, relevanceCutoff: 2, fanoutLimit: 24 },
      boardRows: [{ name: "Stripe", kind: "greenhouse", slug: "stripe", host: "stripe.com" }],
      includeDomains: [{ company: "Stripe", hosts: ["boards.greenhouse.io"] }],
    });
    expect(reviewed.ok).toBe(true);
  });

  it("rejects another file before the patch can be scored", () => {
    const reviewed = reviewProposal({
      files: ["src/bot.ts"],
      thresholds: { fanoutLimit: 20 },
    });
    expect(reviewed.ok).toBe(false);
    if (!reviewed.ok) expect(reviewed.reason).toContain("src/bot.ts");
  });

  it("rejects a looser relevance cutoff, a longer recency window, and a secret", () => {
    expect(reviewProposal({ thresholds: { relevanceCutoff: 1 } }).ok).toBe(false);
    expect(reviewProposal({ thresholds: { recencyDays: 90 } }).ok).toBe(false);
    expect(reviewProposal({ thresholds: { fanoutLimit: 10 }, notes: "loosen location" }).ok).toBe(false);
    const secret = reviewProposal({ sources: ["nvapi-secret-value.example"] });
    expect(secret.ok).toBe(false);
    if (!secret.ok) expect(secret.reason).toContain("secret");
  });

  it("writes only allowlisted data files", () => {
    const reviewed = reviewProposal({
      boardRows: [{ name: "Stripe", kind: "greenhouse", slug: "stripe", host: "https://stripe.com/jobs" }],
      employerNames: [{ phrase: "acme widgets", label: "Acme Widgets" }],
      queryTemplates: ["software engineer"],
      sources: ["https://jobs.example/search"],
      thresholds: { fanoutLimit: 12 },
    });
    if (!reviewed.ok) throw new Error(reviewed.reason);
    const root = mkdtempSync(join(tmpdir(), "harness-apply-"));
    const written = applyProposal(root, reviewed.proposal);
    expect(written.every((file) => file.startsWith("data/"))).toBe(true);
    expect(written).not.toContain("src/bot.ts");
    const board = JSON.parse(readFileSync(join(root, "data/board-rows.json"), "utf8")) as { host: string }[];
    expect(board[0]?.host).toBe("stripe.com");
    expect(readFileSync(join(root, "data/search-sources.json"), "utf8")).toContain("jobs.example");
  });
});

describe("query sets", () => {
  it("keeps tuning and held-out queries disjoint", () => {
    const tuning = loadQuerySet("tuning");
    const heldout = loadQuerySet("heldout");
    expect(tuning.length).toBe(7);
    expect(heldout.length).toBe(8);
    expect(overlappingQueries(tuning, heldout)).toEqual([]);
    expect(tuning).toContain("Bloomberg jobs");
    expect(heldout).toContain("KPMG consultant");
  });
});

describe("NVIDIA NIM proposal", () => {
  it("sends the configured model and does not return the API key", async () => {
    let seen = "";
    const raw = await proposePatch({
      failureReport: "Bloomberg jobs: kept=0",
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      apiKey: "nvapi-test-secret",
      fetchImpl: async (_url, init) => {
        seen = `${String(_url)} ${typeof init?.body === "string" ? init.body : ""}`;
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer nvapi-test-secret");
        return Response.json({
          choices: [{ message: { content: "{\"thresholds\":{\"fanoutLimit\":20}}" } }],
        });
      },
    });
    expect(seen).toContain("https://integrate.api.nvidia.com/v1/chat/completions");
    expect(seen).toContain("nvidia/nemotron-3.5-super-vl-120b-a12b");
    expect(JSON.stringify(raw)).not.toContain("nvapi-test-secret");
    expect(reviewProposal(raw).ok).toBe(true);
  });
});
