/** Live web.whatsapp.com client revision, or the revision pinned in the Baileys repo. */
export interface VersionProbe {
  version: readonly number[];
  isLatest: boolean;
}

export interface WaVersionChoice {
  version: [number, number, number] | undefined;
  source: "web.whatsapp.com" | "baileys" | "bundled";
}

/**
 * A half-finished pair writes `me` before the phone confirms. The next socket
 * then tries to log in, and WhatsApp answers 401 ("logged out") even though
 * this number never linked.
 */
export interface UnregisteredCreds {
  registered?: boolean;
  me?: { id: string } | undefined;
  pairingCode?: string | undefined;
}

interface TrunkZero {
  callingCode: string;
  digitsWithTrunk: number;
}

/** Country code plus a national trunk 0, which E.164 does not include. */
const TRUNK_ZERO: readonly TrunkZero[] = [
  { callingCode: "234", digitsWithTrunk: 14 },
  { callingCode: "44", digitsWithTrunk: 13 },
  { callingCode: "33", digitsWithTrunk: 12 },
  { callingCode: "27", digitsWithTrunk: 12 },
];

export function normalizePairingPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  for (const rule of TRUNK_ZERO) {
    const prefixed = `${rule.callingCode}0`;
    if (digits.startsWith(prefixed) && digits.length === rule.digitsWithTrunk) {
      return `${rule.callingCode}${digits.slice(prefixed.length)}`;
    }
  }
  return digits;
}

/** WhatsApp shows the 8-character code as two groups. The hyphen is not part of the code. */
export function formatPairingCode(code: string): string {
  const compact = code.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  if (compact.length !== 8) return code.trim();
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

export function clearUnregisteredIdentity(creds: UnregisteredCreds): boolean {
  if (creds.registered) return false;
  const hasIdentity = creds.me !== undefined || Boolean(creds.pairingCode);
  if (!hasIdentity) return false;
  creds.me = undefined;
  creds.pairingCode = undefined;
  return true;
}

/**
 * Baileys' own version constant lags web.whatsapp.com. Pairing is rejected
 * when the client revision is stale, so a live web probe wins when it succeeded.
 */
export function pickWaVersion(web: VersionProbe, repo: VersionProbe): WaVersionChoice {
  if (web.isLatest && isTriple(web.version)) {
    return { version: asTriple(web.version), source: "web.whatsapp.com" };
  }
  if (repo.isLatest && isTriple(repo.version)) {
    return { version: asTriple(repo.version), source: "baileys" };
  }
  if (isTriple(web.version)) return { version: asTriple(web.version), source: "bundled" };
  if (isTriple(repo.version)) return { version: asTriple(repo.version), source: "bundled" };
  return { version: undefined, source: "bundled" };
}

function isTriple(version: readonly number[]): version is readonly [number, number, number] {
  return version.length === 3 && version.every((part) => Number.isInteger(part) && part >= 0);
}

function asTriple(version: readonly [number, number, number]): [number, number, number] {
  return [version[0], version[1], version[2]];
}
