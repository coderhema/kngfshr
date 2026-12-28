/**
 * Reads a job-list spreadsheet (.xlsx or .csv) a student sends: one job per row, with the apply
 * link often carried as a cell hyperlink whose visible text is "Apply for me" or similar.
 *
 * The parser is lazy-loaded (like the CV parsers) so a missing exceljs never blocks startup, and
 * so the Render image does not pay its import cost until the first sheet arrives.
 */

import { Readable } from "node:stream";

export type SheetKind = "xlsx" | "csv";

export interface SheetRow {
  /** Job title / role, from a title-like header. Empty when none. */
  title: string;
  /** Employer, from a company-like header. Empty when none. */
  company: string;
  /** The apply URL: a hyperlink cell's target, or a link-like cell's text. Empty when none. */
  link: string;
}

export interface SheetRead {
  rows: SheetRow[];
  /** Human error when the sheet could not be parsed. Null on success. */
  error: string | null;
}

/** MIME / extension of a file that is a spreadsheet, or null. */
export function sheetKind(fileName: string, mimetype: string): SheetKind | null {
  const name = fileName.trim().toLowerCase();
  const mime = (mimetype || "").trim().toLowerCase();
  if (mime === "text/csv" || name.endsWith(".csv")) return "csv";
  if (
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mime === "application/vnd.ms-excel" ||
    name.endsWith(".xlsx") ||
    name.endsWith(".xlsm")
  ) {
    return "xlsx";
  }
  return null;
}

/** Is this by a name/mime that WhatsApp may label opaque? Kept separate so the caller can sniff magic. */
export function sheetKindFromName(fileName: string): SheetKind | null {
  const name = fileName.trim().toLowerCase();
  if (name.endsWith(".csv")) return "csv";
  if (name.endsWith(".xlsx") || name.endsWith(".xlsm") || name.endsWith(".xls")) return "xlsx";
  return null;
}

/** Magic bytes: a zip (xlsx) container begins PK\x03\x04. */
export function sheetKindFromMagic(bytes: Uint8Array): SheetKind | null {
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) return "xlsx";
  return null;
}

export interface SheetReadDeps {
  /** Overrides the exceljs loader in tests. */
  readXlsx?: (bytes: Uint8Array) => Promise<SheetRow[]>;
  log?: (message: string) => void;
}

let xlsxLoader: Promise<(bytes: Uint8Array) => Promise<SheetRow[]>> | null = null;
let csvLoader: Promise<(bytes: Uint8Array) => Promise<SheetRow[]>> | null = null;

export async function readSheet(bytes: Uint8Array, kind: SheetKind, deps: SheetReadDeps = {}): Promise<SheetRead> {
  try {
    const rows = deps.readXlsx
      ? await deps.readXlsx(bytes)
      : kind === "xlsx"
        ? await readXlsxRows(bytes)
        : await readCsvRows(bytes);
    return { rows, error: null };
  } catch (error) {
    return { rows: [], error: error instanceof Error ? error.message.slice(0, 160) : "Could not read that file." };
  }
}

async function readXlsxRows(bytes: Uint8Array): Promise<SheetRow[]> {
  xlsxLoader ??= import("exceljs").then((mod) => parseXlsx);
  const parse = await xlsxLoader;
  return parse(bytes);
}

async function readCsvRows(bytes: Uint8Array): Promise<SheetRow[]> {
  csvLoader ??= import("exceljs").then((mod) => parseCsv);
  const parse = await csvLoader;
  return parse(bytes);
}

/**
 * Column-name → what it means. The header row is matched case-insensitively; "Apply for me" is a
 * hyperlink column whose visible text carries no URL, and the URL lives in the cell's hyperlink.
 */
const TITLE_WORDS = /\b(position|title|role|job|opening|internship)\b/i;
const COMPANY_WORDS = /\b(company|employer|organization|organisation|org|firm)\b/i;
const LINK_WORDS = /\b(apply|link|url|application|job\s*link|posting)\b/i;

/** A URL anywhere in the text. */
const URL_IN_TEXT = /https?:\/\/[^\s"']+/i;

interface ColumnMap {
  link: number;
  title: number;
  company: number;
}

function mapColumns(header: readonly string[]): ColumnMap {
  const map: ColumnMap = { link: -1, title: -1, company: -1 };
  header.forEach((raw, index) => {
    const name = raw.trim();
    if (map.link < 0 && LINK_WORDS.test(name)) map.link = index;
    if (map.title < 0 && TITLE_WORDS.test(name)) map.title = index;
    if (map.company < 0 && COMPANY_WORDS.test(name)) map.company = index;
  });
  return map;
}

function cellLink(value: unknown): string {
  if (value && typeof value === "object") {
    const record = value as { hyperlink?: unknown };
    if (typeof record.hyperlink === "string") return record.hyperlink.trim();
  }
  if (typeof value === "string" && URL_IN_TEXT.test(value)) return value.match(URL_IN_TEXT)?.[0] ?? "";
  return "";
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value && typeof value === "object") {
    const record = value as { text?: unknown; result?: unknown; richText?: unknown };
    if (typeof record.text === "string") return record.text;
    if (typeof record.result === "string") return record.result;
  }
  return String(value).trim();
}

async function parseXlsx(bytes: Uint8Array): Promise<SheetRow[]> {
  const ExcelJS = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.read(Readable.from([Buffer.from(bytes)]));
  const rows: SheetRow[] = [];
  for (const sheet of workbook.worksheets) {
    let header: readonly string[] | null = null;
    let map: ColumnMap = { link: -1, title: -1, company: -1 };
    sheet.eachRow((row) => {
      const rawValues = (row.values as unknown[]) ?? [];
      // exceljs row.values is 1-indexed with a null at position 0.
      const values = Array.isArray(rawValues) ? rawValues.slice(1) : [];
      if (header === null) {
        header = values.map((value) => cellText(value));
        map = mapColumns(header);
        return;
      }
      const link = map.link >= 0 ? cellLink(values[map.link]) : "";
      const title = map.title >= 0 ? cellText(values[map.title]) : "";
      const company = map.company >= 0 ? cellText(values[map.company]) : "";
      const foundLink = link || values.map((value) => cellLink(value)).find((value) => value.length > 0) || "";
      if (!foundLink && !title && !company) return;
      rows.push({ title, company, link: foundLink });
    });
  }
  return rows;
}

async function parseCsv(bytes: Uint8Array): Promise<SheetRow[]> {
  const ExcelJS = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const worksheet = await workbook.csv.read(Readable.from([Buffer.from(bytes)]));
  const rows: SheetRow[] = [];
  let header: readonly string[] | null = null;
  let map: ColumnMap = { link: -1, title: -1, company: -1 };
  worksheet.eachRow((row) => {
    const rawValues = (row.values as unknown[]) ?? [];
    const values = Array.isArray(rawValues) ? rawValues.slice(1).map((value) => cellText(value)) : [];
    if (header === null) {
      header = values;
      map = mapColumns(header);
      return;
    }
    const link = map.link >= 0 ? cellLink(values[map.link]) : "";
    const title = map.title >= 0 ? cellText(values[map.title]) : "";
    const company = map.company >= 0 ? cellText(values[map.company]) : "";
    const foundLink = link && URL_IN_TEXT.test(link) ? (link.match(URL_IN_TEXT)?.[0] ?? "") : "";
    if (!foundLink && !title && !company) return;
    rows.push({ title, company, link: foundLink });
  });
  return rows;
}

/** Which rows have a usable apply link. */
export function rowsWithLinks(rows: readonly SheetRow[]): SheetRow[] {
  return rows.filter((row) => /^https?:\/\//i.test(row.link));
}