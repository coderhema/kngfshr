/** Returns null when a group-bound reply contains a saved secret. */
export function textIfSafe(text: string, secrets: readonly string[]): string | null {
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length < 6) continue;
    if (text.includes(trimmed)) return null;
  }
  return text;
}

export function profileSecrets(
  profile: { email: string; phone: string; cvUrl: string } | null,
  extra: readonly string[] = [],
): string[] {
  if (!profile) return [];
  return [profile.email, profile.phone, profile.cvUrl, ...extra];
}

/** Removes each saved secret of six characters or more. */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length < 6) continue;
    out = out.split(trimmed).join("");
  }
  return out;
}
