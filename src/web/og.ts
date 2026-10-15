import { brandFile } from "./logo.js";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#FFD94A"/><circle cx="13" cy="17" r="7" fill="#2856C0"/><path d="M18 14l11 3-11 3z" fill="#14233A"/></svg>`;

export function faviconSvg(): string {
  return FAVICON_SVG;
}

/** 1200×630 Fischer card for WhatsApp. Null when brand/og.png is missing. */
export function ogImage(): Buffer | null {
  return brandFile("og.png");
}
