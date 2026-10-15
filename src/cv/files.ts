import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { assertNever } from "../assert-never.js";

export type CvKind = "pdf" | "docx" | "image";

export interface StoredCv {
  token: string;
  fileName: string;
  mime: string;
}

const STORED_FILES: Array<{ ext: string; mime: string }> = [
  { ext: ".pdf", mime: "application/pdf" },
  { ext: ".docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  { ext: ".jpg", mime: "image/jpeg" },
  { ext: ".png", mime: "image/png" },
];

export class CvVault {
  constructor(private readonly directory: string) {}

  save(input: {
    previousToken: string;
    bytes: Uint8Array;
    fileName: string;
    kind: CvKind;
  }): StoredCv {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const token = randomBytes(16).toString("hex");
    const { ext, mime } = storedFile(input.kind, input.fileName);
    writeFileSync(join(this.directory, `${token}${ext}`), input.bytes, { mode: 0o600 });
    if (input.previousToken && input.previousToken !== token) this.removeToken(input.previousToken);
    return { token, fileName: displayName(input.fileName, ext), mime };
  }

  removeToken(token: string): void {
    if (!isToken(token)) return;
    for (const { ext } of STORED_FILES) {
      rmSync(join(this.directory, `${token}${ext}`), { force: true });
    }
  }

  fileFor(token: string): { path: string; mime: string } | null {
    if (!isToken(token)) return null;
    for (const { ext, mime } of STORED_FILES) {
      const path = join(this.directory, `${token}${ext}`);
      if (existsSync(path)) return { path, mime };
    }
    return null;
  }

  /** Bytes of a stored CV. Null when the token is missing or the file cannot be read. */
  bytesFor(token: string): { bytes: Uint8Array; mime: string } | null {
    const file = this.fileFor(token);
    if (!file) return null;
    try {
      return { bytes: readFileSync(file.path), mime: file.mime };
    } catch {
      return null;
    }
  }
}

export function isToken(token: string): boolean {
  return /^[a-f0-9]{32}$/.test(token);
}

export function cvTokenFromPath(url: string): string | null {
  const path = url.split("?")[0] ?? "";
  const match = path.match(/^\/cv\/([a-f0-9]{32})$/);
  return match?.[1] ?? null;
}

export function publicCvUrl(base: string, token: string): string | null {
  if (!base || !isToken(token)) return null;
  return `${base.replace(/\/$/, "")}/cv/${token}`;
}

export type CvDelivery =
  | { mode: "upload"; url: string }
  | { mode: "link"; url: string }
  | { mode: "local" };

export function cvDelivery(profile: { cvToken: string; cvUrl: string }, publicBase: string): CvDelivery | null {
  const hosted = publicCvUrl(publicBase, profile.cvToken);
  if (hosted) return { mode: "upload", url: hosted };
  if (profile.cvUrl) return { mode: "link", url: profile.cvUrl };
  if (profile.cvToken) return { mode: "local" };
  return null;
}

function storedFile(kind: CvKind, fileName: string): { ext: string; mime: string } {
  switch (kind) {
    case "pdf":
      return { ext: ".pdf", mime: "application/pdf" };
    case "docx":
      return { ext: ".docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    case "image":
      if (fileName.toLowerCase().endsWith(".png")) return { ext: ".png", mime: "image/png" };
      return { ext: ".jpg", mime: "image/jpeg" };
    default:
      return assertNever(kind);
  }
}

function displayName(fileName: string, ext: string): string {
  const cleaned = fileName.replace(/[\r\n"/\\]/g, "").trim().slice(0, 80);
  if (cleaned) return cleaned;
  return `cv${ext}`;
}
