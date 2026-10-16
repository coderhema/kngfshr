import { describe, expect, it } from "vitest";

import { NOMINATIM_USER_AGENT, NominatimGeocoder, interpretNominatim, shouldPin, type GeoCache, type GeoHit } from "./nominatim.js";

describe("shouldPin", () => {
  it("pins an on-site or hybrid city and skips remote", () => {
    expect(shouldPin("on-site", "Lagos, Nigeria")).toBe(true);
    expect(shouldPin("hybrid", "Accra")).toBe(true);
    expect(shouldPin("remote", "Lagos, Nigeria")).toBe(false);
    expect(shouldPin("hybrid", "Remote")).toBe(false);
    expect(shouldPin("", "")).toBe(false);
    expect(shouldPin("on-site", "anywhere")).toBe(false);
  });
});

describe("interpretNominatim", () => {
  it("keeps a city hit and rejects a country or a low-confidence miss", () => {
    const hit = interpretNominatim("Lagos, Nigeria", [
      {
        lat: "6.45407",
        lon: "3.39467",
        display_name: "Lagos, Nigeria",
        importance: 0.7,
        addresstype: "city",
      },
    ]);
    expect(hit).toMatchObject({ latitude: 6.45407, longitude: 3.39467, confidence: 0.7 });
    expect(
      interpretNominatim("Nigeria", [
        { lat: "9", lon: "8", display_name: "Nigeria", importance: 0.8, addresstype: "country" },
      ]),
    ).toBeNull();
    expect(
      interpretNominatim("Lagos, Nigeria", [
        { lat: "6.4", lon: "3.3", display_name: "Lagos, Nigeria", importance: 0.1, addresstype: "city" },
      ]),
    ).toBeNull();
    expect(
      interpretNominatim("Lagos, Nigeria", [
        { lat: "51.5", lon: "-0.1", display_name: "London, United Kingdom", importance: 0.9, addresstype: "city" },
      ]),
    ).toBeNull();
  });
});

describe("NominatimGeocoder", () => {
  it("waits a second between calls, caches hits and misses, and skips the network after a hit", async () => {
    const sleeps: number[] = [];
    let now = 1_000;
    const fetches: string[] = [];
    const cache = new MemoryCache();
    const geocoder = new NominatimGeocoder({
      cache,
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      minGapMs: 1000,
      fetchImpl: async (url, init) => {
        fetches.push(String(url));
        expect(new Headers(init?.headers).get("user-agent")).toBe(NOMINATIM_USER_AGENT);
        const query = new URL(String(url)).searchParams.get("q") ?? "";
        const body = query.toLowerCase().includes("nowhere")
          ? []
          : [{ lat: "6.45", lon: "3.4", display_name: "Lagos, Nigeria", importance: 0.6, addresstype: "city" }];
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    const first = await geocoder.geocode("Lagos, Nigeria");
    const second = await geocoder.geocode("  Lagos,   Nigeria ");
    const miss = await geocoder.geocode("Nowhere");
    const again = await geocoder.geocode("Nowhere");
    expect(first?.latitude).toBe(6.45);
    expect(second).toEqual(first);
    expect(miss).toBeNull();
    expect(again).toBeNull();
    expect(fetches).toHaveLength(2);
    expect(sleeps).toEqual([1000]);
  });

  it("does not cache a network failure", async () => {
    let calls = 0;
    const geocoder = new NominatimGeocoder({
      cache: new MemoryCache(),
      now: () => 0,
      sleep: async () => {},
      minGapMs: 0,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) throw new Error("offline");
        return new Response(
          JSON.stringify([{ lat: "6.45", lon: "3.4", display_name: "Lagos, Nigeria", importance: 0.6, addresstype: "city" }]),
          { status: 200 },
        );
      },
    });
    expect(await geocoder.geocode("Lagos, Nigeria")).toBeNull();
    expect((await geocoder.geocode("Lagos, Nigeria"))?.latitude).toBe(6.45);
    expect(calls).toBe(2);
  });
});

class MemoryCache implements GeoCache {
  private readonly rows = new Map<string, { hit: GeoHit | null }>();

  get(query: string): { hit: GeoHit | null } | null {
    return this.rows.get(query) ?? null;
  }

  set(query: string, hit: GeoHit | null): void {
    this.rows.set(query, { hit });
  }
}
