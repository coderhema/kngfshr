import { describe, expect, it, vi } from "vitest";

import { TinyFishClient } from "./client.js";
import { TregClient, tregErrorText } from "./treg.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const TREG_SEARCH = {
  output: { results: [{ title: "Data Analyst Intern", url: "https://ng.prosple.com/x", snippet: "Lagos" }] },
  _treg: { charged_micro: 150 },
};
const TREG_PAGE = { output: { pages: [{ markdown: "# Open Positions (17)" }] } };

function tregFetch(calls: Array<{ url: string; headers: Record<string, string>; body: string }>) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? "") });
    return String(url).endsWith("treg.web.search") ? json(TREG_SEARCH) : json(TREG_PAGE);
  });
}

describe("treg fallback for TinyFish Search and Fetch", () => {
  it("searches treg when TinyFish errors, with a cost cap and TinyFish excluded", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const treg = new TregClient({ token: "t0ken", fetchImpl: tregFetch(calls) as unknown as typeof fetch });
    const tinyfish = new TinyFishClient({
      apiKey: "k",
      treg,
      fetchImpl: (async () => json({ error: { code: "BLOCKED", message: "no" } }, 503)) as unknown as typeof fetch,
    });
    const hits = await tinyfish.search({ query: "data analyst internship Lagos", purpose: "jobs" } as never);
    expect(hits.map((hit) => hit.url)).toEqual(["https://ng.prosple.com/x"]);
    expect(calls[0]?.url).toBe("https://treg.to/call/treg.web.search");
    expect(calls[0]?.headers["X-Treg-Route-Max-Cost"]).toBe("0.02");
    expect(calls[0]?.headers["X-Treg-Route-Exclude"]).toBe("tinyfish");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ q: "data analyst internship Lagos" });
  });

  it("searches treg when TinyFish returns nothing", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const treg = new TregClient({ token: "t0ken", fetchImpl: tregFetch(calls) as unknown as typeof fetch });
    const tinyfish = new TinyFishClient({ apiKey: "k", treg, fetchImpl: (async () => json({ results: [] })) as unknown as typeof fetch });
    const hits = await tinyfish.search({ query: "nurse Accra", purpose: "jobs" } as never);
    expect(hits).toHaveLength(1);
  });

  it("reads a page through treg when TinyFish Fetch fails", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const treg = new TregClient({ token: "t0ken", fetchImpl: tregFetch(calls) as unknown as typeof fetch });
    const tinyfish = new TinyFishClient({ apiKey: "k", treg, fetchImpl: (async () => json({ error: "down" }, 502)) as unknown as typeof fetch });
    const page = await tinyfish.readPosting("https://jobs.ashbyhq.com/revenuecat");
    expect(page?.text).toContain("Open Positions");
    expect(calls[0]?.url).toBe("https://treg.to/call/treg.web.extract");
  });

  it("stays off without a token", async () => {
    const tinyfish = new TinyFishClient({
      apiKey: "k",
      treg: new TregClient({ token: "" }),
      fetchImpl: (async () => json({ results: [] })) as unknown as typeof fetch,
    });
    expect(await tinyfish.search({ query: "x", purpose: "jobs" } as never)).toEqual([]);
  });

  it("never puts the token in an error", async () => {
    const treg = new TregClient({
      token: "s3cret-token",
      fetchImpl: (async () => new Response("bad s3cret-token", { status: 401 })) as unknown as typeof fetch,
    });
    await expect(treg.search("x")).rejects.toThrow(/\[redacted\]/);
    await expect(treg.search("x")).rejects.not.toThrow(/s3cret-token/);
  });

  it("puts treg's error code first so a short report line still says why", () => {
    expect(tregErrorText(402, JSON.stringify({ detail: { error: "insufficient_balance", message: "Balance too low", balance_micro: 0 } }))).toBe(
      "402 insufficient_balance (top up treg): Balance too low",
    );
    expect(tregErrorText(401, JSON.stringify({ detail: "not authenticated" }))).toBe("401 (check TREG_TOKEN): not authenticated");
    expect(tregErrorText(503, "upstream down")).toBe("503: upstream down");
  });

  it("skips treg for a while after it refuses the balance", async () => {
    const fetchImpl = vi.fn(async () => json({ detail: { error: "insufficient_balance" } }, 402));
    const treg = new TregClient({ token: "tok-123456", fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(treg.search("x")).rejects.toThrow(/402 insufficient_balance/);
    await expect(treg.extract("https://example.com")).rejects.toThrow(/skipped: 402 insufficient_balance/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
