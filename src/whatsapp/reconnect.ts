/** Matches Baileys DisconnectReason.loggedOut. */
export const LOGGED_OUT_STATUS = 401;

/** Matches Baileys DisconnectReason.restartRequired. A normal post-login restart. */
export const RESTART_REQUIRED_STATUS = 515;

export function statusCodeFrom(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("output" in error)) return undefined;
  const output = error.output;
  if (typeof output !== "object" || output === null || !("statusCode" in output)) return undefined;
  const code = output.statusCode;
  return typeof code === "number" ? code : undefined;
}

export function shouldReconnect(statusCode: number | undefined): boolean {
  return statusCode !== LOGGED_OUT_STATUS;
}

export function nextReconnectDelay(
  statusCode: number | undefined,
  attempt: number,
  baseMs: number,
  maxMs: number,
): number {
  if (statusCode === RESTART_REQUIRED_STATUS) return Math.min(baseMs, 1000);
  const exponent = Math.min(6, Math.max(0, attempt - 1));
  return Math.min(maxMs, baseMs * 2 ** exponent);
}
