/**
 * Unambiguous calling codes. +1 (US/CA and the Caribbean) and +7 (RU/KZ) are omitted
 * so a shared prefix is never guessed. The result is a ranking and timezone hint, never a search filter.
 */
const CALLING_CODES: ReadonlyArray<readonly [string, string]> = [
  ["971", "AE"],
  ["966", "SA"],
  ["880", "BD"],
  ["353", "IE"],
  ["358", "FI"],
  ["351", "PT"],
  ["254", "KE"],
  ["255", "TZ"],
  ["256", "UG"],
  ["234", "NG"],
  ["233", "GH"],
  ["212", "MA"],
  ["91", "IN"],
  ["92", "PK"],
  ["86", "CN"],
  ["82", "KR"],
  ["81", "JP"],
  ["66", "TH"],
  ["65", "SG"],
  ["64", "NZ"],
  ["63", "PH"],
  ["62", "ID"],
  ["61", "AU"],
  ["60", "MY"],
  ["57", "CO"],
  ["56", "CL"],
  ["55", "BR"],
  ["54", "AR"],
  ["52", "MX"],
  ["51", "PE"],
  ["49", "DE"],
  ["48", "PL"],
  ["47", "NO"],
  ["46", "SE"],
  ["45", "DK"],
  ["44", "GB"],
  ["43", "AT"],
  ["41", "CH"],
  ["39", "IT"],
  ["34", "ES"],
  ["33", "FR"],
  ["32", "BE"],
  ["31", "NL"],
  ["27", "ZA"],
  ["20", "EG"],
  ["90", "TR"],
];

const BY_LENGTH = [...CALLING_CODES].sort((left, right) => right[0].length - left[0].length);

/** ISO country from a phone number, or null when the calling code is missing or shared. */
export function countryFromPhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  for (const [code, country] of BY_LENGTH) {
    if (digits.startsWith(code) && digits.length > code.length) return country;
  }
  return null;
}

/** ISO country from a WhatsApp JID, using the same calling-code rules. */
export function countryFromJid(jid: string): string | null {
  const user = jid.split("@")[0]?.split(":")[0] ?? "";
  return countryFromPhone(user);
}
