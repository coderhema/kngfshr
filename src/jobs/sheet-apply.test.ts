import { describe, expect, it } from "vitest";

import { readSheet, rowsWithLinks, sheetKind, type SheetRow } from "./sheet-apply.js";

/** Build a minimal .xlsx in-memory with the exact header layout a student sends. */
async function buildXlsx(rows: Array<Record<string, string | { text: string; hyperlink: string }>>): Promise<Uint8Array> {
  const ExcelJS = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Jobs");
  const headers = Object.keys(rows[0]!);
  sheet.addRow(headers);
  for (const row of rows) {
    sheet.addRow(headers.map((h) => (typeof row[h] === "string" ? row[h] : (row[h] as { text: string }).text ?? "")));
    const last = sheet.getRow(sheet.rowCount);
    headers.forEach((h, i) => {
      const value = row[h];
      if (value && typeof value === "object" && "hyperlink" in value) {
        last.getCell(i + 1).value = { text: value.text, hyperlink: value.hyperlink };
      }
    });
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

const HYPERLINK = { text: "Apply for me", hyperlink: "https://job-boards.greenhouse.io/gitlab/jobs/8955474002" };

describe("sheet-apply", () => {
  it("recognises spreadsheet files by name and mime", () => {
    expect(sheetKind("jobs.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("xlsx");
    expect(sheetKind("jobs.csv", "text/csv")).toBe("csv");
    expect(sheetKind("resume.pdf", "application/pdf")).toBeNull();
  });

  it("extracts title, company and the hyperlink URL from a real-layout xlsx", async () => {
    const bytes = await buildXlsx([
      {
        "Apply for me": HYPERLINK,
        Company: "GitLab",
        "Job Title": "Associate Backend Engineer",
        Location: "Remote, United Kingdom",
      },
      {
        "Apply for me": { text: "Apply for me", hyperlink: "https://jobs.lever.co/palantir/x" },
        Company: "Palantir",
        "Job Title": "Software Engineering Intern",
        Location: "San Francisco, CA",
      },
    ]);
    const read = await readSheet(bytes, "xlsx");
    expect(read.error).toBeNull();
    expect(read.rows).toHaveLength(2);
    expect(read.rows[0]).toEqual({
      title: "Associate Backend Engineer",
      company: "GitLab",
      link: "https://job-boards.greenhouse.io/gitlab/jobs/8955474002",
    });
    expect(read.rows[1]?.company).toBe("Palantir");
  });

  it("keeps only rows that carry a usable link", () => {
    const rows: SheetRow[] = [
      { title: "A", company: "X", link: "https://a.example/jobs/1" },
      { title: "B", company: "Y", link: "" },
      { title: "C", company: "Z", link: "not-a-url" },
    ];
    expect(rowsWithLinks(rows).map((r) => r.title)).toEqual(["A"]);
  });
});