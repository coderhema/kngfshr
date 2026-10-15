import { describe, expect, it } from "vitest";

import { HttpDecisionClient } from "./client.js";
import { DecisionError } from "./parse.js";

const RESPONSE = {
  answers: {
    eligible: { type: "noul", noul: 0.96 },
    kind: {
      type: "choice",
      choice: "internship",
      confidence: 0.75,
      probabilities: { internship: 0.84, job: 0.16 },
    },
    level: {
      type: "score",
      score: 1.99,
      confidence: 0.99,
      legend: { "0": "Mismatch", "1": "Unclear", "2": "Acceptable", "3": "Exact" },
      probabilities: { "0": 0, "1": 0.01, "2": 0.99 },
    },
  },
  model: "microsoft-decision-1",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("HttpDecisionClient", () => {
  it("posts the Decisions request to OpenRouter", async () => {
    const seen: Array<{ url: string; authorization: string | null; body: unknown }> = [];
    const client = new HttpDecisionClient({
      provider: "openrouter",
      apiKey: "sk-test",
      model: "microsoft/microsoft-decision-1",
      fetchImpl: async (url, init) => {
        seen.push({
          url: String(url),
          authorization: new Headers(init?.headers).get("authorization"),
          body: JSON.parse(String(init?.body)),
        });
        return jsonResponse(RESPONSE);
      },
    });
    const answers = await client.decide({
      state: { listing: "Intern" },
      questions: {
        eligible: { type: "noul", instructions: "Can they apply?" },
      },
    });
    expect(seen[0]?.url).toBe("https://openrouter.ai/api/alpha/decisions");
    expect(seen[0]?.authorization).toBe("Bearer sk-test");
    expect(seen[0]?.body).toMatchObject({
      model: "microsoft/microsoft-decision-1",
      state: { listing: "Intern" },
      questions: { eligible: { type: "noul", instructions: "Can they apply?" } },
    });
    expect(answers.eligible).toEqual({ type: "noul", noul: 0.96 });
    expect(answers.kind).toMatchObject({ type: "choice", choice: "internship", confidence: 0.75 });
    expect(answers.level).toMatchObject({ type: "score", score: 1.99 });
  });

  it("posts to the Foundry systemone endpoint with an api-key header", async () => {
    const seen: Array<{ url: string; apiKey: string | null; model: string }> = [];
    const client = new HttpDecisionClient({
      provider: "foundry",
      apiKey: "foundry-key",
      model: "pi-decision-1",
      endpoint: "https://example.cognitiveservices.azure.com/",
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        seen.push({ url: String(url), apiKey: new Headers(init?.headers).get("api-key"), model: body.model });
        return jsonResponse(RESPONSE);
      },
    });
    await client.decide({ state: "Intern", questions: { eligible: { type: "noul", instructions: "Can they apply?" } } });
    expect(seen[0]).toEqual({
      url: "https://example.cognitiveservices.azure.com/providers/microsoft/v1/systemone",
      apiKey: "foundry-key",
      model: "pi-decision-1",
    });
  });

  it("retries a 429 or 529 once and rejects other HTTP errors", async () => {
    let calls = 0;
    const client = new HttpDecisionClient({
      provider: "openrouter",
      apiKey: "sk-test",
      model: "microsoft/microsoft-decision-1",
      sleep: async () => {},
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse(calls === 1 ? { error: "slow" } : RESPONSE, calls === 1 ? 429 : 200);
      },
    });
    await expect(
      client.decide({ state: "x", questions: { eligible: { type: "noul", instructions: "Yes?" } } }),
    ).resolves.toMatchObject({ eligible: { noul: 0.96 } });
    expect(calls).toBe(2);

    let overloaded = 0;
    const busy = new HttpDecisionClient({
      provider: "jev",
      apiKey: "apikey_test",
      model: "jev-latest",
      sleep: async () => {},
      fetchImpl: async () => {
        overloaded += 1;
        return jsonResponse(overloaded === 1 ? { error: "overloaded" } : RESPONSE, overloaded === 1 ? 529 : 200);
      },
    });
    await expect(
      busy.decide({ state: "x", questions: { eligible: { type: "noul", instructions: "Yes?" } } }),
    ).resolves.toMatchObject({ eligible: { noul: 0.96 } });
    expect(overloaded).toBe(2);

    const broken = new HttpDecisionClient({
      provider: "openrouter",
      apiKey: "sk-test",
      model: "microsoft/microsoft-decision-1",
      fetchImpl: async () => jsonResponse({}, 401),
    });
    await expect(
      broken.decide({ state: "x", questions: { eligible: { type: "noul", instructions: "Yes?" } } }),
    ).rejects.toBeInstanceOf(DecisionError);
  });

  it("posts choice, score, and noul questions to the TypeSafe systemone endpoint", async () => {
    const seen: Array<{ url: string; authorization: string | null; body: { model: string; state: unknown; questions: Record<string, { criteria?: unknown }> } }> = [];
    const client = new HttpDecisionClient({
      provider: "jev",
      apiKey: "apikey_test",
      model: "jev-latest",
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          model: string;
          state: unknown;
          questions: Record<string, { criteria?: unknown }>;
        };
        seen.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization"), body });
        return jsonResponse({
          model: "jev-1.13.0",
          answers: {
            route: { type: "choice", choice: "internship", confidence: 0.99, probabilities: { internship: 0.99, job: 0.01 } },
            urgency: { type: "score", score: 3, confidence: 1, probabilities: { "0": 0, "3": 1 }, legend: { "0": "Low", "3": "High" } },
            eligible: { type: "noul", noul: 0.95 },
          },
          usage: { input_tokens: 280, output_tokens: 20 },
        });
      },
    });
    const answers = await client.decide({
      state: { listing: "Intern" },
      questions: {
        route: { type: "choice", instructions: "Which type?", criteria: { internship: "Intern", job: "Job" } },
        urgency: { type: "score", instructions: "How urgent?", criteria: ["Low", "Mid", "High", "Now"] },
        eligible: {
          type: "noul",
          instructions: "Can they apply?",
          criteria: { true: "They can apply.", false: "They should not apply." },
        },
      },
    });
    expect(seen[0]?.url).toBe("https://api.typesafe.ai/v1/systemone");
    expect(seen[0]?.authorization).toBe("Bearer apikey_test");
    expect(seen[0]?.body.model).toBe("jev-latest");
    expect(seen[0]?.body.questions.eligible?.criteria).toEqual({
      true: "They can apply.",
      false: "They should not apply.",
    });
    expect(answers.route).toMatchObject({ type: "choice", choice: "internship" });
    expect(answers.urgency).toMatchObject({ type: "score", score: 3 });
    expect(answers.eligible).toEqual({ type: "noul", noul: 0.95 });

    const custom = new HttpDecisionClient({
      provider: "jev",
      apiKey: "apikey_test",
      model: "jev-latest",
      endpoint: "https://example.test/v1/systemone/",
      fetchImpl: async (url) => {
        seen.push({ url: String(url), authorization: null, body: { model: "", state: null, questions: {} } });
        return jsonResponse({ model: "jev-1.13.0", answers: { eligible: { type: "noul", noul: 0.5 } }, usage: { input_tokens: 1, output_tokens: 1 } });
      },
    });
    await custom.decide({ state: "x", questions: { eligible: { type: "noul", instructions: "Yes?" } } });
    expect(seen.at(-1)?.url).toBe("https://example.test/v1/systemone");

    const over = new HttpDecisionClient({
      provider: "jev",
      apiKey: "apikey_test",
      model: "jev-latest",
      fetchImpl: async () => jsonResponse({ code: "max_tokens_exceeded" }, 400),
    });
    await expect(
      over.decide({ state: "short", questions: { eligible: { type: "noul", instructions: "Yes?" } } }),
    ).rejects.toThrow("64k token budget");
  });
});
