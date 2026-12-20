import type { ChatClient, ChatCompletion, ChatToolCall, ChatToolDefinition, ChatWireMessage } from "./types.js";

export const CEREBRAS_BASE_URL = "https://api.cerebras.ai/v1";
const CEREBRAS_URL = `${CEREBRAS_BASE_URL}/chat/completions`;
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
/** OpenAI-compatible NVIDIA NIM. https://integrate.api.nvidia.com/v1 */
export const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
const NVIDIA_URL = `${NVIDIA_BASE_URL}/chat/completions`;
export const NVIDIA_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b";
/** Primary chat model (LLM_MODEL). Served on NIM and OpenRouter under this id. */
export const LLM_MODEL = "thinkingmachines/inkling-2-mini";
/** NIM models tried after NVIDIA_MODEL (LLM_FALLBACK_MODEL, comma list). */
export const NIM_FALLBACK_MODELS = ["nvidia/nemotron-3-ultra-550b-a55b"] as const;
/** A primary model that times out or 5xxs is skipped this long, so replies fall to the next model at once. */
export const PRIMARY_COOLDOWN_MS = 10 * 60_000;
const PRIMARY_TIMEOUT_MS = 15_000;
/** Free OpenRouter ids tried after the configured model. A paid 402 does not skip these. */
export const OPENROUTER_FREE_MODELS = ["qwen/qwen3-8b:free", "openai/gpt-oss-20b:free"] as const;
/** Reasoning tokens count toward this budget. gpt-oss-120b cannot turn reasoning off. */
const MAX_COMPLETION_TOKENS = 4096;
/** NIM thinking models spend the budget on reasoning. Jev needs the JSON back quickly. */
const NVIDIA_MAX_TOKENS = 2048;

export class ChatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatError";
  }
}

interface ChatAttempt {
  provider: "LLM" | "NVIDIA" | "OpenRouter" | "Cerebras";
  url: string;
  /** NIM request shape (chat_template_kwargs, top_p). */
  nim?: boolean;
  timeoutMs?: number;
  apiKey: string;
  model: string;
  /** gpt-oss-120b rejects "none". qwen-3.8-27b accepts it and skips reasoning. NVIDIA leaves this off. */
  reasoningEffort: "low" | "none" | null;
}

export interface ChatClientOptions {
  cerebrasApiKey: string;
  openRouterApiKey: string;
  model: string;
  fallbackModel: string;
  openRouterModel: string;
  /** Empty skips NVIDIA. The chain is NVIDIA, then OpenRouter, then Cerebras. */
  nvidiaApiKey?: string;
  nvidiaModel?: string;
  /** Extra NIM models tried after nvidiaModel, in order. */
  nimFallbackModels?: readonly string[];
  /**
   * Primary model tried before everything else (LLM_MODEL on LLM_BASE_URL). Skipped when empty,
   * when it matches the NVIDIA model on NIM, or while cooling down after a timeout or 5xx.
   */
  llmModel?: string;
  /** OpenAI-compatible base URL, e.g. https://integrate.api.nvidia.com/v1 or https://openrouter.ai/api/v1. */
  llmBaseUrl?: string;
  llmApiKey?: string;
  llmTimeoutMs?: number;
  now?: () => number;
  /** NVIDIA thinking. Off unless NVIDIA_ENABLE_THINKING is set. Jev and extraction need the JSON, not the trace. */
  enableThinking?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Called when one provider fails and another attempt will run. Never receives the API key. */
  onFailure?: (message: string) => void;
}

/**
 * NVIDIA NIM is the chat API when NVIDIA_API_KEY is set. OpenRouter is next
 * (the configured model, then free qwen and gpt-oss ids), then Cerebras.
 * Each provider is skipped when its key is empty. A 402 or 429 skips the rest
 * of that provider; a paid OpenRouter 402 still tries the :free models.
 * Tools are sent for job chat. `response_format` is sent only for a tool-free
 * JSON schema read (Jev, extraction, CV fields).
 * The spoken reply is `message.content` with any think tags removed.
 * `message.reasoning` and `message.reasoning_content` are thinking, not the reply.
 */
export class HttpChatClient implements ChatClient {
  private primaryOffUntil = 0;

  constructor(private readonly options: ChatClientOptions) {}

  async complete(input: {
    messages: ChatWireMessage[];
    tools: readonly ChatToolDefinition[];
    responseFormat?: { type: "json_schema"; json_schema: { name: string; strict: true; schema: Record<string, unknown> } };
  }): Promise<ChatCompletion> {
    const plan = this.plan();
    if (plan.length === 0) throw new ChatError("No chat provider is configured.");
    let last = "The chat API could not be reached.";
    const blocked = new Set<ChatAttempt["provider"]>();
    let paidOpenRouterBlocked = false;
    for (const attempt of plan) {
      if (blocked.has(attempt.provider)) continue;
      if (paidOpenRouterBlocked && attempt.provider === "OpenRouter" && !attempt.model.endsWith(":free")) continue;
      try {
        return await this.once(attempt, input);
      } catch (error) {
        last = error instanceof ChatError ? error.message : "The chat API could not be reached.";
        const detail = redactChatError(last);
        this.options.onFailure?.(`Chat ${attempt.provider} model ${attempt.model} failed: ${detail}`);
        if (attempt.provider === "LLM" && isOutageMessage(last)) this.primaryOffUntil = this.now() + PRIMARY_COOLDOWN_MS;
        if (!isQuotaMessage(last)) continue;
        if (attempt.provider === "OpenRouter" && !attempt.model.endsWith(":free")) {
          paidOpenRouterBlocked = true;
          continue;
        }
        blocked.add(attempt.provider);
      }
    }
    throw new ChatError(redactChatError(last));
  }

  private plan(): ChatAttempt[] {
    const attempts: ChatAttempt[] = [];
    const nvidiaKey = this.options.nvidiaApiKey?.trim() ?? "";
    const primary = this.primaryAttempt(nvidiaKey);
    if (primary) attempts.push(primary);
    if (nvidiaKey) {
      attempts.push({
        provider: "NVIDIA",
        url: NVIDIA_URL,
        apiKey: nvidiaKey,
        model: this.options.nvidiaModel?.trim() || NVIDIA_MODEL,
        nim: true,
        reasoningEffort: null,
      });
      const seen = new Set(attempts.map((a) => a.model));
      for (const model of this.options.nimFallbackModels ?? NIM_FALLBACK_MODELS) {
        const id = model.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        attempts.push({ provider: "NVIDIA", url: NVIDIA_URL, apiKey: nvidiaKey, model: id, nim: true, timeoutMs: PRIMARY_TIMEOUT_MS, reasoningEffort: null });
      }
    }
    if (this.options.openRouterApiKey) {
      const models: string[] = [];
      const configured = this.options.openRouterModel.trim();
      if (configured) models.push(configured);
      for (const model of OPENROUTER_FREE_MODELS) {
        if (!models.includes(model)) models.push(model);
      }
      for (const model of models) {
        attempts.push({
          provider: "OpenRouter",
          url: OPENROUTER_URL,
          apiKey: this.options.openRouterApiKey,
          model,
          reasoningEffort: null,
        });
      }
    }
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
    return attempts;
  }

  private primaryAttempt(nvidiaKey: string): ChatAttempt | null {
    const model = this.options.llmModel?.trim() ?? "";
    if (!model || this.now() < this.primaryOffUntil) return null;
    const base = (this.options.llmBaseUrl?.trim() || NVIDIA_BASE_URL).replace(/\/+$/, "");
    const nim = base === NVIDIA_BASE_URL;
    const apiKey = this.options.llmApiKey?.trim() || (nim ? nvidiaKey : base.includes("openrouter.ai") ? this.options.openRouterApiKey : "");
    if (!apiKey) return null;
    if (nim && model === (this.options.nvidiaModel?.trim() || NVIDIA_MODEL)) return null;
    return {
      provider: "LLM",
      url: `${base}/chat/completions`,
      apiKey,
      model,
      nim,
      timeoutMs: this.options.llmTimeoutMs ?? PRIMARY_TIMEOUT_MS,
      reasoningEffort: null,
    };
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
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
    if (attempt.nim) {
      body.temperature = 1;
      body.top_p = 0.95;
      body.max_tokens = NVIDIA_MAX_TOKENS;
      body.chat_template_kwargs = { enable_thinking: this.options.enableThinking === true };
    }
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
        signal: AbortSignal.timeout(attempt.timeoutMs ?? this.options.timeoutMs ?? 20_000),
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
        throw new ChatError(`HTTP ${response.status} empty content. ${stripThink(snippet)}`.trim());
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

export function isQuotaChatError(error: unknown): boolean {
  return error instanceof ChatError && isQuotaMessage(error.message);
}

/** Unreachable, timed out, or a 5xx: the model is down or queued, not refusing this request. */
function isOutageMessage(message: string): boolean {
  return /could not be reached|\bHTTP 5\d\d\b/.test(message);
}

function isQuotaMessage(message: string): boolean {
  return /\bHTTP (?:402|429)\b/.test(message);
}

/** Drops bearer tokens and known key prefixes before a line is logged. */
export function redactChatError(message: string): string {
  return message
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:csk|sk-or|gsk|apikey)_[A-Za-z0-9._-]+/gi, "[redacted]")
    .replace(/\bnvapi-[A-Za-z0-9._-]+/gi, "[redacted]")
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
  const record = message as { content?: unknown; tool_calls?: unknown };
  const toolCalls = readToolCalls(record.tool_calls);
  return { content: spokenContent(record.content), toolCalls };
}

function spokenContent(value: unknown): string {
  if (typeof value === "string") return stripThink(value);
  if (!Array.isArray(value)) return "";
  return stripThink(
    value
      .map((part) => {
        if (typeof part === "string") return part;
        if (!part || typeof part !== "object") return "";
        const text = (part as { text?: unknown }).text;
        return typeof text === "string" ? text : "";
      })
      .join(""),
  );
}

/** Drop model thinking that leaked into the spoken text, including a tag that never closed. */
export function stripThink(text: string): string {
  return text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "").replace(/<think\b[^>]*>[\s\S]*$/gi, "").trim();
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
    const argumentsText = stripThink(typeof args === "string" ? args : JSON.stringify(args ?? {}));
    return { id: call.id, name, arguments: argumentsText };
  });
}
