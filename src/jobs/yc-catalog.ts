import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { YcPublicCompany } from "./yc-sheet.js";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "yc-public.json");

/**
 * Ordinary words and employers the curated list already owns.
 * A seeded name must not turn "visa" or "target" into a company.
 */
const STOP = new Set([
  "visa",
  "target",
  "apple",
  "google",
  "meta",
  "amazon",
  "stripe",
  "shell",
  "jobs",
  "job",
  "hiring",
  "startup",
  "remote",
  "the",
  "and",
  "for",
  "inc",
  "llc",
  "company",
  "careers",
  "data",
  "open",
  "work",
  "team",
  "labs",
  "lab",
  "app",
  "apps",
  "health",
  "finance",
  "capital",
  "studio",
  "studios",
  "systems",
  "system",
  "digital",
  "global",
  "group",
  "home",
  "link",
  "role",
  "roles",
  "pay",
  "founder",
  "email",
  "public",
  "view",
  "apply",
  "hybrid",
  "london",
  "india",
  "nigeria",
]);

let cached: readonly YcPublicCompany[] | null = null;
let phrases: Map<string, string> | null = null;

export function loadYcCatalog(): readonly YcPublicCompany[] {
  if (cached) return cached;
  try {
    const parsed: unknown = JSON.parse(readFileSync(FILE, "utf8"));
    cached = Array.isArray(parsed) ? parsed.filter(isCompany) : [];
  } catch {
    cached = [];
  }
  return cached;
}

export function ycCompanyByName(name: string): YcPublicCompany | null {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  const slug = key.replace(/[^a-z0-9]+/g, "");
  return loadYcCatalog().find((company) => company.name.toLowerCase() === key || company.slug === slug) ?? null;
}

/** Phrase to display name. Curated employers are not included. */
export function ycEmployerPhrases(): ReadonlyMap<string, string> {
  if (phrases) return phrases;
  const map = new Map<string, string>();
  for (const company of loadYcCatalog()) {
    const phrase = company.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!phrase || phrase.length < 3 || STOP.has(phrase)) continue;
    map.set(phrase, company.name);
    const slug = phrase.replace(/ /g, "");
    if (slug !== phrase && slug.length >= 3 && !STOP.has(slug) && !map.has(slug)) map.set(slug, company.name);
  }
  phrases = map;
  return map;
}

export function ycPhraseWords(): number {
  let longest = 1;
  for (const phrase of ycEmployerPhrases().keys()) longest = Math.max(longest, phrase.split(" ").length);
  return longest;
}

function isCompany(value: unknown): value is YcPublicCompany {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.name === "string" && typeof row.slug === "string" && Array.isArray(row.sampleRoles);
}
