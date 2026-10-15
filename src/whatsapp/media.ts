import { downloadMediaMessage } from "@whiskeysockets/baileys";
import pino from "pino";

import { unwrapMessage, type RawInbound } from "./normalize.js";

const logger = pino({ level: "silent" });

export interface MediaDownload {
  (
    message: RawInbound,
    type: "buffer",
    options: Record<string, unknown>,
    ctx: {
      logger?: unknown;
      reuploadRequest?: (message: RawInbound) => Promise<RawInbound>;
    },
  ): Promise<unknown>;
}

export interface DocumentDownloadDeps {
  download?: MediaDownload;
  /** Step lines only. Never receives the file bytes or the CV text. */
  log?: (message: string) => void;
}

const baileysDownload: MediaDownload = (message, type, options, ctx) =>
  downloadMediaMessage(message as never, type, options, ctx as never);

/**
 * Baileys only retries a download when `reuploadRequest` is set, and it only
 * does that for HTTP 404/410. A captioned, ephemeral, or view-once document
 * is unwrapped first so the media node is the one Baileys looks up.
 */
export async function downloadWhatsAppDocument(
  raw: RawInbound,
  reupload?: (message: RawInbound) => Promise<RawInbound>,
  deps: DocumentDownloadDeps = {},
): Promise<Uint8Array> {
  const download = deps.download ?? baileysDownload;
  const prepared = flattenMediaMessage(raw);
  let reuploads = 0;
  const reuploadRequest = async (message: RawInbound): Promise<RawInbound> => {
    reuploads += 1;
    deps.log?.("CV download reupload");
    if (!reupload) return flattenMediaMessage(message);
    return flattenMediaMessage(await reupload(message));
  };
  try {
    return readBuffer(await download(prepared, "buffer", {}, { logger, reuploadRequest }));
  } catch (error) {
    if (!reupload || reuploads > 0 || !needsReupload(error)) throw error;
    const refreshed = await reuploadRequest(prepared);
    return readBuffer(await download(refreshed, "buffer", {}, { logger, reuploadRequest }));
  }
}

export function flattenMediaMessage(raw: RawInbound): RawInbound {
  return { ...raw, message: unwrapMessage(raw.message ?? null) };
}

function readBuffer(result: unknown): Uint8Array {
  if (!Buffer.isBuffer(result)) throw new Error("WhatsApp did not return the document");
  return result;
}

function needsReupload(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as {
    status?: unknown;
    statusCode?: unknown;
    message?: unknown;
    output?: { statusCode?: unknown };
  };
  const status = numberOf(record.status) ?? numberOf(record.statusCode) ?? numberOf(record.output?.statusCode);
  if (status === 404 || status === 410) return true;
  const message = typeof record.message === "string" ? record.message : "";
  return message.includes("not a media message") || message.includes("No message present");
}

function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
