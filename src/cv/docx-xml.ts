import { strFromU8, unzipSync } from "fflate";

/**
 * Mammoth skips Word text boxes, which is how a lot of Canva exports store
 * the contact line. Every `w:t` in the package is still the document text.
 */
export function docxXmlText(bytes: Uint8Array): string {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return "";
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    return "";
  }
  const chunks: string[] = [];
  for (const name of Object.keys(files).sort()) {
    if (!name.startsWith("word/") || !name.endsWith(".xml") || name.includes("/_rels/")) continue;
    const data = files[name];
    if (!data) continue;
    const text = paragraphsFromWordXml(strFromU8(data));
    if (text) chunks.push(text);
  }
  return chunks.join("\n");
}

function paragraphsFromWordXml(xml: string): string {
  const lines: string[] = [];
  for (const paragraph of xml.split(/<\/w:p>/)) {
    const bits: string[] = [];
    for (const match of paragraph.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)) {
      bits.push(decodeXml(match[1] ?? ""));
    }
    const line = bits.join("").replace(/[^\S\n]+/g, " ").trim();
    if (line) lines.push(line);
  }
  return lines.join("\n");
}

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
}
