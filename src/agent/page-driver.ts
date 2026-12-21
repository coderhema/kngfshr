/**
 * Drives one live Playwright page for BrowserAgent.
 *
 * observe() returns a compact, model-readable view: URL, page text, and numbered
 * controls. act() resolves the same number back to a control and does one thing.
 * Numbers are positional, so a snapshot is only used for the decision that follows it.
 */

import type { Page } from "playwright-core";

import type { BrowserAction, BrowserAgentDriver } from "./browser-agent.js";

const CONTROL = "input:not([type=hidden]), textarea, select, button, a[href], [role=button]";
const ACTION_TIMEOUT_MS = 10_000;

export class PageDriver implements BrowserAgentDriver {
  constructor(
    private readonly page: Page,
    private readonly options: { maxControls?: number; textChars?: number } = {},
  ) {}

  async observe(): Promise<string> {
    const text = await this.page
      .locator("body")
      .innerText({ timeout: 5_000 })
      .catch(() => "");
    const controls = await this.controls();
    const lines = controls.map((name, index) => `[${index + 1}] ${name}`);
    return [
      `URL: ${this.page.url()}`,
      `TEXT: ${text.replace(/\s+/g, " ").trim().slice(0, this.options.textChars ?? 2_500)}`,
      `CONTROLS (${lines.length}):`,
      ...lines,
    ].join("\n");
  }

  async act(action: Exclude<BrowserAction, { kind: "done" } | { kind: "give_up" }>): Promise<string> {
    if (action.kind === "press") {
      await this.page.keyboard.press(action.value);
      return `pressed ${action.value}`;
    }
    const index = Number(action.ref);
    if (!Number.isInteger(index) || index < 1) throw new Error(`bad control ref: ${action.ref}`);
    const item = this.page.locator(CONTROL).nth(index - 1);
    switch (action.kind) {
      case "click":
        await item.click({ timeout: ACTION_TIMEOUT_MS });
        return `clicked [${index}]`;
      case "fill":
        await item.fill(action.value, { timeout: ACTION_TIMEOUT_MS });
        return `filled [${index}]`;
      case "select":
        await item.selectOption(action.value, { timeout: ACTION_TIMEOUT_MS });
        return `selected [${index}]`;
      default:
        throw new Error("unknown action");
    }
  }

  /** One line per control, in the same order act() indexes them. */
  private async controls(): Promise<string[]> {
    const limit = this.options.maxControls ?? 60;
    const raw = await this.page
      .locator(CONTROL)
      .evaluateAll((elements, max) => {
        return elements.slice(0, max).map((element) => {
          const node = element as HTMLInputElement;
          const tag = node.tagName.toLowerCase();
          const kind =
            tag === "select" ? "select" : tag === "textarea" ? "textbox" : tag === "a" ? "link" : (node.type || tag);
          const label = (
            node.labels?.[0]?.textContent ||
            node.getAttribute("aria-label") ||
            node.getAttribute("placeholder") ||
            node.innerText ||
            node.getAttribute("value") ||
            ""
          )
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 80);
          const value = tag === "select" ? "" : (node.value || "").slice(0, 40);
          return `${kind} ${label}${value ? ` (value: ${value})` : ""}`.trim();
        });
      }, limit)
      .catch(() => [] as string[]);
    return raw;
  }
}
