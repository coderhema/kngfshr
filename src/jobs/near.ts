import type { CatalogListing } from "../opportunities/types.js";

/** Where the student said they want to work, from their profile. Empty fields mean no preference. */
export interface PlacePreference {
  city: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  wantsRemote: boolean | null;
}

/**
 * 0 is the best fit: their city, or remote when they asked for remote. Then hybrid or remote roles they can
 * reach, then their country, then everywhere else. A listing is never dropped here, only ordered.
 */
export function placeTier(listing: Pick<CatalogListing, "city" | "country" | "remote">, prefer: PlacePreference): number {
  const city = prefer.city.trim().toLowerCase();
  const country = prefer.country.trim().toUpperCase();
  const listingCity = listing.city.trim().toLowerCase();
  const sameCountry = Boolean(country) && listing.country.toUpperCase() === country;
  const sameCity = Boolean(city) && Boolean(listingCity) && (listingCity === city || listingCity.includes(city) || city.includes(listingCity));
  const remote = listing.remote === "remote";
  if (prefer.wantsRemote === true && remote) return 0;
  if (sameCity && (!country || !listing.country || sameCountry)) return 0;
  if (prefer.wantsRemote === false && remote) return 2;
  if (remote || (listing.remote === "hybrid" && sameCountry)) return 1;
  if (sameCountry) return 1;
  return 2;
}

/** Stable: within a tier the incoming order (newest first) stays. */
export function nearFirst<T>(items: readonly T[], prefer: PlacePreference | null, listingOf: (item: T) => Pick<CatalogListing, "city" | "country" | "remote">): T[] {
  if (!prefer || (!prefer.city.trim() && !prefer.country.trim() && prefer.wantsRemote === null)) return [...items];
  return items
    .map((item, index) => ({ item, index, tier: placeTier(listingOf(item), prefer) }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map((entry) => entry.item);
}
