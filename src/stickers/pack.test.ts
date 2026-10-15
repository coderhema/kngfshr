import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { momentMood } from "./moments.js";
import { loadStickerPack, pickSticker, stickerDue } from "./pack.js";

const WEBP = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64");

describe("stickers", () => {
  it("loads the first folder that has a webp and tags moods", () => {
    const root = mkdtempSync(join(tmpdir(), "kngfshr-stickers-"));
    const data = join(root, "data");
    const repo = join(root, "repo");
    mkdirSync(data);
    mkdirSync(repo);
    writeFileSync(join(repo, "wave.webp"), WEBP);
    writeFileSync(join(data, "done.webp"), WEBP);
    writeFileSync(join(data, "stickers.json"), JSON.stringify([{ file: "done.webp", emoji: "🎉", moods: ["submitted", "celebration"] }]));
    const pack = loadStickerPack([data, repo]);
    expect(pack.map((sticker) => sticker.file)).toEqual(["done.webp"]);
    expect(pickSticker(pack, "submitted", 0)?.emoji).toBe("🎉");
    expect(pickSticker(pack, "greeting", 0)).toBeNull();
  });

  it("is occasional and stays quiet for six hours", () => {
    expect(stickerDue(0, 1_000, 0.33)).toBe(true);
    expect(stickerDue(0, 1_000, 0.34)).toBe(false);
    expect(stickerDue(1_000, 1_000 + 60 * 60 * 1000, 0)).toBe(false);
    expect(stickerDue(1_000, 1_000 + 6 * 60 * 60 * 1000, 0)).toBe(true);
  });

  it("maps each mascot sticker to one event and drops unknown moods", () => {
    const pack = loadStickerPack([join(process.cwd(), "stickers")]);
    expect(pickSticker(pack, "greeting", 0)?.file).toBe("ready-for-work.webp");
    expect(pickSticker(pack, "search", 0)?.file).toBe("job-seeker.webp");
    expect(pickSticker(pack, "progress", 0)?.file).toBe("grinding.webp");
    expect(pickSticker(pack, "submitted", 0)?.file).toBe("hired.webp");
    expect(pickSticker(pack, "celebration", 0)?.file).toBe("hired.webp");
    expect(pickSticker(pack, "interview", 0)?.file).toBe("interview-time.webp");

    const root = mkdtempSync(join(tmpdir(), "kngfshr-moods-"));
    writeFileSync(join(root, "extra.webp"), WEBP);
    writeFileSync(
      join(root, "stickers.json"),
      JSON.stringify([{ file: "extra.webp", moods: ["nope", "search"] }]),
    );
    const extra = loadStickerPack([root]);
    expect(extra[0]?.moods).toEqual(["search"]);
    expect(momentMood("any interview tips?")).toBe("interview");
    expect(momentMood("I got the job")).toBe("celebration");
    expect(momentMood("!delete")).toBeNull();
  });
});
