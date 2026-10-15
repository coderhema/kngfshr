import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { CV_OCR_CHAR_LIMIT, readCvText, resolveTessdataDir } from "./read.js";

function docx(paragraphs: string[]): Uint8Array {
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`)
    .join("");
  const files = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    ),
    "word/document.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body}</w:body>
</w:document>`,
    ),
    "word/_rels/document.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`,
    ),
  };
  return zipSync(files);
}

describe("readCvText", () => {
  it("reads text from a docx and returns empty text for a file that is not a PDF", async () => {
    const text = await readCvText(docx(["Ada Lovelace", "ada@university.edu"]), "docx");
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain("ada@university.edu");
    expect(await readCvText(new TextEncoder().encode("not a pdf"), "pdf")).toBe("");
    expect(await readCvText(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00]), "pdf")).toBe("");
  });

  it("uses OCR when a PDF has no text and when the file is a photo", async () => {
    const scanned = `${"Ada Lovelace ".repeat(8)}ada@university.edu`;
    let ocrCalls = 0;
    const readOcr = async () => {
      ocrCalls += 1;
      return scanned;
    };
    const header = new Uint8Array(80);
    header.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
    const pdf = await readCvText(header, "pdf", {
      readPdf: async () => "",
      readOcr,
    });
    expect(pdf).toContain("Ada Lovelace");
    expect(ocrCalls).toBe(1);
    const photo = await readCvText(new Uint8Array([1, 2, 3]), "image", { readOcr });
    expect(photo).toContain("ada@university.edu");
    expect(ocrCalls).toBe(2);
  });

  it("skips OCR once the text layer has about 200 characters, and gives up when OCR times out", async () => {
    let ocrCalls = 0;
    const header = new Uint8Array(80);
    header.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
    const longText = `${"Ada Lovelace nursing student ".repeat(8)}`;
    expect(longText.trim().length).toBeGreaterThanOrEqual(CV_OCR_CHAR_LIMIT);
    const readable = await readCvText(header, "pdf", {
      readPdf: async () => longText,
      readOcr: async () => {
        ocrCalls += 1;
        return "should not run";
      },
    });
    expect(readable).toContain("Ada Lovelace");
    expect(ocrCalls).toBe(0);

    const shortHeader = new Uint8Array(80);
    shortHeader.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
    const short = await readCvText(shortHeader, "pdf", {
      readPdf: async () => "Ada Lovelace",
      readOcr: async () => {
        ocrCalls += 1;
        return `${"ward nurse ".repeat(30)}`;
      },
    });
    expect(ocrCalls).toBe(1);
    expect(short).toContain("ward nurse");

    const timedOut = await readCvText(new Uint8Array([1, 2, 3]), "image", {
      timeoutMs: 20,
      readOcr: () => new Promise(() => {}),
    });
    expect(timedOut).toBe("");

    const failed = await readCvText(new Uint8Array([1, 2, 3]), "image", {
      readOcr: async () => {
        throw new Error("tesseract missing");
      },
    });
    expect(failed).toBe("");

    const brokenPdf = await readCvText(new Uint8Array([0x25, 0x50, 0x44, 0x46]), "pdf", {
      readPdf: async () => {
        throw new Error("unpdf missing");
      },
    });
    expect(brokenPdf).toBe("");
  });

  it("uses a shipped tessdata directory when one is present", () => {
    const root = mkdtempSync(join(tmpdir(), "kngfshr-tess-"));
    writeFileSync(join(root, "eng.traineddata.gz"), Buffer.from([0x1f, 0x8b]));
    const shipped = resolveTessdataDir("/unused", { TESSDATA_DIR: root });
    expect(shipped.langPath).toBe(root);
    expect(shipped.gzip).toBe(true);
    const missing = resolveTessdataDir(mkdtempSync(join(tmpdir(), "kngfshr-notess-")), {});
    expect(missing.langPath).toBeUndefined();
    expect(missing.gzip).toBe(true);
  });
});
