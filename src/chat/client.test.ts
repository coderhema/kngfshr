import { describe, expect, it } from "vitest";

import { ChatError, HttpChatClient } from "./client.js";
import type { ChatToolDefinition } from "./types.js";

const TOOLS: ChatToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "search_jobs",
      description: "Search",
      strict: true,
      parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    },
  },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("HttpChatClient", () => {
  it("calls Cerebras first, then the Cerebras fallback model, then OpenRouter", async () => {
    const seen: Array<{ url: string; authorization: string | null; body: Record<string, unknown> }> = [];
    const client = new HttpChatClient({
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "sk-or-test",
      model: "gpt-oss-120b",
      fallbackModel: "qwen-3.8-27b",
      openRouterModel: "openai/gpt-4o-mini",
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        seen.push({
          url: String(url),
          authorization: new Headers(init?.headers).get("authorization"),
          body,
        });
        if (seen.length < 3) return jsonResponse({ error: "busy" }, seen.length === 1 ? 500 : 503);
        return jsonResponse({
          choices: [{ message: { role: "assistant", content: "Check Lagos first ✨" } }],
        });
      },
    });
    const completion = await client.complete({
      messages: [{ role: "user", content: "nursing in Lagos" }],
      tools: TOOLS,
    });
    expect(completion.content).toBe("Check Lagos first ✨");
    expect(seen.map((call) => call.body.model)).toEqual(["gpt-oss-120b", "qwen-3.8-27b", "openai/gpt-4o-mini"]);
    expect(seen[0]?.url).toBe("https://api.cerebras.ai/v1/chat/completions");
    expect(seen[0]?.authorization).toBe("Bearer csk-test");
    expect(seen[1]?.url).toBe("https://api.cerebras.ai/v1/chat/completions");
    expect(seen[2]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(seen[2]?.authorization).toBe("Bearer sk-or-test");
    expect(seen[0]?.body.reasoning_effort).toBe("low");
    expect(seen[1]?.body.reasoning_effort).toBe("none");
    expect(seen[2]?.body.reasoning_effort).toBeUndefined();
    expect(seen[0]?.body.max_tokens).toBe(4096);
    expect(seen[0]?.body.response_format).toBeUndefined();
    expect(seen[0]?.body.tool_choice).toBe("auto");
    expect(seen[2]?.body.reasoning_effort).toBeUndefined();
    const tools = seen[0]?.body.tools as Array<{ function: { name: string } }>;
    expect(tools[0]?.function.name).toBe("search_jobs");
  });

  it("treats an empty Cerebras reply as a failure and tries the fallback model", async () => {
    const failures: string[] = [];
    const models: string[] = [];
    const client = new HttpChatClient({
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "sk-or-test",
      model: "gpt-oss-120b",
      fallbackModel: "qwen-3.8-27b",
      openRouterModel: "openai/gpt-4o-mini",
      onFailure: (message) => failures.push(message),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model?: string };
        models.push(body.model ?? "");
        if (models.length === 1) {
          return jsonResponse({ choices: [{ message: { content: null } }] });
        }
        return jsonResponse({
          choices: [{ message: { content: [{ type: "text", text: "Hey, what are you looking for?" }] } }],
        });
      },
    });
    const completion = await client.complete({ messages: [{ role: "user", content: "Hello" }], tools: [] });
    expect(completion.content).toBe("Hey, what are you looking for?");
    expect(models).toEqual(["gpt-oss-120b", "qwen-3.8-27b"]);
    expect(failures[0]).toContain("HTTP 200");
    expect(failures[0]).toContain("empty content");
  });

  it("uses message.content when a reasoning field is also present", async () => {
    const models: string[] = [];
    const client = new HttpChatClient({
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "",
      model: "gpt-oss-120b",
      fallbackModel: "qwen-3.8-27b",
      openRouterModel: "openai/gpt-4o-mini",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model?: string };
        models.push(body.model ?? "");
        return jsonResponse({
          choices: [{ message: { content: "Hey, what role are you after?", reasoning: "The student said hello." } }],
        });
      },
    });
    const completion = await client.complete({ messages: [{ role: "user", content: "Hello" }], tools: [] });
    expect(completion.content).toBe("Hey, what role are you after?");
    expect(models).toEqual(["gpt-oss-120b"]);
  });

  it("does not speak a reasoning-only reply and tries the next model", async () => {
    const failures: string[] = [];
    const client = new HttpChatClient({
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "",
      model: "gpt-oss-120b",
      fallbackModel: "qwen-3.8-27b",
      openRouterModel: "",
      onFailure: (message) => failures.push(message),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model?: string };
        if (body.model === "gpt-oss-120b") {
          return jsonResponse({
            choices: [{ message: { content: null, reasoning: "thinking about hello" } }],
          });
        }
        return jsonResponse({ choices: [{ message: { content: "Hey. Tell me the city.", reasoning: "short" } }] });
      },
    });
    const completion = await client.complete({ messages: [{ role: "user", content: "Hello" }], tools: [] });
    expect(completion.content).toBe("Hey. Tell me the city.");
    expect(failures[0]).toContain("HTTP 200");
    expect(failures[0]).toContain("thinking about hello");
    expect(failures[0]).not.toContain("csk-test");
  });

  it("logs a Cerebras HTTP error before OpenRouter", async () => {
    const failures: string[] = [];
    const client = new HttpChatClient({
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "sk-or-test",
      model: "gpt-oss-120b",
      fallbackModel: "gpt-oss-120b",
      openRouterModel: "openai/gpt-4o-mini",
      onFailure: (message) => failures.push(message),
      fetchImpl: async (url) => {
        if (String(url).includes("cerebras")) return jsonResponse({ error: { message: "model not found" } }, 404);
        return jsonResponse({ choices: [{ message: { content: "Still here." } }] });
      },
    });
    const completion = await client.complete({ messages: [{ role: "user", content: "Hello" }], tools: [] });
    expect(completion.content).toBe("Still here.");
    expect(failures[0]).toContain("Chat Cerebras model gpt-oss-120b failed: HTTP 404");
    expect(failures[0]).toContain("model not found");
    expect(failures[0]).not.toContain("csk-test");
  });

  it("stops after the last provider fails", async () => {
    const client = new HttpChatClient({
      cerebrasApiKey: "",
      openRouterApiKey: "sk-or-test",
      model: "gpt-oss-120b",
      fallbackModel: "qwen-3.8-27b",
      openRouterModel: "openai/gpt-4o-mini",
      fetchImpl: async () => jsonResponse({ error: "no" }, 401),
    });
    await expect(client.complete({ messages: [{ role: "user", content: "hi" }], tools: [] })).rejects.toBeInstanceOf(ChatError);
  });

  it("sends a strict JSON schema without tools when the CV read asks for one", async () => {
    let body: Record<string, unknown> = {};
    const client = new HttpChatClient({
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "",
      model: "gpt-oss-120b",
      fallbackModel: "qwen-3.8-27b",
      openRouterModel: "",
      fetchImpl: async (_url, init) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({ choices: [{ message: { content: "{\"name\":\"\"}" } }] });
      },
    });
    const schema = {
      type: "object",
      additionalProperties: false,
      properties: { name: { type: "string" } },
      required: ["name"],
    };
    await client.complete({
      messages: [{ role: "user", content: "Ada" }],
      tools: TOOLS,
      responseFormat: { type: "json_schema", json_schema: { name: "cv_fields", strict: true, schema } },
    });
    expect(body.temperature).toBe(0);
    expect(body.tools).toBeUndefined();
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "cv_fields", strict: true, schema },
    });
    expect(body.reasoning_effort).toBe("low");
  });
});
