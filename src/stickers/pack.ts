import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export type StickerMood = "greeting" | "search" | "progress" | "submitted" | "celebration" | "interview";

export interface Sticker {
  file: string;
  path: string;
  emoji: string;
  moods: StickerMood[];
}

export const STICKER_GAP_MS = 6 * 60 * 60 * 1000;

/** First directory that contains a webp wins. DATA_DIR/stickers should be listed before the repo pack. */
export function loadStickerPack(directories: readonly string[]): Sticker[] {
  for (const directory of directories) {
    const pack = readPack(directory);
    if (pack.length > 0) return pack;
  }
  return [];
}

export function pickSticker(pack: readonly Sticker[], mood: StickerMood, unitRandom: number): Sticker | null {
  const matches = pack.filter((sticker) => sticker.moods.includes(mood) || (mood === "submitted" && sticker.moods.includes("celebration")));
  if (matches.length === 0) return null;
  const unit = Math.min(0.999, Math.max(0, unitRandom));
  const index = Math.min(matches.length - 1, Math.floor(unit * matches.length));
  return matches[index] ?? null;
}

/** Occasional, and never twice for the same chat inside six hours. */
export function stickerDue(lastAt: number, now: number, unitRandom: number): boolean {
  if (lastAt > 0 && now - lastAt < STICKER_GAP_MS) return false;
  return unitRandom < 0.34;
}

function readPack(directory: string): Sticker[] {
  if (!directory || !existsSync(directory)) return [];
  let names: string[] = [];
  try {
    names = readdirSync(directory).filter((name) => name.toLowerCase().endsWith(".webp"));
  } catch {
    return [];
  }
  if (names.length === 0) return [];
  const tagged = readTags(directory);
  const stickers: Sticker[] = [];
  for (const file of names.sort()) {
    const path = join(directory, file);
    const tag = tagged.find((item) => item.file === file);
    stickers.push({
      file,
      path,
      emoji: tag?.emoji || "✨",
      moods: tag?.moods?.length ? tag.moods : ["greeting", "celebration"],
    });
  }
  return stickers;
}

function knownMood(value: unknown): StickerMood | null {
  if (typeof value !== "string") return null;
  switch (value) {
    case "greeting":
    case "search":
    case "progress":
    case "submitted":
    case "celebration":
    case "interview":
      return value;
    default:
      return null;
  }
}

function readTags(directory: string): Array<{ file: string; emoji?: string; moods?: StickerMood[] }> {
  const path = join(directory, "stickers.json");
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      const record = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
      if (!record || typeof record.file !== "string") return [];
      const moods = Array.isArray(record.moods)
        ? record.moods.flatMap((mood) => {
            const known = knownMood(mood);
            return known ? [known] : [];
          })
        : [];
      return [{ file: record.file, ...(typeof record.emoji === "string" ? { emoji: record.emoji } : {}), moods }];
    });
  } catch {
    return [];
  }
}
