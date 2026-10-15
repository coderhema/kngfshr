import { assertNever } from "../assert-never.js";
import { DecisionError, isDecisionAuthError } from "./parse.js";
import type { DecisionAnswer, DecisionClient, DecisionRequest } from "./types.js";

export interface DecisionProviderAttempt {
  name: "jev" | "openrouter" | "foundry";
  client: DecisionClient;
}

/**
 * One auth failure disables that provider for the rest of the process.
 * The next configured provider is used. When none remain, later calls throw
 * the same auth error and do not log again.
 */
export class FallbackDecisionClient implements DecisionClient {
  private index = 0;
  private readonly reported = new Set<string>();

  constructor(
    private readonly options: {
      providers: readonly DecisionProviderAttempt[];
      log: (message: string) => void;
    },
  ) {}

  async decide(request: DecisionRequest): Promise<Record<string, DecisionAnswer>> {
    const start = this.index;
    const current = this.options.providers[start];
    if (!current) throw new DecisionError("Decision scoring is off for this session.", "auth");
    try {
      return await current.client.decide(request);
    } catch (error) {
      if (!isDecisionAuthError(error)) throw error;
      this.failOver(start);
      return this.decide(request);
    }
  }

  private failOver(start: number): void {
    if (this.index !== start) return;
    const current = this.options.providers[start];
    this.index = start + 1;
    if (!current || this.reported.has(current.name)) return;
    this.reported.add(current.name);
    const next = this.options.providers[this.index];
    this.options.log(
      next
        ? `${providerLabel(current.name)} rejected the API key. Using ${providerLabel(next.name)} for this session.`
        : `${providerLabel(current.name)} rejected the API key. Scoring uses the local rules for this session.`,
    );
  }
}

export function providerLabel(name: DecisionProviderAttempt["name"]): string {
  switch (name) {
    case "jev":
      return "Jev";
    case "openrouter":
      return "OpenRouter";
    case "foundry":
      return "Foundry";
    default:
      return assertNever(name);
  }
}
