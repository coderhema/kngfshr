import { phoneDigits, sameUser } from "../jid.js";
import { countryFromJid, countryFromPhone } from "../phone/country.js";

/** One primary zone per country. Unknown countries, and a blank country, use UTC. */
const ZONES: Readonly<Record<string, string>> = {
  AE: "Asia/Dubai",
  AR: "America/Argentina/Buenos_Aires",
  AT: "Europe/Vienna",
  AU: "Australia/Sydney",
  BD: "Asia/Dhaka",
  BE: "Europe/Brussels",
  BR: "America/Sao_Paulo",
  CA: "America/Toronto",
  CH: "Europe/Zurich",
  CL: "America/Santiago",
  CN: "Asia/Shanghai",
  CO: "America/Bogota",
  DE: "Europe/Berlin",
  DK: "Europe/Copenhagen",
  EG: "Africa/Cairo",
  ES: "Europe/Madrid",
  FI: "Europe/Helsinki",
  FR: "Europe/Paris",
  GB: "Europe/London",
  GH: "Africa/Accra",
  ID: "Asia/Jakarta",
  IE: "Europe/Dublin",
  IL: "Asia/Jerusalem",
  IN: "Asia/Kolkata",
  IT: "Europe/Rome",
  JP: "Asia/Tokyo",
  KE: "Africa/Nairobi",
  KR: "Asia/Seoul",
  MA: "Africa/Casablanca",
  MX: "America/Mexico_City",
  MY: "Asia/Kuala_Lumpur",
  NG: "Africa/Lagos",
  NL: "Europe/Amsterdam",
  NO: "Europe/Oslo",
  NZ: "Pacific/Auckland",
  PE: "America/Lima",
  PH: "Asia/Manila",
  PK: "Asia/Karachi",
  PL: "Europe/Warsaw",
  PT: "Europe/Lisbon",
  SA: "Asia/Riyadh",
  SE: "Europe/Stockholm",
  SG: "Asia/Singapore",
  TH: "Asia/Bangkok",
  TR: "Europe/Istanbul",
  TZ: "Africa/Dar_es_Salaam",
  UG: "Africa/Nairobi",
  US: "America/New_York",
  ZA: "Africa/Johannesburg",
};

export function timeZoneForCountry(country: string): string {
  const code = country.trim().toUpperCase();
  if (!code) return "UTC";
  return ZONES[code] ?? "UTC";
}

/** City name for a quota sentence, such as Lagos or London. UTC stays UTC. */
export function zonePlace(timeZone: string): string {
  if (!timeZone || timeZone === "UTC") return "UTC";
  const city = timeZone.split("/").pop() ?? "UTC";
  return city.replaceAll("_", " ");
}

/**
 * Lagos for the owner. Everyone else follows the country on the profile, then the phone
 * or WhatsApp number, then UTC. This zone resets the daily limit and stamps dates.
 */
export function quotaZoneFor(input: {
  userJid: string;
  country: string;
  phone: string;
  ownerJid: string;
  ownerPhone: string;
}): string {
  if (isOwner(input.userJid, input.ownerJid, input.ownerPhone)) return "Africa/Lagos";
  const country = input.country.trim().toUpperCase() || countryFromPhone(input.phone) || countryFromJid(input.userJid) || "";
  return timeZoneForCountry(country);
}

function isOwner(userJid: string, ownerJid: string, ownerPhone: string): boolean {
  if (ownerJid && sameUser(userJid, ownerJid)) return true;
  const digits = phoneDigits(userJid.split("@")[0]?.split(":")[0] ?? "");
  return Boolean(ownerPhone && digits === ownerPhone);
}
