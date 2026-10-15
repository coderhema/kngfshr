import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { backupAndClearAuth } from "./auth-reset.js";

describe("backupAndClearAuth", () => {
  it("copies the login files and leaves the auth directory empty", () => {
    const root = mkdtempSync(join(tmpdir(), "kngfshr-auth-"));
    const auth = join(root, "auth");
    mkdirSync(auth, { recursive: true });
    writeFileSync(join(auth, "creds.json"), "{\"registered\":true}");
    const backup = backupAndClearAuth(auth, 1_700_000_000_000);
    expect(backup).toBe(join(root, "auth.logout-1700000000000"));
    expect(readFileSync(join(backup ?? "", "creds.json"), "utf8")).toContain("registered");
    expect(readdirSync(auth)).toEqual([]);
    expect(backupAndClearAuth(auth, 1_700_000_000_001)).toBeNull();
  });
});
