import { readFileSync } from "node:fs";
import { join } from "node:path";

const cache = new Map<string, Buffer>();

/** Optimized Fischer assets in brand/. Null when the file is missing. */
export function brandFile(name: string): Buffer | null {
  const hit = cache.get(name);
  if (hit) return hit;
  try {
    const body = readFileSync(join(process.cwd(), "brand", name));
    cache.set(name, body);
    return body;
  } catch {
    return null;
  }
}

/** 64×64 crop of Fischer's head. */
export function logoPng(): Buffer | null {
  return brandFile("favicon.png");
}

/** Square hero, resized for the landing page. */
export function heroWebp(): Buffer | null {
  return brandFile("fischer.webp");
}

/** Header mark, a smaller WebP of the head. */
export function markWebp(): Buffer | null {
  return brandFile("fischer-mark.webp");
}
