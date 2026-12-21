import { describe, expect, it } from "vitest";

import { BrowserAgent, type BrowserAction } from "./browser-agent.js";

function setup(decisions: BrowserAction[]) {
  const acts: string[] = [];
  const agent = new BrowserAgent({
    maxSteps: 4,
    driver: {
      async observe() {
        return "Page: application form\n1. textbox Email\n2. button Submit";
      },
      async act(action) {
        acts.push(`${action.kind}:${"ref" in action ? action.ref : action.value}`);
        return "ok";
      },
    },
    model: {
      async decide({ history }) {
        return decisions[history.length] ?? { kind: "give_up", why: "nothing left" };
      },
    },
  });
  return { agent, acts };
}

describe("BrowserAgent", () => {
  it("acts on the page until the model says done", async () => {
    const { agent, acts } = setup([
      { kind: "fill", ref: "1", value: "ada@example.com" },
      { kind: "click", ref: "2" },
      { kind: "done", why: "submitted" },
    ]);
    const result = await agent.run("Submit the application");
    expect(result).toEqual({ outcome: "done", steps: 2, notes: "submitted" });
    expect(acts).toEqual(["fill:1", "click:2"]);
  });

  it("stops at the step budget when the model keeps acting", async () => {
    const { agent, acts } = setup(Array.from({ length: 6 }, () => ({ kind: "click" as const, ref: "2" })));
    const result = await agent.run("Submit");
    expect(result.outcome).toBe("budget");
    expect(result.steps).toBe(4);
    expect(acts).toHaveLength(4);
  });

  it("records a failed action and keeps going", async () => {
    let calls = 0;
    const agent = new BrowserAgent({
      driver: {
        async observe() {
          return "Page";
        },
        async act() {
          calls += 1;
          throw new Error("target closed");
        },
      },
      model: {
        async decide({ history }) {
          return history.length === 0 ? { kind: "click", ref: "1" } : { kind: "done", why: "recovered" };
        },
      },
    });
    const result = await agent.run("Fill");
    expect(result.outcome).toBe("done");
    expect(calls).toBe(1);
  });
});
