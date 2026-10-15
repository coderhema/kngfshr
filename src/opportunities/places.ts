const PLACE_TO_COUNTRY: Record<string, string> = {
  ng: "NG",
  nigeria: "NG",
  lagos: "NG",
  abuja: "NG",
  ibadan: "NG",
  "port harcourt": "NG",
  gh: "GH",
  ghana: "GH",
  accra: "GH",
  ke: "KE",
  kenya: "KE",
  nairobi: "KE",
  za: "ZA",
  "south africa": "ZA",
  johannesburg: "ZA",
  "cape town": "ZA",
  eg: "EG",
  egypt: "EG",
  cairo: "EG",
  ma: "MA",
  morocco: "MA",
  rw: "RW",
  rwanda: "RW",
  kigali: "RW",
  ug: "UG",
  uganda: "UG",
  kampala: "UG",
  tz: "TZ",
  tanzania: "TZ",
  sn: "SN",
  senegal: "SN",
  dakar: "SN",
  gb: "GB",
  uk: "GB",
  "united kingdom": "GB",
  england: "GB",
  london: "GB",
  manchester: "GB",
  fr: "FR",
  france: "FR",
  paris: "FR",
  de: "DE",
  germany: "DE",
  berlin: "DE",
  nl: "NL",
  netherlands: "NL",
  amsterdam: "NL",
  ie: "IE",
  ireland: "IE",
  dublin: "IE",
  it: "IT",
  italy: "IT",
  rome: "IT",
  milan: "IT",
  es: "ES",
  spain: "ES",
  madrid: "ES",
  pt: "PT",
  portugal: "PT",
  lisbon: "PT",
  be: "BE",
  belgium: "BE",
  brussels: "BE",
  se: "SE",
  sweden: "SE",
  stockholm: "SE",
  no: "NO",
  norway: "NO",
  oslo: "NO",
  dk: "DK",
  denmark: "DK",
  copenhagen: "DK",
  fi: "FI",
  finland: "FI",
  helsinki: "FI",
  pl: "PL",
  poland: "PL",
  warsaw: "PL",
  at: "AT",
  austria: "AT",
  vienna: "AT",
  ch: "CH",
  switzerland: "CH",
  zurich: "CH",
  ae: "AE",
  uae: "AE",
  dubai: "AE",
  us: "US",
  usa: "US",
  "united states": "US",
  "new york": "US",
  "san francisco": "US",
  ca: "CA",
  canada: "CA",
  toronto: "CA",
  au: "AU",
  australia: "AU",
  sydney: "AU",
  melbourne: "AU",
  sg: "SG",
  singapore: "SG",
  jp: "JP",
  japan: "JP",
  tokyo: "JP",
  in: "IN",
  india: "IN",
  bangalore: "IN",
  bengaluru: "IN",
};

const COUNTRY_NAMES: Record<string, string> = {
  NG: "Nigeria",
  GH: "Ghana",
  KE: "Kenya",
  ZA: "South Africa",
  EG: "Egypt",
  GB: "UK",
  FR: "France",
  DE: "Germany",
  NL: "Netherlands",
  IE: "Ireland",
  IT: "Italy",
  ES: "Spain",
  PT: "Portugal",
  BE: "Belgium",
  SE: "Sweden",
  AE: "UAE",
  US: "United States",
  CA: "Canada",
  AU: "Australia",
  SG: "Singapore",
  JP: "Japan",
  IN: "India",
};

export const EMEA_COUNTRIES = new Set([
  "NG", "GH", "KE", "ZA", "EG", "MA", "TN", "RW", "UG", "TZ", "SN", "CI", "CM", "ET",
  "GB", "FR", "DE", "NL", "IE", "IT", "ES", "PT", "BE", "SE", "NO", "DK", "FI", "PL",
  "AT", "CH", "AE", "QA", "SA", "GR", "CZ", "HU", "RO",
]);

export function normalizeCountryCode(value: string): string | undefined {
  const code = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return undefined;
  if (code === "UK") return "GB";
  return code;
}

export function countryCodeFor(location: string): string | undefined {
  const key = location.trim().toLowerCase();
  if (!key || key === "remote" || key === "anywhere" || key === "worldwide" || key === "hybrid") return undefined;
  const direct = PLACE_TO_COUNTRY[key];
  if (direct) return direct;
  const parts = key.split(/[,/|]| - /).map((part) => part.trim()).filter(Boolean);
  for (const part of parts) {
    const code = PLACE_TO_COUNTRY[part];
    if (code) return code;
  }
  for (const [name, code] of Object.entries(PLACE_TO_COUNTRY)) {
    if (name.length < 4) continue;
    if (key.includes(name)) return code;
  }
  return undefined;
}

/** Country names and ISO codes. Cities such as Lagos stay out, so a city query is not every listing in that country. */
const COUNTRY_QUERY_KEYS = new Set([
  "ng",
  "nigeria",
  "gh",
  "ghana",
  "ke",
  "kenya",
  "za",
  "south africa",
  "eg",
  "egypt",
  "ma",
  "morocco",
  "rw",
  "rwanda",
  "ug",
  "uganda",
  "tz",
  "tanzania",
  "sn",
  "senegal",
  "gb",
  "uk",
  "united kingdom",
  "england",
  "fr",
  "france",
  "de",
  "germany",
  "nl",
  "netherlands",
  "ie",
  "ireland",
  "it",
  "italy",
  "es",
  "spain",
  "pt",
  "portugal",
  "be",
  "belgium",
  "se",
  "sweden",
  "no",
  "norway",
  "dk",
  "denmark",
  "fi",
  "finland",
  "pl",
  "poland",
  "at",
  "austria",
  "ch",
  "switzerland",
  "ae",
  "uae",
  "us",
  "usa",
  "united states",
  "ca",
  "canada",
  "au",
  "australia",
  "sg",
  "singapore",
  "jp",
  "japan",
  "in",
  "india",
]);

export function countryName(code: string): string {
  if (!code) return "";
  return COUNTRY_NAMES[code] ?? code;
}

/** ISO code when the whole place is a country. Undefined for cities, including Lagos. */
export function countryQueryCode(place: string): string | undefined {
  const key = place.trim().toLowerCase();
  if (!COUNTRY_QUERY_KEYS.has(key)) return undefined;
  return PLACE_TO_COUNTRY[key];
}

export function isRemoteWord(value: string): boolean {
  return /^(remote|anywhere|worldwide)$/i.test(value.trim());
}

/** Two-letter codes that are also ordinary words. "it" is industrial training, not Italy, unless they write Italy. */
const AMBIGUOUS_PLACE = new Set(["it", "in", "no", "be", "at", "is"]);

/** A city, country, or region name from the place list. Undefined for ordinary words. */
export function matchPlaceName(phrase: string): string | undefined {
  const key = phrase.trim().toLowerCase();
  if (!key || AMBIGUOUS_PLACE.has(key)) return undefined;
  if (!Object.prototype.hasOwnProperty.call(PLACE_TO_COUNTRY, key)) return undefined;
  return key;
}
