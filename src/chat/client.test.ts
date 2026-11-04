import { describe, expect, it } from "vitest";

import { ChatError, HttpChatClient, LLM_MODEL, NVIDIA_MODEL, OPENROUTER_FREE_MODELS, PRIMARY_COOLDOWN_MS } from "./client.js";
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
  it("tries LLM_MODEL first on NIM, falls to the NVIDIA model, and skips a down primary for a while", async () => {
    const seen: Array<{ url: string; model: unknown; kwargs: unknown }> = [];
    let now = 1_000;
    const client = new HttpChatClient({
      nvidiaApiKey: "nvapi-test",
      cerebrasApiKey: "",
      openRouterApiKey: "",
      model: "qwen-3.8-27b",
      fallbackModel: "gpt-oss-120b",
      openRouterModel: "",
      llmModel: LLM_MODEL,
      now: () => now,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        seen.push({ url: String(url), model: body.model, kwargs: body.chat_template_kwargs });
        if (body.model === LLM_MODEL) return jsonResponse({ error: "queued" }, 504);
        return jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" } }] });
      },
    });
    const ask = () => client.complete({ messages: [{ role: "user", content: "hi" }], tools: [] });
    expect((await ask()).content).toBe("ok");
    expect(seen.map((call) => call.model)).toEqual([LLM_MODEL, NVIDIA_MODEL]);
    expect(seen[0]?.url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect(seen[0]?.kwargs).toEqual({ enable_thinking: false });
    await ask();
    expect(seen.map((call) => call.model)).toEqual([LLM_MODEL, NVIDIA_MODEL, NVIDIA_MODEL]);
    now += PRIMARY_COOLDOWN_MS + 1;
    await ask();
    expect(seen.at(-2)?.model).toBe(LLM_MODEL);
  });

  it("sends LLM_MODEL to a custom LLM_BASE_URL with the OpenRouter key", async () => {
    const seen: Array<{ url: string; auth: string | null; model: unknown }> = [];
    const client = new HttpChatClient({
      cerebrasApiKey: "",
      openRouterApiKey: "sk-or-test",
      model: "m",
      fallbackModel: "",
      openRouterModel: "openai/gpt-4o-mini",
      llmModel: LLM_MODEL,
      llmBaseUrl: "https://openrouter.ai/api/v1/",
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), model: body.model });
        return jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" } }] });
      },
    });
    await client.complete({ messages: [{ role: "user", content: "hi" }], tools: [] });
    expect(seen).toEqual([{ url: "https://openrouter.ai/api/v1/chat/completions", auth: "Bearer sk-or-test", model: LLM_MODEL }]);
  });

  it("calls NVIDIA, then OpenRouter, then Cerebras", async () => {
    const seen: Array<{ url: string; authorization: string | null; body: Record<string, unknown> }> = [];
    const client = new HttpChatClient({
      nvidiaApiKey: "nvapi-test",
      nimFallbackModels: [],
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "sk-or-test",
      model: "qwen-3.8-27b",
      fallbackModel: "gpt-oss-120b",
      openRouterModel: "openai/gpt-4o-mini",
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        seen.push({
          url: String(url),
          authorization: new Headers(init?.headers).get("authorization"),
          body,
        });
        if (seen.length < 5) return jsonResponse({ error: "busy" }, seen.length === 1 ? 500 : 503);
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
    expect(seen.map((call) => call.body.model)).toEqual([
      NVIDIA_MODEL,
      "openai/gpt-4o-mini",
      OPENROUTER_FREE_MODELS[0],
      OPENROUTER_FREE_MODELS[1],
      "qwen-3.8-27b",
    ]);
    expect(seen[0]?.url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect(seen[0]?.authorization).toBe("Bearer nvapi-test");
    expect(seen[0]?.body.temperature).toBe(1);
    expect(seen[0]?.body.top_p).toBe(0.95);
    expect(seen[0]?.body.max_tokens).toBe(2048);
    expect(seen[0]?.body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(seen[0]?.body.reasoning_effort).toBeUndefined();
    expect(seen[1]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(seen[1]?.authorization).toBe("Bearer sk-or-test");
    expect(seen[4]?.url).toBe("https://api.cerebras.ai/v1/chat/completions");
    expect(seen[4]?.authorization).toBe("Bearer csk-test");
    expect(seen[4]?.body.reasoning_effort).toBe("none");
    expect(seen[4]?.body.max_tokens).toBe(4096);
    const tools = seen[0]?.body.tools as Array<{ function: { name: string } }>;
    expect(tools[0]?.function.name).toBe("search_jobs");
  });

  it("skips the rest of a provider after HTTP 402 and still tries OpenRouter free models", async () => {
    const models: string[] = [];
    const client = new HttpChatClient({
      nvidiaApiKey: "nvapi-test",
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "sk-or-test",
      model: "qwen-3.8-27b",
      fallbackModel: "gpt-oss-120b",
      openRouterModel: "openai/gpt-4o-mini",
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as { model?: string };
        models.push(body.model ?? "");
        if (String(url).includes("cerebras") && body.model === "qwen-3.8-27b") {
          return jsonResponse({ error: { message: "payment_required", code: "payment_required" } }, 402);
        }
        if (String(url).includes("nvidia") || (String(url).includes("openrouter") && body.model === "openai/gpt-4o-mini")) {
          return jsonResponse({ error: { message: "payment_required" } }, 402);
        }
        if (body.model === OPENROUTER_FREE_MODELS[0]) {
          return jsonResponse({ choices: [{ message: { content: "from the free model" } }] });
        }
        return jsonResponse({ error: "no" }, 500);
      },
    });
    const completion = await client.complete({ messages: [{ role: "user", content: "hi" }], tools: [] });
    expect(completion.content).toBe("from the free model");
    expect(models).toEqual([NVIDIA_MODEL, "openai/gpt-4o-mini", OPENROUTER_FREE_MODELS[0]]);
  });

  it("omits a provider whose key is empty", async () => {
    const urls: string[] = [];
    const client = new HttpChatClient({
      nvidiaApiKey: "",
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "",
      model: "qwen-3.8-27b",
      fallbackModel: "qwen-3.8-27b",
      openRouterModel: "openai/gpt-4o-mini",
      fetchImpl: async (url) => {
        urls.push(String(url));
        return jsonResponse({ choices: [{ message: { content: "cerebras only" } }] });
      },
    });
    expect((await client.complete({ messages: [{ role: "user", content: "hi" }], tools: [] })).content).toBe("cerebras only");
    expect(urls).toEqual(["https://api.cerebras.ai/v1/chat/completions"]);
  });

  it("treats an empty Cerebras reply as a failure and tries the fallback model", async () => {
    const failures: string[] = [];
    const models: string[] = [];
    const client = new HttpChatClient({
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "",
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
            choices: [{ message: { content: null, reasoning: "thinking about hello", reasoning_content: "thinking about hello" } }],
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

  it("logs an NVIDIA HTTP error before OpenRouter and does not speak reasoning_content", async () => {
    const failures: string[] = [];
    const client = new HttpChatClient({
      nvidiaApiKey: "nvapi-test",
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "sk-or-test",
      model: "gpt-oss-120b",
      fallbackModel: "gpt-oss-120b",
      openRouterModel: "openai/gpt-4o-mini",
      onFailure: (message) => failures.push(message),
      fetchImpl: async (url) => {
        if (String(url).includes("nvidia")) {
          return jsonResponse({ error: { message: "model not found Bearer nvapi-test" } }, 404);
        }
        return jsonResponse({
          choices: [{ message: { content: "Still here.", reasoning_content: "hidden chain of thought" } }],
        });
      },
    });
    const completion = await client.complete({ messages: [{ role: "user", content: "Hello" }], tools: [] });
    expect(completion.content).toBe("Still here.");
    expect(completion.content).not.toContain("hidden chain");
    expect(failures[0]).toContain("Chat NVIDIA model");
    expect(failures[0]).toContain("HTTP 404");
    expect(failures[0]).toContain("model not found");
    expect(failures[0]).not.toContain("nvapi-test");
    expect(failures[0]).toContain("Bearer [redacted]");
  });

  it("sends enable_thinking only when the option is on, including a JSON read", async () => {
    const bodies: Record<string, unknown>[] = [];
    const thinking = new HttpChatClient({
      nvidiaApiKey: "nvapi-test",
      cerebrasApiKey: "",
      openRouterApiKey: "",
      enableThinking: true,
      model: "qwen-3.8-27b",
      fallbackModel: "gpt-oss-120b",
      openRouterModel: "",
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return jsonResponse({ choices: [{ message: { content: "{\"ok\":true}" } }] });
      },
    });
    const schema = {
      type: "object",
      additionalProperties: false,
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
    };
    await thinking.complete({
      messages: [{ role: "user", content: "hi" }],
      tools: TOOLS,
      responseFormat: { type: "json_schema", json_schema: { name: "jev_decision", strict: true, schema } },
    });
    expect(bodies[0]?.temperature).toBe(1);
    expect(bodies[0]?.top_p).toBe(0.95);
    expect(bodies[0]?.max_tokens).toBe(2048);
    expect(bodies[0]?.chat_template_kwargs).toEqual({ enable_thinking: true });
    expect(bodies[0]?.tools).toBeUndefined();
    expect(bodies[0]?.response_format).toMatchObject({ type: "json_schema" });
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

  it("drops think tags from the spoken reply", async () => {
    const client = new HttpChatClient({
      cerebrasApiKey: "csk-test",
      openRouterApiKey: "",
      model: "qwen-3.8-27b",
      fallbackModel: "gpt-oss-120b",
      openRouterModel: "",
      fetchImpl: async () =>
        jsonResponse({
          choices: [
            {
              message: {
                content: "<think>secret plan</think>Check Lagos",
                tool_calls: [
                  {
                    id: "call-1",
                    function: { name: "search_jobs", arguments: "<think>hidden</think>{\"role\":\"nurse\"}" },
                  },
                ],
              },
            },
          ],
        }),
    });
    const completion = await client.complete({ messages: [{ role: "user", content: "Hello" }], tools: [] });
    expect(completion.content).toBe("Check Lagos");
    expect(completion.content).not.toContain("secret plan");
    expect(completion.toolCalls[0]?.arguments).toBe('{"role":"nurse"}');
    expect(completion.toolCalls[0]?.arguments).not.toContain("hidden");
  });
});
