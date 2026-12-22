/**
 * Harness learning, small: when a browser-agent run does not finish, let the model
 * propose one revised harness (prompt, step budget, allowed actions), run it once,
 * and keep the revision only when the retry does better. The model weights never
 * change - only the harness for this task.
 *
 * See arXiv:2609.35738, "Harness Learning Enables Generalizable Test-Time Adaptation".
 */

import type { BrowserAction } from "./browser-agent.js";
import type { Logger } from "../types.js";

export interface HarnessConfig {
  /** Extra instructions for the agent's decision prompt. */
  prompt: string;
  maxSteps: number;
  /** Actions the harness offers this run. */
  allowed: ReadonlyArray<BrowserAction["kind"]>;
}

export interface HarnessRun {
  outcome: "done" | "gave_up" | "budget" | "error";
  steps: number;
  notes: string;
}

export interface HarnessProposerModel {
  /** One revision from the goal, the harness that ran, and how it failed. */
  propose(input: { goal: string; config: HarnessConfig; failure: HarnessRun }): Promise<HarnessConfig>;
}

export class HarnessProposer {
  constructor(
    private readonly options: {
      proposer: HarnessProposerModel;
      run: (config: HarnessConfig) => Promise<HarnessRun>;
      log?: Logger;
    },
  ) {}

  /** At most two runs: the original harness and one proposed revision. */
  async run(goal: string, initial: HarnessConfig): Promise<{ config: HarnessConfig; result: HarnessRun; revised: boolean }> {
    const first = await this.options.run(initial);
    if (first.outcome === "done") return { config: initial, result: first, revised: false };
    let proposal: HarnessConfig | null;
    try {
      proposal = sanitize(await this.options.proposer.propose({ goal, config: initial, failure: first }));
    } catch {
      this.options.log?.warn("Harness proposal failed; keeping the first harness.");
      return { config: initial, result: first, revised: false };
    }
    if (!proposal) return { config: initial, result: first, revised: false };
    const second = await this.options.run(proposal);
    if (better(second, first)) {
      this.options.log?.info(`Harness revision helped (${first.outcome} -> ${second.outcome}).`);
      return { config: proposal, result: second, revised: true };
    }
    return { config: initial, result: first, revised: false };
  }
}

/** Clamp a proposal to something safe to run; null when it is not usable. */
export function sanitize(config: HarnessConfig): HarnessConfig | null {
  const prompt = config.prompt.trim().slice(0, 2_000);
  if (!prompt) return null;
  const maxSteps = Math.min(12, Math.max(1, Math.floor(config.maxSteps)));
  const allowed = [...new Set(config.allowed)].filter((kind) => kind !== "done" && kind !== "give_up");
  if (allowed.length === 0) return null;
  return { prompt, maxSteps, allowed };
}

const RANK: Record<HarnessRun["outcome"], number> = { error: 0, gave_up: 1, budget: 1, done: 3 };

function better(next: HarnessRun, previous: HarnessRun): boolean {
  return RANK[next.outcome] > RANK[previous.outcome];
}
