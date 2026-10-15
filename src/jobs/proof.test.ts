import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { imageFromSource, isImage, saveProof } from "./proof.js";

const JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

describe("confirmation proof", () => {
  it("accepts a jpeg, png, or webp and ignores anything else", () => {
    expect(isImage(JPEG)).toBe(true);
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(isImage(png)).toBe(true);
    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    expect(isImage(webp)).toBe(true);
    expect(isImage(Uint8Array.from([0xff, 0xd8]))).toBe(false);
    expect(isImage(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))).toBe(false);
  });

  it("stores the image under a safe file name", () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-proof-"));
    const path = saveProof(dir, "app-1/../secret", JPEG);
    expect(path).toBe(join(dir, "app-1secret.jpg"));
    expect(readFileSync(path ?? "").subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(saveProof(dir, "app-1", Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
    expect(saveProof("", "app-1", JPEG)).toBeNull();
  });

  it("reads a data image or an https image and ignores other sources", async () => {
    const data = `data:image/jpeg;base64,${Buffer.from(JPEG).toString("base64")}`;
    const fromData = await imageFromSource(data, async () => {
      throw new Error("data images stay local");
    });
    expect(fromData && isImage(fromData)).toBe(true);

    let calls = 0;
    const fetchImpl: typeof fetch = async (url) => {
      calls += 1;
      expect(String(url)).toBe("https://cdn.example/confirm.jpg");
      return new Response(JPEG, { status: 200 });
    };
    expect(await imageFromSource("https://cdn.example/confirm.jpg", fetchImpl)).toEqual(JPEG);
    expect(calls).toBe(1);
    expect(await imageFromSource("file:///tmp/secret.jpg", fetchImpl)).toBeNull();
    expect(await imageFromSource("http://cdn.example/confirm.jpg", fetchImpl)).toBeNull();
    expect(calls).toBe(1);
    expect(
      await imageFromSource("https://cdn.example/note.txt", async () => new Response("hello", { status: 200 })),
    ).toBeNull();
  });
});
