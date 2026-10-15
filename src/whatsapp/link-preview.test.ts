import { describe, expect, it } from "vitest";

import { createLinkPreviewLoader, type PreviewPage } from "./link-preview.js";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

function page(body: string | Uint8Array, init: { ok?: boolean; type?: string } = {}): PreviewPage {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  return {
    ok: init.ok ?? true,
    status: init.ok === false ? 500 : 200,
    headers: { get: (name) => (name.toLowerCase() === "content-type" ? (init.type ?? "text/html") : null) },
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => {
      const copy = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(copy).set(bytes);
      return copy;
    },
  };
}

describe("link previews", () => {
  it("reads Open Graph tags, caches the page, and keeps a small JPEG thumbnail", async () => {
    const seen: string[] = [];
    let now = 1_000;
    const load = createLinkPreviewLoader({
      now: () => now,
      timeoutMs: 1_000,
      fetch: async (url) => {
        seen.push(url);
        if (url.endsWith(".jpg")) return page(JPEG, { type: "image/jpeg" });
        return page(`
          <html><head>
            <meta property="og:title" content="Ward nurse &amp; midwife">
            <meta property="og:description" content="Lagos hospital">
            <meta property="og:image" content="/thumb.jpg">
          </head></html>
        `);
      },
    });
    const first = await load("https://jobs.example/nurse");
    const second = await load("https://jobs.example/nurse");
    expect(first).toMatchObject({
      url: "https://jobs.example/nurse",
      matchedText: "https://jobs.example/nurse",
      title: "Ward nurse & midwife",
      description: "Lagos hospital",
    });
    expect(first?.jpegThumbnail?.[0]).toBe(0xff);
    expect(second).toEqual(first);
    expect(seen).toEqual(["https://jobs.example/nurse", "https://jobs.example/thumb.jpg"]);
    now += 7 * 60 * 60 * 1000;
    await load("https://jobs.example/nurse");
    expect(seen).toHaveLength(4);
  });

  it("returns null on a timeout, a failed page, or a private URL", async () => {
    const load = createLinkPreviewLoader({
      timeoutMs: 30,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    expect(await load("https://jobs.example/slow")).toBeNull();
    expect(await load("http://127.0.0.1/secret")).toBeNull();
    expect(await load("not a url")).toBeNull();

    let calls = 0;
    const failing = createLinkPreviewLoader({
      timeoutMs: 1_000,
      fetch: async () => {
        calls += 1;
        return page("nope", { ok: false });
      },
    });
    expect(await failing("https://jobs.example/down")).toBeNull();
    expect(await failing("https://jobs.example/down")).toBeNull();
    expect(calls).toBe(1);
  });
});
