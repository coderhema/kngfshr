/** Nominatim asks for an identifying User-Agent and at most one request a second. */
export const NOMINATIM_USER_AGENT = "kngfshr/1.0 (student career bot)";
const MIN_GAP_MS = 1000;
const SEARCH_URL = "https://nominatim.openstreetmap.org/search";

export interface GeoHit {
  latitude: number;
  longitude: number;
  name: string;
  address: string;
  confidence: number;
}

export interface GeoCache {
  get(query: string): { hit: GeoHit | null } | null;
  set(query: string, hit: GeoHit | null, now: number): void;
}

const REMOTE_PLACE = /^(remote|anywhere|worldwide|work from home)$/i;
const BROAD = new Set(["country", "continent", "state", "region"]);

/** Remote jobs get no pin. A city or office address on an onsite or hybrid role does. */
export function shouldPin(workplace: string, place: string): boolean {
  if (workplace.trim().toLowerCase() === "remote") return false;
  const spot = place.trim();
  if (!spot || REMOTE_PLACE.test(spot) || /^remote\b/i.test(spot)) return false;
  return true;
}

export function interpretNominatim(query: string, body: unknown): GeoHit | null {
  if (!Array.isArray(body) || body.length === 0) return null;
  const item = body[0];
  if (!item || typeof item !== "object") return null;
  const record = item as {
    lat?: unknown;
    lon?: unknown;
    display_name?: unknown;
    importance?: unknown;
    addresstype?: unknown;
    type?: unknown;
  };
  const latitude = Number(record.lat);
  const longitude = Number(record.lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const kind = String(record.addresstype || record.type || "").toLowerCase();
  const importance = typeof record.importance === "number" ? record.importance : 0;
  const city = query.split(",")[0]?.trim().toLowerCase() ?? "";
  const display = typeof record.display_name === "string" ? record.display_name : "";
  if (city.length > 2 && !display.toLowerCase().includes(city)) return null;
  if (BROAD.has(kind)) return null;
  if (importance < 0.2) return null;
  const address = display || query;
  const name = address.split(",")[0]?.trim() || query;
  return { latitude, longitude, name, address, confidence: importance };
}

export class NominatimGeocoder {
  private lastAt = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly options: {
      fetchImpl: typeof fetch;
      cache: GeoCache;
      sleep: (ms: number) => Promise<void>;
      now: () => number;
      minGapMs?: number;
    },
  ) {}

  geocode(query: string): Promise<GeoHit | null> {
    const run = this.chain.then(() => this.lookup(query));
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async lookup(query: string): Promise<GeoHit | null> {
    const key = query.trim().toLowerCase().replace(/\s+/g, " ");
    if (!key) return null;
    const cached = this.options.cache.get(key);
    if (cached) return cached.hit;
    const gap = this.options.minGapMs ?? MIN_GAP_MS;
    const wait = this.lastAt === 0 ? 0 : gap - (this.options.now() - this.lastAt);
    if (wait > 0) await this.options.sleep(wait);
    this.lastAt = this.options.now();
    let hit: GeoHit | null = null;
    try {
      const url = `${SEARCH_URL}?format=jsonv2&limit=1&q=${encodeURIComponent(query.trim())}`;
      const response = await this.options.fetchImpl(url, {
        headers: { accept: "application/json", "user-agent": NOMINATIM_USER_AGENT },
      });
      if (!response.ok) return null;
      hit = interpretNominatim(query, await response.json());
    } catch {
      return null;
    }
    this.options.cache.set(key, hit, this.options.now());
    return hit;
  }
}
