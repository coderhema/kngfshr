import { describe, expect, it } from "vitest";

import { DecisionError } from "./parse.js";
import { FallbackDecisionClient } from "./session.js";
import type { DecisionClient, DecisionRequest } from "./types.js";

const REQUEST: DecisionRequest = {
  state: { listing: "Intern" },
  questions: { eligible: { type: "noul", instructions: "Can they apply?" } },
};

describe("FallbackDecisionClient", () => {
  it("logs one auth failure and uses the next provider for the session", async () => {
    const calls: string[] = [];
    const logs: string[] = [];
    const client = new FallbackDecisionClient({
      providers: [
        { name: "jev", client: failing("jev", calls) },
        { name: "openrouter", client: answering("openrouter", calls) },
      ],
      log: (message) => logs.push(message),
    });
    const [first, second] = await Promise.all([client.decide(REQUEST), client.decide(REQUEST)]);
    expect(first.eligible).toMatchObject({ type: "noul", noul: 0.9 });
    expect(second.eligible).toMatchObject({ type: "noul", noul: 0.9 });
    expect(logs).toEqual(["Jev rejected the API key. Using OpenRouter for this session."]);

    calls.length = 0;
    await client.decide(REQUEST);
    await client.decide(REQUEST);
    expect(calls.every((name) => name === "openrouter")).toBe(true);
    expect(logs).toHaveLength(1);
  });

  it("logs once when every provider rejects the key", async () => {
    const logs: string[] = [];
    const client = new FallbackDecisionClient({
      providers: [{ name: "jev", client: failing("jev", []) }],
      log: (message) => logs.push(message),
    });
    await expect(client.decide(REQUEST)).rejects.toMatchObject({ code: "auth" });
    await expect(client.decide(REQUEST)).rejects.toMatchObject({ code: "auth" });
    expect(logs).toEqual(["Jev rejected the API key. Scoring uses the local rules for this session."]);
  });

  it("keeps the current provider when the error is not auth", async () => {
    const calls: string[] = [];
    const client = new FallbackDecisionClient({
      providers: [
        {
          name: "jev",
          client: {
            async decide() {
              calls.push("jev");
              throw new DecisionError("The decision API could not be reached.", "transport");
            },
          },
        },
        { name: "openrouter", client: answering("openrouter", calls) },
      ],
      log: () => {
        throw new Error("auth log should not run");
      },
    });
    await expect(client.decide(REQUEST)).rejects.toThrow("could not be reached");
    await expect(client.decide(REQUEST)).rejects.toThrow("could not be reached");
    expect(calls).toEqual(["jev", "jev"]);
  });
});

function failing(name: string, calls: string[]): DecisionClient {
  return {
    async decide() {
      calls.push(name);
      throw new DecisionError("The decision API rejected the key (HTTP 401).", "auth");
    },
  };
}

function answering(name: string, calls: string[]): DecisionClient {
  return {
    async decide() {
      calls.push(name);
      return { eligible: { type: "noul", noul: 0.9 } };
    },
  };
}
