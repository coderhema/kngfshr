/**
 * A bounded browser agent: the model looks at the page, picks one action, sees
 * the result, and repeats until it is done or the step budget runs out.
 *
 * The driver and the model are injected, so the loop is testable without a
 * browser and uses whichever chat model the deployment configured.
 */

import type { Logger } from "../types.js";

export type BrowserAction =
  | { kind: "click"; ref: string; why?: string }
  | { kind: "fill"; ref: string; value: string; why?: string }
  | { kind: "select"; ref: string; value: string; why?: string }
  | { kind: "check"; ref: string; why?: string }
  | { kind: "uncheck"; ref: string; why?: string }
  | { kind: "press"; value: string; why?: string }
  | { kind: "done"; why?: string }
  | { kind: "give_up"; why?: string };

export interface BrowserAgentDriver {
  /** A compact, model-readable view of the page: URL, text, and numbered controls. */
  observe(): Promise<string>;
  /** Runs one action and returns what changed, in one or two lines. */
  act(action: Exclude<BrowserAction, { kind: "done" } | { kind: "give_up" }>): Promise<string>;
}

export interface BrowserAgentModel {
  decide(input: { goal: string; history: readonly string[]; snapshot: string }): Promise<BrowserAction>;
}

export interface BrowserAgentResult {
  outcome: "done" | "gave_up" | "budget" | "error";
  steps: number;
  notes: string;
}

export class BrowserAgent {
  constructor(
    private readonly options: {
      driver: BrowserAgentDriver;
      model: BrowserAgentModel;
      log?: Logger;
      /** Total actions, not counting the final done/give_up decision. */
      maxSteps?: number;
    },
  ) {}

  async run(goal: string): Promise<BrowserAgentResult> {
    const max = Math.max(1, this.options.maxSteps ?? 12);
    const history: string[] = [];
    for (let step = 0; step < max; step += 1) {
      let snapshot: string;
      try {
        snapshot = await this.options.driver.observe();
      } catch (error) {
        return { outcome: "error", steps: step, notes: `The page could not be read: ${messageOf(error)}` };
      }
      const action = await this.options.model.decide({ goal, history, snapshot });
      if (action.kind === "done" || action.kind === "give_up") {
        return { outcome: action.kind === "done" ? "done" : "gave_up", steps: step, notes: action.why ?? "" };
      }
      const target = "ref" in action ? ` [${action.ref}]` : "";
      try {
        const result = await this.options.driver.act(action);
        this.options.log?.info(`browser agent ${action.kind}${target} -> ${result.replace(/\s+/g, " ").slice(0, 200)}`);
        history.push(`${action.kind} ${"ref" in action ? action.ref : ""} ${"value" in action ? action.value : ""} -> ${result.replace(/\s+/g, " ").slice(0, 200)}`);
      } catch (error) {
        history.push(`${action.kind} ${"ref" in action ? action.ref : ""} failed -> ${messageOf(error)}`);
        this.options.log?.warn(`browser agent ${action.kind}${target} failed: ${messageOf(error, 300)}`);
      }
    }
    return { outcome: "budget", steps: max, notes: `Stopped after ${max} steps without finishing.` };
  }
}

function messageOf(error: unknown, limit = 140): string {
  return error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, limit) : "error";
}
