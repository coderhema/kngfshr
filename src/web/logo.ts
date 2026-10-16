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

/** Bumps every icon URL so browsers drop a cached favicon. */
export const ICON_VERSION = "2";

const BRAND_ICONS: Record<string, { file: string; type: string }> = {
  "/favicon.ico": { file: "favicon.ico", type: "image/x-icon" },
  "/favicon.png": { file: "favicon.png", type: "image/png" },
  "/apple-touch-icon.png": { file: "apple-touch-icon.png", type: "image/png" },
  "/icon-192.png": { file: "icon-192.png", type: "image/png" },
  "/icon-512.png": { file: "icon-512.png", type: "image/png" },
};

/** A generated Fischer icon, or null when the file is missing. */
export function brandIcon(pathname: string): { body: Buffer; type: string } | null {
  const icon = BRAND_ICONS[pathname];
  if (!icon) return null;
  const body = brandFile(icon.file);
  if (!body) return null;
  return { body, type: icon.type };
}

/** Web manifest for the 192 and 512 icons. The icon URLs carry the cache buster. */
export function webManifest(): string {
  const version = ICON_VERSION;
  return JSON.stringify({
    name: "kngfshr",
    short_name: "kngfshr",
    icons: [
      { src: `/icon-192.png?v=${version}`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `/icon-512.png?v=${version}`, sizes: "512x512", type: "image/png", purpose: "any" },
    ],
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
  });
}

/** Square hero, resized for the landing page. */
export function heroWebp(): Buffer | null {
  return brandFile("fischer.webp");
}

/** Header mark, a smaller WebP of the head. */
export function markWebp(): Buffer | null {
  return brandFile("fischer-mark.webp");
}

/** TinyFish's official horizontal logo, copied unmodified from tinyfish.ai/TF-Logos. */
export function tinyfishLogo(): Buffer | null {
  return brandFile("tinyfish-logo.svg");
}

const STICKER_FILES = new Set([
  "ready-for-work.webp",
  "job-seeker.webp",
  "grinding.webp",
  "hired.webp",
  "interview-time.webp",
]);

/** A named sticker from stickers/. Null unless the name is one of the pack files. */
export function stickerWebp(name: string): Buffer | null {
  if (!STICKER_FILES.has(name)) return null;
  const key = `sticker:${name}`;
  const hit = cache.get(key);
  if (hit) return hit;
  try {
    const body = readFileSync(join(process.cwd(), "stickers", name));
    cache.set(key, body);
    return body;
  } catch {
    return null;
  }
}
