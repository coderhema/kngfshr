/** A pdf.js text-layer item. Coordinates use the PDF origin (bottom-left). */
export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

/**
 * Rebuild lines and columns from pdf.js positions.
 * unpdf's plain extract joins fragments in content order, which glues words
 * together and interleaves a two-column CV.
 */
export function assemblePdfPages(pages: readonly (readonly PdfTextItem[])[]): string {
  return pages
    .map((page) => assemblePage(page))
    .filter(Boolean)
    .join("\n");
}

function assemblePage(items: readonly PdfTextItem[]): string {
  const useful = items.filter((item) => item.str.trim());
  if (useful.length === 0) return "";
  return splitColumns(useful).map((column) => assembleColumn(column)).filter(Boolean).join("\n");
}

function splitColumns(items: readonly PdfTextItem[]): PdfTextItem[][] {
  if (items.length < 4) return [items.slice()];
  const sorted = [...items].sort((a, b) => a.x - b.x);
  let bestGap = 0;
  let splitAt = -1;
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1];
    const next = sorted[index];
    if (!previous || !next) continue;
    const gap = next.x - (previous.x + itemWidth(previous));
    if (gap > bestGap) {
      bestGap = gap;
      splitAt = index;
    }
  }
  if (bestGap < 48 || splitAt < 2 || sorted.length - splitAt < 2) return [items.slice()];
  const left = sorted.slice(0, splitAt);
  const right = sorted.slice(splitAt);
  if (!rangesOverlap(verticalRange(left), verticalRange(right))) return [items.slice()];
  return [left, right];
}

function assembleColumn(items: readonly PdfTextItem[]): string {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: PdfTextItem[][] = [];
  for (const item of sorted) {
    const line = lines[lines.length - 1];
    const anchor = line?.[0];
    const tolerance = Math.max(2, (item.fontSize || anchor?.fontSize || 10) * 0.55);
    if (!line || !anchor || Math.abs(anchor.y - item.y) > tolerance) lines.push([item]);
    else line.push(item);
  }
  return lines
    .map((line) => joinLine(line))
    .filter(Boolean)
    .join("\n");
}

function joinLine(items: readonly PdfTextItem[]): string {
  const ordered = [...items].sort((a, b) => a.x - b.x);
  let text = "";
  let end = 0;
  for (const item of ordered) {
    const piece = item.str.replace(/\s+/g, " ");
    if (!piece) continue;
    const gap = text ? item.x - end : 0;
    const wide = gap > Math.max(1.5, (item.fontSize || 10) * 0.15);
    const wordBreak = piece.length >= 2 && /[\p{L}\p{N}]$/u.test(text) && /^[\p{L}\p{N}]/u.test(piece);
    if (text && (wide || wordBreak) && !text.endsWith(" ") && !piece.startsWith(" ")) text += " ";
    text += piece;
    end = item.x + itemWidth(item);
  }
  return text.trim();
}

function itemWidth(item: PdfTextItem): number {
  if (item.width > 0) return item.width;
  return Math.max(item.fontSize || 10, 8) * Math.max(item.str.length, 1) * 0.45;
}

function verticalRange(items: readonly PdfTextItem[]): { top: number; bottom: number } {
  let top = -Infinity;
  let bottom = Infinity;
  for (const item of items) {
    if (item.y > top) top = item.y;
    if (item.y < bottom) bottom = item.y;
  }
  return { top, bottom };
}

function rangesOverlap(left: { top: number; bottom: number }, right: { top: number; bottom: number }): boolean {
  return left.bottom <= right.top && right.bottom <= left.top;
}
