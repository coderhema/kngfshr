import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

describe("nightly harness dry-run", () => {
  it("runs offline from fixtures and does not print a secret", () => {
    const output = execFileSync("npm", ["run", "harness:nightly", "--", "--dry-run"], {
      encoding: "utf8",
      env: { ...process.env, OPENROUTER_API_KEY: "sk-or-test-secret" },
    });
    expect(output).toContain("dry-run accepted");
    expect(output).toContain("branch harness/nightly-");
    expect(output).toContain("Bloomberg jobs");
    expect(output).toContain("Google software engineer");
    expect(output).toContain("This does not submit applications.");
    expect(output).not.toContain("sk-or-test-secret");
  });
});
