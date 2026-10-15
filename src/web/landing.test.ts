import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { startCvHost } from "../cv/host.js";
import { landingHtml, requestOrigin } from "./landing.js";
import { OG_HEIGHT, OG_WIDTH, ogImage } from "./og.js";

describe("landing page", () => {
  it("is a public page with the chat link, the group steps, and no tracking", async () => {
    const hosted = await startCvHost({ host: "127.0.0.1", port: 0, resolve: () => null });
    try {
      const home = await fetch(`http://127.0.0.1:${hosted.port}/`, {
        headers: { "x-forwarded-proto": "https", "x-forwarded-host": "kngfshr.example" },
      });
      expect(home.status).toBe(200);
      expect(home.headers.get("content-type")).toContain("text/html");
      expect(home.headers.get("content-security-policy")).toContain("default-src 'none'");
      const html = await home.text();
      expect(html).toContain("Chat on WhatsApp");
      expect(html).toContain("https://wa.me/2348023008587?text=Hi%20kngfshr");
      expect(html).toContain("Add to your group");
      expect(html).toContain("!join");
      expect(html).toContain("!delete");
      expect(html).toContain("Two confirmed applications a day");
      expect(html).toContain("Proof screenshot");
      expect(html).toContain("Pidgin and French");
      expect(html).toContain("Voice notes");
      expect(html).toContain('property="og:image" content="https://kngfshr.example/og.png"');
      expect(html).toContain('rel="icon" href="/favicon.png"');
      expect(html).toContain('src="/fischer-mark.webp"');
      expect(html).toContain('src="/fischer.webp"');
      expect(html).toContain("Meet Fischer, your career guide");
      expect(html).toContain('alt="Fischer, a yellow and blue kingfisher"');
      expect(html).toContain("#FFD94A");
      expect(html).toContain("#2856c0");
      expect(html.toLowerCase()).not.toContain("<script");
      expect(html.toLowerCase()).not.toContain("google");
      expect(html.toLowerCase()).not.toContain("analytics");

      const icon = await fetch(`http://127.0.0.1:${hosted.port}/favicon.png`);
      expect(icon.status).toBe(200);
      expect(icon.headers.get("content-type")).toContain("image/png");
      const logo = Buffer.from(await icon.arrayBuffer());
      expect(logo.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      expect(logo.readUInt32BE(16)).toBe(64);
      expect(logo.readUInt32BE(20)).toBe(64);

      const svg = await fetch(`http://127.0.0.1:${hosted.port}/favicon.svg`);
      expect(svg.status).toBe(200);
      expect(svg.headers.get("content-type")).toContain("image/svg+xml");

      const image = await fetch(`http://127.0.0.1:${hosted.port}/og.png`);
      expect(image.status).toBe(200);
      expect(image.headers.get("content-type")).toBe("image/png");
      const png = Buffer.from(await image.arrayBuffer());
      expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      expect(png.readUInt32BE(16)).toBe(OG_WIDTH);
      expect(png.readUInt32BE(20)).toBe(OG_HEIGHT);
      expect(png.byteLength).toBeLessThan(300_000);

      const hero = await fetch(`http://127.0.0.1:${hosted.port}/fischer.webp`);
      expect(hero.status).toBe(200);
      expect(hero.headers.get("content-type")).toBe("image/webp");
      const heroBytes = Buffer.from(await hero.arrayBuffer());
      expect(heroBytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(heroBytes.subarray(8, 12).toString("ascii")).toBe("WEBP");

      const mark = await fetch(`http://127.0.0.1:${hosted.port}/fischer-mark.webp`);
      expect(mark.status).toBe(200);
      expect(mark.headers.get("content-type")).toBe("image/webp");

      expect((await fetch(`http://127.0.0.1:${hosted.port}/healthz`)).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${hosted.port}/pair`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${hosted.port}/dashboard`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${hosted.port}/`, { method: "POST" })).status).toBe(404);
    } finally {
      await closeServer(hosted.server);
    }
  });

  it("ignores a host header that is not a hostname", () => {
    const html = landingHtml(
      requestOrigin({ headers: { host: 'evil.example/"><script>' } } as never),
    );
    expect(html).toContain('content="/og.png"');
    expect(html).not.toContain("<script");
    const preview = ogImage();
    expect(preview).not.toBeNull();
    if (!preview) return;
    expect(preview.byteLength).toBeGreaterThan(8);
    const pixels = decodePngRgb(preview);
    expect(pixels[0]).toBe(255);
    expect(pixels[1]).toBe(217);
    expect(pixels[2]).toBe(74);
  });
});

function decodePngRgb(png: Buffer): Buffer {
  const idats: Buffer[] = [];
  let width = 0;
  let height = 0;
  let color = 0;
  let offset = 8;
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      color = data[9] ?? 0;
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  if (color !== 2) throw new Error(`Expected truecolor PNG, got color type ${color}`);
  const raw = inflateSync(Buffer.concat(idats));
  const stride = width * 3;
  const out = Buffer.alloc(height * stride);
  let src = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[src] ?? 0;
    src += 1;
    const row = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 3 ? (out[row + x - 3] ?? 0) : 0;
      const up = y > 0 ? (out[row - stride + x] ?? 0) : 0;
      const upLeft = y > 0 && x >= 3 ? (out[row - stride + x - 3] ?? 0) : 0;
      out[row + x] = ((raw[src + x] ?? 0) + pngPredictor(filter, left, up, upLeft)) & 255;
    }
    src += stride;
  }
  return out;
}

function pngPredictor(filter: number, left: number, up: number, upLeft: number): number {
  switch (filter) {
    case 0:
      return 0;
    case 1:
      return left;
    case 2:
      return up;
    case 3:
      return (left + up) >> 1;
    case 4:
      return paeth(left, up, upLeft);
    default: {
      const unexpected: never = filter as never;
      throw new Error(`Unexpected PNG filter ${String(unexpected)}`);
    }
  }
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upLeftDistance = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
  if (upDistance <= upLeftDistance) return up;
  return upLeft;
}

function closeServer(server: { close: (callback: (error?: Error) => void) => void }): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
