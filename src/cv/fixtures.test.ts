import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { extractCvFields } from "./extract.js";
import { readCvText } from "./read.js";

describe("realistic CV files", () => {
  it("reads a two-page multi-column PDF, including words Canva splits apart", async () => {
    const logs: string[] = [];
    let ocr = 0;
    const text = await readCvText(multiColumnPdf(), "pdf", {
      log: (message) => logs.push(message),
      readOcr: async () => {
        ocr += 1;
        return "";
      },
    });
    expect(text).toContain("Ada Lovelace");
    expect(text.indexOf("University of Lagos")).toBeLessThan(text.indexOf("Python"));
    expect(text).toContain("ada@university.edu");
    expect(text).toContain("University of Lagos");
    expect(text).toContain("BSc Computer Science");
    expect(text).toContain("Python, SQL, Figma");
    expect(text).toContain("Intern, City Hospital");
    expect(text).toContain("https://linkedin.com/in/ada");
    expect(text).toContain("https://github.com/ada");
    expect(text).toContain("nursing placement");
    expect(text.length).toBeGreaterThan(200);
    expect(ocr).toBe(0);
    expect(logs.some((line) => line.startsWith("CV parse parser=unpdf chars="))).toBe(true);
    expect(logs.some((line) => line.startsWith("CV parse parser=pdfjs chars="))).toBe(true);
    expect(logs.some((line) => /CV parse chosen=pdfjs chars=\d+/.test(line))).toBe(true);
    expect(logs.join("\n")).not.toContain("ada@university.edu");
    const fields = extractCvFields(text);
    expect(fields.email).toBe("ada@university.edu");
    expect(fields.phone).toBe("+2348012345678");
    expect(fields.school).toContain("Lagos");
    expect(fields.field).toContain("Computer Science");
    expect(fields.links).toEqual(expect.arrayContaining(["https://linkedin.com/in/ada", "https://github.com/ada"]));
  });

  it("reads a PDF that arrived as a Node Buffer", async () => {
    const text = await readCvText(Buffer.from(multiColumnPdf()), "pdf", {
      readOcr: async () => "",
    });
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain("ada@university.edu");
  });

  it("reads a Word CV with a table, a text box, and a second page", async () => {
    const logs: string[] = [];
    const text = await readCvText(wordCv(), "docx", {
      log: (message) => logs.push(message),
      readOcr: async () => "ocr should not run",
    });
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain("ada@university.edu");
    expect(text).toContain("University of Lagos");
    expect(text).toContain("+2348012345678");
    expect(text).toContain("Intern, City Hospital");
    expect(text).toContain("nursing placement");
    expect(logs.some((line) => line.startsWith("CV parse parser=mammoth chars="))).toBe(true);
    expect(logs.some((line) => line.startsWith("CV parse parser=docx-xml chars="))).toBe(true);
    expect(logs.join("\n")).not.toContain("ada@university.edu");
    expect(logs.join("\n")).not.toContain("ocr");
  });
});

function multiColumnPdf(): Uint8Array {
  const pageOne = [
    "BT",
    "/F1 12 Tf",
    "72 720 Td",
    "(Ada) Tj",
    "288 0 Td",
    "(Skills) Tj",
    "-260 0 Td",
    "(Lovelace) Tj",
    "-28 -18 Td",
    "(ada@university.edu) Tj",
    "288 0 Td",
    "(Python, SQL, Figma) Tj",
    "-288 -18 Td",
    "(+234 801 234 5678) Tj",
    "288 0 Td",
    "(Experience) Tj",
    "-288 -18 Td",
    "(University of Lagos) Tj",
    "288 0 Td",
    "(Intern, City Hospital) Tj",
    "-288 -18 Td",
    "(BSc Computer Science) Tj",
    "288 0 Td",
    "(https://linkedin.com/in/ada) Tj",
    "-288 -18 Td",
    "(Graduation 2026) Tj",
    "288 0 Td",
    "(https://github.com/ada) Tj",
    "-288 -18 Td",
    "(Location: Lagos) Tj",
    "ET",
  ].join("\n");
  const pageTwo = ["BT", "/F1 12 Tf", "72 720 Td", "(Supported the ward team on a nursing placement.) Tj", "ET"].join("\n");
  return pdfDocument([pageOne, pageTwo]);
}

function pdfDocument(pages: string[]): Uint8Array {
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ");
  const objects = new Map<number, string>();
  objects.set(1, "<< /Type /Catalog /Pages 2 0 R >>");
  objects.set(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objects.set(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pages.forEach((content, index) => {
    const pageId = 4 + index * 2;
    const streamId = pageId + 1;
    const stream = content.endsWith("\n") ? content : `${content}\n`;
    objects.set(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${streamId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
    );
    objects.set(streamId, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  });
  let file = "%PDF-1.4\n";
  const offsets = [0];
  const ids = [...objects.keys()].sort((a, b) => a - b);
  for (const id of ids) {
    offsets[id] = file.length;
    file += `${id} 0 obj\n${objects.get(id)}\nendobj\n`;
  }
  const xref = file.length;
  file += `xref\n0 ${ids.length + 1}\n`;
  file += "0000000000 65535 f \n";
  for (const id of ids) {
    file += `${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  file += `trailer << /Size ${ids.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(file);
}

function wordCv(): Uint8Array {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml">
  <w:body>
    <w:p><w:r><w:t>Ada Lovelace</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>ada@university.edu</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>University of Lagos</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p>
      <w:r>
        <w:pict>
          <v:shape>
            <v:textbox>
              <w:txbxContent>
                <w:p><w:r><w:t>+2348012345678</w:t></w:r></w:p>
              </w:txbxContent>
            </v:textbox>
          </v:shape>
        </w:pict>
      </w:r>
    </w:p>
    <w:p><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:r><w:t>Intern, City Hospital</w:t></w:r></w:p>
    <w:p><w:r><w:t>Supported the ward team on a nursing placement.</w:t></w:r></w:p>
  </w:body>
</w:document>`;
  return zipSync({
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
    "word/document.xml": strToU8(document),
  });
}
