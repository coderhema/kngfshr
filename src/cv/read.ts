import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assertNever } from "../assert-never.js";
import { docxXmlText } from "./docx-xml.js";
import { cleanCvText } from "./extract.js";
import { assemblePdfPages, type PdfTextItem } from "./layout.js";
import type { CvKind } from "./files.js";

/**
 * Parsers load on the first CV, not at process start. A missing or broken
 * library in the Render image must not crash startup; that reader stays off.
 * The dynamic import is the startup-safety exception to the top-level import rule.
 */
export const CV_OCR_CHAR_LIMIT = 200;
const OCR_TIMEOUT_MS = 20_000;

export interface CvReadDeps {
  readPdf?: (bytes: Uint8Array) => Promise<string>;
  readPdfLayout?: (bytes: Uint8Array) => Promise<string>;
  readDocx?: (bytes: Uint8Array) => Promise<string>;
  readDocxXml?: (bytes: Uint8Array) => Promise<string>;
  readOcr?: (bytes: Uint8Array) => Promise<string>;
  timeoutMs?: number;
  /** Receives step lines only: parser name and character counts, never CV text. */
  log?: (message: string) => void;
}

type Reader = (bytes: Uint8Array) => Promise<string>;
type CvParser = "unpdf" | "pdfjs" | "mammoth" | "docx-xml" | "tesseract" | "none";

interface PdfReaders {
  plain: Reader;
  layout: Reader;
}

let pdfLoader: Promise<PdfReaders | null> | null = null;
let docxLoader: Promise<Reader | null> | null = null;
let ocrLoader: Promise<Reader | null> | null = null;

export function resolveTessdataDir(root = process.cwd(), env: NodeJS.ProcessEnv = process.env): {
  langPath?: string;
  gzip: boolean;
  cachePath: string;
} {
  const cachePath = join(tmpdir(), "kngfshr-tesseract");
  const dir = env.TESSDATA_DIR || join(root, "tessdata");
  if (existsSync(join(dir, "eng.traineddata.gz"))) return { langPath: dir, gzip: true, cachePath };
  if (existsSync(join(dir, "eng.traineddata"))) return { langPath: dir, gzip: false, cachePath };
  return { gzip: true, cachePath };
}

export async function readCvText(bytes: Uint8Array, kind: CvKind, deps: CvReadDeps = {}): Promise<string> {
  try {
    switch (kind) {
      case "docx":
        return await readDocxPair(bytes, deps);
      case "image":
        return await readImage(bytes, deps);
      case "pdf":
        return await readPdfPair(bytes, deps);
      default:
        return assertNever(kind);
    }
  } catch {
    return "";
  }
}

async function readPdfPair(bytes: Uint8Array, deps: CvReadDeps): Promise<string> {
  const plain = await safe(() => readPdf(bytes, deps));
  note(deps, `CV parse parser=unpdf chars=${cleanCvText(plain).length}`);
  const layout = deps.readPdfLayout
    ? await safe(() => deps.readPdfLayout?.(bytes) ?? Promise.resolve(""))
    : deps.readPdf
      ? ""
      : await safe(() => readLayout(bytes));
  if (deps.readPdfLayout || !deps.readPdf) note(deps, `CV parse parser=pdfjs chars=${cleanCvText(layout).length}`);
  const chosen = choosePdfText(plain, layout);
  note(deps, `CV parse chosen=${chosen.parser} chars=${chosen.text.length}`);
  if (chosen.text.length >= CV_OCR_CHAR_LIMIT) {
    note(deps, `CV parse ocr skipped chars=${chosen.text.length}`);
    return chosen.text;
  }
  if (!isPdf(bytes) || bytes.byteLength < 64) return chosen.text;
  const scanned = await recognize(bytes, deps);
  const finalText = chooseText([chosen, { parser: "tesseract", text: scanned }]);
  note(deps, `CV parse chosen=${finalText.parser} chars=${finalText.text.length}`);
  return finalText.text;
}

async function readDocxPair(bytes: Uint8Array, deps: CvReadDeps): Promise<string> {
  const mammothText = await safe(() => readDocx(bytes, deps));
  note(deps, `CV parse parser=mammoth chars=${cleanCvText(mammothText).length}`);
  const xmlText = await safe(async () => (deps.readDocxXml ? deps.readDocxXml(bytes) : docxXmlText(bytes)));
  note(deps, `CV parse parser=docx-xml chars=${cleanCvText(xmlText).length}`);
  const chosen = chooseText([
    { parser: "mammoth", text: mammothText },
    { parser: "docx-xml", text: xmlText },
  ]);
  note(deps, `CV parse chosen=${chosen.parser} chars=${chosen.text.length}`);
  return chosen.text;
}

async function readImage(bytes: Uint8Array, deps: CvReadDeps): Promise<string> {
  const text = cleanCvText(await recognize(bytes, deps));
  note(deps, `CV parse chosen=tesseract chars=${text.length}`);
  return text;
}

async function readPdf(bytes: Uint8Array, deps: CvReadDeps): Promise<string> {
  if (deps.readPdf) return deps.readPdf(bytes);
  const readers = await loadPdf();
  if (!readers) {
    note(deps, "CV parse parser=unpdf disabled");
    return "";
  }
  return readers.plain(bytes);
}

async function readLayout(bytes: Uint8Array): Promise<string> {
  const readers = await loadPdf();
  if (!readers) return "";
  return readers.layout(bytes);
}

async function readDocx(bytes: Uint8Array, deps: CvReadDeps): Promise<string> {
  if (deps.readDocx) return deps.readDocx(bytes);
  const reader = await loadDocx();
  if (!reader) {
    note(deps, "CV parse parser=mammoth disabled");
    return "";
  }
  return reader(bytes);
}

async function recognize(bytes: Uint8Array, deps: CvReadDeps): Promise<string> {
  const reader = deps.readOcr ?? (await loadOcr());
  if (!reader) {
    note(deps, "CV parse parser=tesseract disabled");
    return "";
  }
  if (!deps.readOcr) {
    const tess = resolveTessdataDir();
    note(deps, tess.langPath ? "CV tessdata=shipped" : "CV tessdata=cdn");
  }
  try {
    const text = await withTimeout(reader(bytes), deps.timeoutMs ?? OCR_TIMEOUT_MS);
    note(deps, `CV parse parser=tesseract chars=${cleanCvText(text).length}`);
    return text;
  } catch {
    note(deps, "CV parse parser=tesseract chars=0");
    return "";
  }
}

function loadPdf(): Promise<PdfReaders | null> {
  pdfLoader ??= import("unpdf")
    .then((mod) => {
      return {
        plain: async (bytes: Uint8Array) => {
          if (!isPdf(bytes)) return "";
          const extracted = await mod.extractText(pdfBytes(bytes), { mergePages: true });
          return pageText(extracted.text);
        },
        layout: async (bytes: Uint8Array) => {
          if (!isPdf(bytes)) return "";
          const extracted = await mod.extractTextItems(pdfBytes(bytes));
          const pages = extracted.items.map((page) => page.map((item) => toItem(item)));
          return assemblePdfPages(pages);
        },
      };
    })
    .catch(() => null);
  return pdfLoader;
}

function toItem(item: { str: string; x: number; y: number; width: number; fontSize: number }): PdfTextItem {
  return { str: item.str, x: item.x, y: item.y, width: item.width, fontSize: item.fontSize };
}

function loadDocx(): Promise<Reader | null> {
  docxLoader ??= import("mammoth")
    .then((mod) => {
      const mammoth = mod.default;
      return async (bytes: Uint8Array) => {
        if (!isZip(bytes)) return "";
        const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
        return result.value ?? "";
      };
    })
    .catch(() => null);
  return docxLoader;
}

function loadOcr(): Promise<Reader | null> {
  ocrLoader ??= import("tesseract.js")
    .then((mod) => {
      return async (bytes: Uint8Array) => {
        const tess = resolveTessdataDir();
        mkdirSync(tess.cachePath, { recursive: true });
        const worker = await mod.createWorker("eng", mod.OEM.LSTM_ONLY, {
          errorHandler: () => {},
          cachePath: tess.cachePath,
          gzip: tess.gzip,
          ...(tess.langPath ? { langPath: tess.langPath } : {}),
        });
        try {
          const result = await worker.recognize(Buffer.from(bytes));
          return result.data.text ?? "";
        } finally {
          await worker.terminate();
        }
      };
    })
    .catch(() => null);
  return ocrLoader;
}

function choosePdfText(plain: string, layout: string): { parser: CvParser; text: string } {
  const primary = cleanCvText(plain);
  const positioned = cleanCvText(layout);
  const primarySize = substance(primary);
  const positionedSize = substance(positioned);
  if (positionedSize > 0 && positionedSize >= primarySize * 0.85) return { parser: "pdfjs", text: positioned };
  if (primarySize > 0) return { parser: "unpdf", text: primary };
  return { parser: positionedSize > 0 ? "pdfjs" : "none", text: positioned || primary };
}

function chooseText(candidates: ReadonlyArray<{ parser: CvParser; text: string }>): { parser: CvParser; text: string } {
  let best: { parser: CvParser; text: string } = { parser: "none", text: "" };
  let bestScore = -1;
  for (const candidate of candidates) {
    const text = cleanCvText(candidate.text);
    const score = scoreText(text);
    if (score > bestScore) {
      best = { parser: candidate.parser, text };
      bestScore = score;
    }
  }
  return best;
}

function scoreText(text: string): number {
  if (!text) return 0;
  const spaces = Math.min(text.split(" ").length - 1, 300);
  return substance(text) * 3 + spaces;
}

function substance(text: string): number {
  return text.replace(/[^A-Za-z0-9]/g, "").length;
}

/** pdf.js rejects a Node Buffer and detaches the bytes it parses. Copy first. */
function pdfBytes(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function pageText(text: string | string[]): string {
  return Array.isArray(text) ? text.join("\n") : text;
}

function note(deps: CvReadDeps, message: string): void {
  deps.log?.(message);
}

async function safe(work: () => Promise<string>): Promise<string> {
  try {
    return await work();
  } catch {
    return "";
  }
}

function withTimeout(work: Promise<string>, ms: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("read failed"));
      },
    );
  });
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes.length > 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}
