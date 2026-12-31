/** Stored in the application run id so a later poll asks the browser filler, not the agent. */
export const BROWSER_RUN_PREFIX = "st:";
/** Live sign-in session. The student has the debug URL and has not said done yet. */
export const SIGNIN_WAIT_PREFIX = "si:";
/** Form is filled on that session and is waiting for confirm before submit. */
export const SIGNIN_READY_PREFIX = "sf:";
/** The browser filled the form and is waiting for confirm before submit. */
export const HELD_FILL_PREFIX = "hf:";
/** The form asked something the profile does not have. One question is in flight. */
export const HELD_QUESTION_PREFIX = "hq:";
/** The fill stopped so the student can answer every missing field in one message. */
export const NEED_ANSWERS_PREFIX = "na:";

export function isBrowserRun(runId: string | null | undefined): boolean {
  return Boolean(runId?.startsWith(BROWSER_RUN_PREFIX));
}

export function browserRunId(stored: string): string {
  return stored.slice(BROWSER_RUN_PREFIX.length);
}

/** Raw session id from any stored run marker (st:, hf:, hq:), else the given fallback. */
export function sessionIdFor(stored: string | null | undefined, fallback: string): string {
  const value = stored ?? "";
  if (value.startsWith(BROWSER_RUN_PREFIX) || value.startsWith(HELD_FILL_PREFIX) || value.startsWith(HELD_QUESTION_PREFIX)) {
    return value.slice(3);
  }
  return fallback;
}

export function storedBrowserRun(runId: string): string {
  return `${BROWSER_RUN_PREFIX}${runId}`;
}

export function isSignInWait(runId: string | null | undefined): boolean {
  return Boolean(runId?.startsWith(SIGNIN_WAIT_PREFIX));
}

export function isSignInReady(runId: string | null | undefined): boolean {
  return Boolean(runId?.startsWith(SIGNIN_READY_PREFIX));
}

export function signInSessionId(stored: string): string {
  if (stored.startsWith(SIGNIN_WAIT_PREFIX)) return stored.slice(SIGNIN_WAIT_PREFIX.length);
  if (stored.startsWith(SIGNIN_READY_PREFIX)) return stored.slice(SIGNIN_READY_PREFIX.length);
  return "";
}

export function storedSignInWait(sessionId: string): string {
  return `${SIGNIN_WAIT_PREFIX}${sessionId}`;
}

export function storedSignInReady(sessionId: string): string {
  return `${SIGNIN_READY_PREFIX}${sessionId}`;
}

export function isHeldFill(runId: string | null | undefined): boolean {
  return Boolean(runId?.startsWith(HELD_FILL_PREFIX));
}

export function isHeldQuestion(runId: string | null | undefined): boolean {
  return Boolean(runId?.startsWith(HELD_QUESTION_PREFIX));
}

export function isNeedAnswers(runId: string | null | undefined): boolean {
  return Boolean(runId?.startsWith(NEED_ANSWERS_PREFIX));
}

export function storedNeedAnswers(): string {
  return NEED_ANSWERS_PREFIX;
}

export function heldSessionId(stored: string): string {
  if (stored.startsWith(HELD_FILL_PREFIX)) return stored.slice(HELD_FILL_PREFIX.length);
  if (stored.startsWith(HELD_QUESTION_PREFIX)) return stored.slice(HELD_QUESTION_PREFIX.length);
  return "";
}

export function storedHeldFill(sessionId: string): string {
  return `${HELD_FILL_PREFIX}${sessionId}`;
}

export function storedHeldQuestion(sessionId: string): string {
  return `${HELD_QUESTION_PREFIX}${sessionId}`;
}

export function browserFallbackMessage(title: string): string {
  return `The first try for ${title} didn't finish. I'm filling the same form another way, with the details you already confirmed. I'll message you when it finishes. Reply cancel to stop it.`;
}
