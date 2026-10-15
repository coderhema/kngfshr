import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_PROOF_BYTES = 4_000_000;

export function isImage(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8 || bytes.byteLength > MAX_PROOF_BYTES) return false;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45;
}

/** Writes a confirmation image. Returns the path, or null when the bytes are not an image. */
export function saveProof(directory: string, applicationId: string, bytes: Uint8Array): string | null {
  if (!isImage(bytes)) return null;
  const safe = applicationId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  if (!directory || !safe) return null;
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${safe}.jpg`);
  writeFileSync(path, bytes);
  return path;
}

/** Downloads an https image or a data:image URL. Other sources are ignored. */
export async function imageFromSource(source: string, fetchImpl: typeof fetch = fetch): Promise<Uint8Array | null> {
  const trimmed = source.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:image/")) {
    const comma = trimmed.indexOf(",");
    if (comma < 0) return null;
    try {
      const bytes = Uint8Array.from(atob(trimmed.slice(comma + 1)), (char) => char.charCodeAt(0));
      return isImage(bytes) ? bytes : null;
    } catch {
      return null;
    }
  }
  if (!trimmed.startsWith("https://")) return null;
  try {
    const response = await fetchImpl(trimmed, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    return isImage(bytes) ? bytes : null;
  } catch {
    return null;
  }
}
