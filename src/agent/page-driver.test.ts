import { describe, expect, it } from "vitest";

import { PageDriver } from "./page-driver.js";

function driverFor(item: Record<string, unknown>, count = 10): PageDriver {
  const ready = { isEnabled: async () => true, ...item };
  const controls = {
    filter: () => controls,
    count: async () => count,
    nth: () => ready,
  };
  const page = {
    locator: () => controls,
  };
  return new PageDriver(page as never);
}

describe("PageDriver read-back", () => {
  it("confirms a filled value from the page", async () => {
    let value = "";
    const driver = driverFor({
      fill: async (next: string) => {
        value = next;
      },
      inputValue: async () => value,
    });
    expect(await driver.act({ kind: "fill", ref: "3", value: "ada@example.com" })).toBe("filled [3] (verified)");
  });

  it("rejects a ref past the visible controls without waiting for a click timeout", async () => {
    const driver = driverFor({ click: async () => undefined }, 2);
    await expect(driver.act({ kind: "click", ref: "3" })).rejects.toThrow(/control \[3\] is not on the page \(2 visible controls\)/);
  });

  it("rejects a disabled control before acting", async () => {
    const driver = driverFor({ isEnabled: async () => false, click: async () => undefined });
    await expect(driver.act({ kind: "click", ref: "1" })).rejects.toThrow(/control \[1\] is disabled/);
  });

  it("fails a fill when the page shows a different value", async () => {
    const driver = driverFor({
      fill: async () => undefined,
      inputValue: async () => "ada@example.org",
    });
    await expect(driver.act({ kind: "fill", ref: "3", value: "ada@example.com" })).rejects.toThrow(
      /read-back mismatch for \[3\].*ada@example\.org.*ada@example\.com/,
    );
  });

  it("accepts a select read-back by option label as well as value", async () => {
    const options = [
      { textContent: "Select a country", value: "" },
      { textContent: "Nigeria", value: "NG" },
    ];
    let selectedIndex = 0;
    const element = {
      get selectedIndex() {
        return selectedIndex;
      },
      get value() {
        return options[selectedIndex]?.value ?? "";
      },
      options,
    };
    const item = {
      selectOption: async (wanted: string) => {
        selectedIndex = options.findIndex((option) => option.value === wanted || option.textContent === wanted);
      },
      evaluate: async (fn: (el: unknown) => unknown) => fn(element),
    };
    const driver = driverFor(item);
    expect(await driver.act({ kind: "select", ref: "5", value: "Nigeria" })).toBe("selected [5] (verified)");
    expect(await driver.act({ kind: "select", ref: "5", value: "NG" })).toBe("selected [5] (verified)");
  });

  it("fails a select when the page did not take the choice", async () => {
    const element = {
      selectedIndex: 0,
      value: "",
      options: [{ textContent: "Select a country", value: "" }],
    };
    const driver = driverFor({
      selectOption: async () => undefined,
      evaluate: async (fn: (el: unknown) => unknown) => fn(element),
    });
    await expect(driver.act({ kind: "select", ref: "5", value: "Nigeria" })).rejects.toThrow(
      /read-back mismatch for \[5\].*Select a country.*Nigeria/,
    );
  });

  it("confirms check and uncheck from the control state", async () => {
    let checked = false;
    const element = {
      tagName: "INPUT",
      type: "checkbox",
      get checked() {
        return checked;
      },
      getAttribute: () => null,
    };
    const driver = driverFor({
      check: async () => {
        checked = true;
      },
      uncheck: async () => {
        checked = false;
      },
      evaluate: async (fn: (el: unknown) => unknown) => fn(element),
    });
    expect(await driver.act({ kind: "check", ref: "6" })).toBe("checked [6] (verified)");
    expect(await driver.act({ kind: "uncheck", ref: "6" })).toBe("unchecked [6] (verified)");
  });

  it("fails a check when the checkbox stayed unchecked, and reads aria-checked", async () => {
    const stuck = driverFor({
      check: async () => undefined,
      evaluate: async (fn: (el: unknown) => unknown) =>
        fn({ tagName: "INPUT", type: "checkbox", checked: false, getAttribute: () => null }),
    });
    await expect(stuck.act({ kind: "check", ref: "6" })).rejects.toThrow(
      /read-back mismatch for \[6\]: control is unchecked, expected checked/,
    );

    const custom = driverFor({
      check: async () => undefined,
      evaluate: async (fn: (el: unknown) => unknown) =>
        fn({ tagName: "DIV", getAttribute: (name: string) => (name === "aria-checked" ? "true" : null) }),
    });
    expect(await custom.act({ kind: "check", ref: "6" })).toBe("checked [6] (verified)");
  });
});
