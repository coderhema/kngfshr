import { assertNever } from "../assert-never.js";
import { fitJevBudget } from "./budget.js";
import { DecisionError, readAnswers } from "./parse.js";
import type { DecisionAnswer, DecisionClient, DecisionRequest } from "./types.js";

const OPENROUTER_URL = "https://openrouter.ai/api/alpha/decisions";
const DEFAULT_JEV_BASE = "https://api.typesafe.ai";

export type DecisionProviderName = "jev" | "openrouter" | "foundry";

export class HttpDecisionClient implements DecisionClient {
  constructor(
    private readonly options: {
      provider: DecisionProviderName;
      apiKey: string;
      model: string;
      endpoint?: string;
      fetchImpl?: typeof fetch;
      timeoutMs?: number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {}

  async decide(request: DecisionRequest): Promise<Record<string, DecisionAnswer>> {
    const prepared = this.options.provider === "jev" ? fitJevBudget(request) : request;
    const payload = await this.post(prepared, true);
    return readAnswers(payload);
  }

  private async post(request: DecisionRequest, allowRetry: boolean): Promise<unknown> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(this.url(), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          model: this.options.model,
          state: request.state,
          questions: request.questions,
        }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
      });
    } catch {
      throw new DecisionError("The decision API could not be reached.");
    }
    if ((response.status === 429 || response.status === 502 || response.status === 529) && allowRetry) {
      await (this.options.sleep ?? delay)(200);
      return this.post(request, false);
    }
    if (!response.ok) throw await httpError(response);
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new DecisionError("The decision API returned invalid JSON.");
    }
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    switch (this.options.provider) {
      case "jev":
      case "openrouter":
        headers.Authorization = `Bearer ${this.options.apiKey}`;
        return headers;
      case "foundry":
        headers["api-key"] = this.options.apiKey;
        return headers;
      default:
        return assertNever(this.options.provider);
    }
  }

  private url(): string {
    switch (this.options.provider) {
      case "jev":
        return systemOneUrl(this.options.endpoint ?? DEFAULT_JEV_BASE);
      case "openrouter":
        return OPENROUTER_URL;
      case "foundry": {
        const endpoint = (this.options.endpoint ?? "").replace(/\/$/, "");
        if (endpoint.endsWith("/providers/microsoft/v1/systemone")) return endpoint;
        return `${endpoint}/providers/microsoft/v1/systemone`;
      }
      default:
        return assertNever(this.options.provider);
    }
  }
}

async function httpError(response: Response): Promise<DecisionError> {
  const code = await errorCode(response);
  if (code === "max_tokens_exceeded") {
    return new DecisionError("The decision request exceeded the 64k token budget.", "budget");
  }
  if (response.status === 401 || response.status === 403) {
    return new DecisionError(`The decision API rejected the key (HTTP ${response.status}).`, "auth");
  }
  return new DecisionError(`The decision API returned HTTP ${response.status}.`);
}

async function errorCode(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as unknown;
    if (!payload || typeof payload !== "object") return "";
    const record = payload as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code : "";
    const error = typeof record.error === "string" ? record.error : "";
    if (code.includes("max_tokens_exceeded") || error.includes("max_tokens_exceeded")) return "max_tokens_exceeded";
    return code || error;
  } catch {
    return "";
  }
}

function systemOneUrl(base: string): string {
  const trimmed = base.replace(/\/$/, "");
  if (trimmed.endsWith("/v1/systemone")) return trimmed;
  return `${trimmed}/v1/systemone`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
