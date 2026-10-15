import type { ChatClient, ChatCompletion, ChatToolCall, ChatToolDefinition, ChatWireMessage } from "./types.js";

export const CEREBRAS_BASE_URL = "https://api.cerebras.ai/v1";
const CEREBRAS_URL = `${CEREBRAS_BASE_URL}/chat/completions`;
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
/** Reasoning tokens count toward this budget. gpt-oss-120b cannot turn reasoning off. */
const MAX_COMPLETION_TOKENS = 4096;

export class ChatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatError";
  }
}

interface ChatAttempt {
  provider: "Cerebras" | "OpenRouter";
  url: string;
  apiKey: string;
  model: string;
  /** gpt-oss-120b rejects "none". qwen-3.8-27b accepts it and skips reasoning. */
  reasoningEffort: "low" | "none" | null;
}

export interface ChatClientOptions {
  cerebrasApiKey: string;
  openRouterApiKey: string;
  model: string;
  fallbackModel: string;
  openRouterModel: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Called when one provider fails and another attempt will run. Never receives the API key. */
  onFailure?: (message: string) => void;
}

/**
 * Cerebras is the primary chat API. If that model fails, the next try is
 * another Cerebras model (qwen-3.8-27b by default), then OpenRouter once.
 * Tools are sent for job chat. `response_format` is sent only for a tool-free
 * JSON schema read (CV fields): gpt-oss-120b rejects a schema beside tools.
 * The spoken reply is `message.content`. `message.reasoning` is thinking, not the reply.
 */
export class HttpChatClient implements ChatClient {
  constructor(private readonly options: ChatClientOptions) {}

  async complete(input: {
    messages: ChatWireMessage[];
    tools: readonly ChatToolDefinition[];
    responseFormat?: { type: "json_schema"; json_schema: { name: string; strict: true; schema: Record<string, unknown> } };
  }): Promise<ChatCompletion> {
    const plan = this.plan();
    if (plan.length === 0) throw new ChatError("No chat provider is configured.");
    let last = "The chat API could not be reached.";
    for (const attempt of plan) {
      try {
        return await this.once(attempt, input);
      } catch (error) {
        last = error instanceof ChatError ? error.message : "The chat API could not be reached.";
        const detail = redactChatError(last);
        this.options.onFailure?.(`Chat ${attempt.provider} model ${attempt.model} failed: ${detail}`);
      }
    }
    throw new ChatError(redactChatError(last));
  }

  private plan(): ChatAttempt[] {
    const attempts: ChatAttempt[] = [];
    if (this.options.cerebrasApiKey) {
      attempts.push({
        provider: "Cerebras",
        url: CEREBRAS_URL,
        apiKey: this.options.cerebrasApiKey,
        model: this.options.model,
        reasoningEffort: reasoningEffortFor(this.options.model),
      });
      if (this.options.fallbackModel && this.options.fallbackModel !== this.options.model) {
        attempts.push({
          provider: "Cerebras",
          url: CEREBRAS_URL,
          apiKey: this.options.cerebrasApiKey,
          model: this.options.fallbackModel,
          reasoningEffort: reasoningEffortFor(this.options.fallbackModel),
        });
      }
    }
    if (this.options.openRouterApiKey && this.options.openRouterModel) {
      attempts.push({
        provider: "OpenRouter",
        url: OPENROUTER_URL,
        apiKey: this.options.openRouterApiKey,
        model: this.options.openRouterModel,
        reasoningEffort: null,
      });
    }
    return attempts;
  }

  private async once(
    attempt: ChatAttempt,
    input: {
      messages: ChatWireMessage[];
      tools: readonly ChatToolDefinition[];
      responseFormat?: { type: "json_schema"; json_schema: { name: string; strict: true; schema: Record<string, unknown> } };
    },
  ): Promise<ChatCompletion> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const schema = input.responseFormat;
    const body: Record<string, unknown> = {
      model: attempt.model,
      messages: input.messages,
      max_tokens: MAX_COMPLETION_TOKENS,
      temperature: schema ? 0 : 0.6,
    };
    if (schema) {
      body.response_format = schema;
    } else if (input.tools.length > 0) {
      body.tools = input.tools;
      body.tool_choice = "auto";
      body.parallel_tool_calls = false;
    }
    if (attempt.reasoningEffort) body.reasoning_effort = attempt.reasoningEffort;
    let response: Response;
    try {
      response = await fetchImpl(attempt.url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${attempt.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
      });
    } catch {
      throw new ChatError("The chat API could not be reached.");
    }
    const raw = await response.text();
    const snippet = bodySnippet(raw);
    if (!response.ok) throw new ChatError(`HTTP ${response.status} ${snippet}`.trim());
    let payload: unknown;
    try {
      payload = JSON.parse(raw) as unknown;
    } catch {
      throw new ChatError(`HTTP ${response.status} invalid JSON ${snippet}`.trim());
    }
    try {
      const completion = readCompletion(payload);
      if (!completion.content.trim() && completion.toolCalls.length === 0) {
        throw new ChatError(`HTTP ${response.status} empty content. ${snippet}`.trim());
      }
      return completion;
    } catch (error) {
      if (error instanceof ChatError) throw error;
      throw new ChatError(`HTTP ${response.status} unexpected payload ${snippet}`.trim());
    }
  }
}

function reasoningEffortFor(model: string): "low" | "none" {
  if (model.includes("qwen")) return "none";
  return "low";
}

function bodySnippet(raw: string): string {
  return redactChatError(raw.replace(/\s+/g, " ").trim());
}

function redactChatError(message: string): string {
  return message
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:csk|sk-or|apikey)_[A-Za-z0-9._-]+/gi, "[redacted]")
    .slice(0, 360);
}

function readCompletion(payload: unknown): ChatCompletion {
  if (!payload || typeof payload !== "object") throw new ChatError("The chat API returned an unexpected payload.");
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) throw new ChatError("The chat API returned no choices.");
  const first = choices[0];
  if (!first || typeof first !== "object") throw new ChatError("The chat API returned an unexpected payload.");
  const message = (first as { message?: unknown }).message;
  if (!message || typeof message !== "object") throw new ChatError("The chat API returned an unexpected payload.");
  const record = message as { content?: unknown; tool_calls?: unknown; reasoning?: unknown; reasoning_content?: unknown };
  const toolCalls = readToolCalls(record.tool_calls);
  return { content: spokenContent(record.content), toolCalls };
}

function spokenContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const text = (part as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

function readToolCalls(value: unknown): ChatToolCall[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ChatError("The chat API returned an unexpected payload.");
  return value.map((item) => {
    if (!item || typeof item !== "object") throw new ChatError("The chat API returned an unexpected payload.");
    const call = item as { id?: unknown; function?: unknown };
    const fn = call.function;
    if (typeof call.id !== "string" || !fn || typeof fn !== "object") {
      throw new ChatError("The chat API returned an unexpected payload.");
    }
    const name = (fn as { name?: unknown }).name;
    const args = (fn as { arguments?: unknown }).arguments;
    if (typeof name !== "string") throw new ChatError("The chat API returned an unexpected payload.");
    const argumentsText = typeof args === "string" ? args : JSON.stringify(args ?? {});
    return { id: call.id, name, arguments: argumentsText };
  });
}
