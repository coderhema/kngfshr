import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Copies a logged-out WhatsApp session next to the auth directory, then
 * empties that directory so the next socket can pair again.
 * Returns the backup path, or null when there was nothing to keep.
 */
export function backupAndClearAuth(authDir: string, now = Date.now()): string | null {
  mkdirSync(authDir, { recursive: true });
  const entries = readdirSync(authDir);
  if (entries.length === 0) return null;
  const parent = dirname(authDir);
  let backup = join(parent, `auth.logout-${now}`);
  if (existsSync(backup)) backup = `${backup}-2`;
  cpSync(authDir, backup, { recursive: true });
  for (const name of entries) rmSync(join(authDir, name), { recursive: true, force: true });
  return backup;
}
