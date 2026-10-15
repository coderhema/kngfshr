/** Stored in the application run id so a later poll uses Steel, not TinyFish. */
export const BROWSER_RUN_PREFIX = "st:";

export function isBrowserRun(runId: string | null | undefined): boolean {
  return Boolean(runId?.startsWith(BROWSER_RUN_PREFIX));
}

export function browserRunId(stored: string): string {
  return stored.slice(BROWSER_RUN_PREFIX.length);
}

export function storedBrowserRun(runId: string): string {
  return `${BROWSER_RUN_PREFIX}${runId}`;
}

export function browserFallbackMessage(title: string): string {
  return `The first try for ${title} didn't finish. I'm filling the same form another way, with the details you already confirmed. I'll message you when it finishes. Reply cancel to stop it.`;
}
