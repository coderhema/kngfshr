/**
 * Drives one live Playwright page for BrowserAgent.
 *
 * observe() returns a compact, model-readable view: URL, page text, and numbered
 * controls. act() resolves the same number back to a control and does one thing.
 * Numbers are positional, so a snapshot is only used for the decision that follows it.
 */

import type { Locator, Page } from "playwright-core";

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
    const controls = this.visibleControls();
    const count = await controls.count();
    if (index > count) throw new Error(`control [${index}] is not on the page (${count} visible controls)`);
    const item = controls.nth(index - 1);
    if (typeof item.isEnabled === "function" && !(await item.isEnabled())) {
      throw new Error(`control [${index}] is disabled`);
    }
    switch (action.kind) {
      case "click":
        await item.click({ timeout: ACTION_TIMEOUT_MS });
        return `clicked [${index}]`;
      case "fill":
        await item.fill(action.value, { timeout: ACTION_TIMEOUT_MS });
        await this.verifyFilled(item, index, action.value);
        return `filled [${index}] (verified)`;
      case "select":
        await item.selectOption(action.value, { timeout: ACTION_TIMEOUT_MS });
        await this.verifySelected(item, index, action.value);
        return `selected [${index}] (verified)`;
      case "check":
        await item.check({ timeout: ACTION_TIMEOUT_MS });
        await this.verifyChecked(item, index, true);
        return `checked [${index}] (verified)`;
      case "uncheck":
        await item.uncheck({ timeout: ACTION_TIMEOUT_MS });
        await this.verifyChecked(item, index, false);
        return `unchecked [${index}] (verified)`;
      default:
        throw new Error("unknown action");
    }
  }

  /** Read the value back from the page: a masked, dropped, or rewritten value must not pass as filled. */
  private async verifyFilled(item: Locator, index: number, expected: string): Promise<void> {
    const actual = await item
      .inputValue({ timeout: ACTION_TIMEOUT_MS })
      .catch(() => item.evaluate((element) => (element as HTMLElement).innerText ?? ""));
    if (!sameText(actual, expected)) {
      throw new Error(`read-back mismatch for [${index}]: page shows "${clip(actual)}", expected "${clip(expected)}"`);
    }
  }

  private async verifySelected(item: Locator, index: number, expected: string): Promise<void> {
    const selected = await item.evaluate((element) => {
      const select = element as HTMLSelectElement;
      const option = select.options?.[select.selectedIndex];
      return {
        value: select.value ?? "",
        label: (option?.textContent ?? "").replace(/\s+/g, " ").trim(),
      };
    });
    const wanted = expected.replace(/\s+/g, " ").trim().toLowerCase();
    if (selected.value.trim().toLowerCase() !== wanted && selected.label.toLowerCase() !== wanted) {
      const shown = selected.label || selected.value;
      throw new Error(`read-back mismatch for [${index}]: page shows "${clip(shown)}", expected "${clip(expected)}"`);
    }
  }

  private async verifyChecked(item: Locator, index: number, expected: boolean): Promise<void> {
    const actual = await item.evaluate((element) => {
      const node = element as HTMLInputElement;
      const tag = node.tagName?.toLowerCase();
      if (tag === "input" && (node.type === "checkbox" || node.type === "radio")) return node.checked;
      const aria = node.getAttribute("aria-checked");
      return aria === "true" ? true : aria === "false" ? false : null;
    });
    if (actual === null) {
      throw new Error(`read-back failed for [${index}]: control does not expose a checked state`);
    }
    if (actual !== expected) {
      throw new Error(
        `read-back mismatch for [${index}]: control is ${actual ? "checked" : "unchecked"}, expected ${expected ? "checked" : "unchecked"}`,
      );
    }
  }

  /** One line per control, in the same order act() indexes them. */
  /** The controls the model can see and act on, in the same order as observe(). */
  private visibleControls() {
    return this.page.locator(CONTROL).filter({ visible: true });
  }

  private async controls(): Promise<string[]> {
    const limit = this.options.maxControls ?? 60;
    const raw = await this.visibleControls()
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
            node.getAttribute("name") ||
            ""
          )
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 80);
          const flags: string[] = [];
          if (node.required || node.getAttribute("aria-required") === "true") flags.push("required");
          if (node.disabled || node.getAttribute("aria-disabled") === "true") flags.push("disabled");
          if (node.getAttribute("aria-checked") === "true" || ((node.type === "checkbox" || node.type === "radio") && node.checked)) {
            flags.push("checked");
          }
          let choices = "";
          let selected = "";
          if (tag === "select") {
            const options = Array.from((node as unknown as HTMLSelectElement).options);
            selected = (options.find((option) => option.selected)?.textContent ?? "").replace(/\s+/g, " ").trim();
            const labels = options
              .map((option) => option.textContent?.replace(/\s+/g, " ").trim() ?? "")
              .filter(Boolean)
              .slice(0, 20);
            if (labels.length > 0) choices = ` [choices: ${labels.join(", ").slice(0, 160)}]`;
          }
          const value = (tag === "select" ? selected : node.value || "").slice(0, 40);
          return `${kind} ${label}${value ? ` (value: ${value})` : ""}${flags.length > 0 ? ` [${flags.join(", ")}]` : ""}${choices}`.trim();
        });
      }, limit)
      .catch(() => [] as string[]);
    return raw;
  }
}

function sameText(actual: string, expected: string): boolean {
  return actual === expected || actual.replace(/\r\n/g, "\n") === expected.replace(/\r\n/g, "\n");
}

function clip(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 60);
}
