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
      expect(html).toContain("https://wa.me/2348023008587?text=Hi%20kngfshr%20%F0%9F%91%8B");
      expect(html.split("Chat on WhatsApp").length - 1).toBeGreaterThanOrEqual(3);
      expect(html).toContain("Add to your group");
      expect(html).toContain("!join");
      expect(html).toContain("!delete");
      expect(html).toContain("Two confirmed applications a day");
      expect(html).toContain("Proof screenshot");
      expect(html).toContain("for students everywhere");
      expect(html).toContain("Your language");
      expect(html).toContain("Students everywhere, from high school");
      expect(html).not.toContain("students in EMEA");
      expect(html).not.toContain("Nigeria is home");
      expect(html).toContain("Voice notes");
      expect(html).toContain('property="og:image" content="https://kngfshr.example/og.png"');
      expect(html).toContain('rel="icon" href="/favicon.ico?v=2"');
      expect(html).toContain('rel="icon" href="/favicon.png?v=2" type="image/png" sizes="32x32"');
      expect(html).toContain('rel="apple-touch-icon" href="/apple-touch-icon.png?v=2"');
      expect(html).toContain('rel="manifest" href="/site.webmanifest?v=2"');
      expect(html).not.toContain("favicon.svg");
      expect(html).toContain('src="/fischer-mark.webp"');
      expect(html).toContain('src="/fischer.webp"');
      expect(html).toContain("Meet Fischer, your career guide");
      expect(html).toContain('alt="Fischer, a yellow and blue kingfisher"');
      expect(html).toContain("#4d49fc");
      expect(html).toContain("#e2e2e2");
      expect(html).toContain("#595959");
      expect(html).toContain("#e4ff97");
      expect(html).toContain("#33dfdf");
      expect(html).toContain("#b98e01");
      expect(html).toContain("JetBrains Mono");
      expect(html).toContain("font-weight: 320");
      expect(html).toContain("box-shadow: 0 24px 70px rgba(0,0,0,.1)");
      expect(html.match(/box-shadow/g)?.length).toBe(1);
      expect(html).not.toContain("#0075de");
      expect(html).not.toContain("#02093a");
      expect(html).not.toContain("Source Serif");
      expect(html).toContain("ph-duotone");
      expect(html).toContain("ph-fill ph-whatsapp-logo");
      expect(html).not.toContain("ph-duotone ph-whatsapp-logo");
      expect(html.split("ph-fill ph-whatsapp-logo").length - 1).toBe(4);
      expect(html).toContain("/src/fill/style.css");
      expect(html).toContain("drag me");
      expect(html).toContain("touch-action: none");
      expect(html).toContain("ArrowLeft");
      expect(html).toContain("fonts.googleapis.com");
      expect(html).toContain("frontend internship in Lagos");
      expect(html).toContain("Free · No signup · Replies in seconds");
      expect(html).toContain('id="stats"');
      expect(html).toContain('hidden');
      expect(html).toContain('"/stats.json"');
      expect(html).not.toMatch(/<script\b[^>]*\ssrc=/i);
      expect(html.toLowerCase()).not.toContain("analytics");
      expect(html.toLowerCase()).not.toContain("googletagmanager");

      const icon = await fetch(`http://127.0.0.1:${hosted.port}/favicon.png`);
      expect(icon.status).toBe(200);
      expect(icon.headers.get("content-type")).toContain("image/png");
      const logo = Buffer.from(await icon.arrayBuffer());
      expect(logo.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      expect(pngSize(logo)).toEqual({ width: 32, height: 32 });

      const ico = await fetch(`http://127.0.0.1:${hosted.port}/favicon.ico`);
      expect(ico.status).toBe(200);
      expect(ico.headers.get("content-type")).toContain("image/x-icon");
      const icoBytes = Buffer.from(await ico.arrayBuffer());
      expect(icoBytes.readUInt16LE(0)).toBe(0);
      expect(icoBytes.readUInt16LE(2)).toBe(1);
      expect(icoBytes.readUInt16LE(4)).toBe(3);
      expect([6, 22, 38].map((offset) => icoBytes[offset])).toEqual([16, 32, 48]);

      const touch = await fetch(`http://127.0.0.1:${hosted.port}/apple-touch-icon.png`);
      expect(touch.status).toBe(200);
      expect(pngSize(Buffer.from(await touch.arrayBuffer()))).toEqual({ width: 180, height: 180 });
      const icon192 = await fetch(`http://127.0.0.1:${hosted.port}/icon-192.png`);
      expect(pngSize(Buffer.from(await icon192.arrayBuffer()))).toEqual({ width: 192, height: 192 });
      const icon512 = await fetch(`http://127.0.0.1:${hosted.port}/icon-512.png`);
      expect(pngSize(Buffer.from(await icon512.arrayBuffer()))).toEqual({ width: 512, height: 512 });

      const manifest = await fetch(`http://127.0.0.1:${hosted.port}/site.webmanifest`);
      expect(manifest.status).toBe(200);
      expect(manifest.headers.get("content-type")).toContain("application/manifest+json");
      const manifestBody = (await manifest.json()) as { icons: Array<{ src: string; sizes: string }> };
      expect(manifestBody.icons.map((item) => item.src)).toEqual(["/icon-192.png?v=2", "/icon-512.png?v=2"]);
      expect(manifestBody.icons.map((item) => item.sizes)).toEqual(["192x192", "512x512"]);

      const svg = await fetch(`http://127.0.0.1:${hosted.port}/favicon.svg`);
      expect(svg.status).toBe(200);
      expect(svg.headers.get("content-type")).toContain("image/svg+xml");

      const powered = html.match(/<a class="powered[^"]*"[^>]*>.*?<\/a>/g) ?? [];
      expect(powered).toHaveLength(2);
      for (const badge of powered) {
        expect(badge).toContain('href="https://exa.ai"');
        expect(badge).toContain('target="_blank"');
        expect(badge).toContain('rel="noopener noreferrer"');
        expect(badge).toContain('src="/exa-logo.svg"');
        expect(badge).toContain('alt="Exa"');
        expect(badge).toContain("Powered by");
      }
      expect(html).not.toContain("tinyfish");
      const exa = await fetch(`http://127.0.0.1:${hosted.port}/exa-logo.svg`);
      expect(exa.status).toBe(200);
      expect(exa.headers.get("content-type")).toBe("image/svg+xml");
      const exaSvg = await exa.text();
      expect(exaSvg).toMatch(/^<svg[^>]*viewBox="0 0 413 129"/);
      expect(exaSvg).not.toMatch(/<script|href=/i);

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

      const sticker = await fetch(`http://127.0.0.1:${hosted.port}/stickers/ready-for-work.webp`);
      expect(sticker.status).toBe(200);
      expect(sticker.headers.get("content-type")).toBe("image/webp");
      expect((await fetch(`http://127.0.0.1:${hosted.port}/stickers/../.env`)).status).toBe(404);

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
    expect(html).not.toContain("evil.example");
    expect(html.match(/<script/gi)?.length).toBe(1);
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

function pngSize(png: Buffer): { width: number; height: number } {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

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
