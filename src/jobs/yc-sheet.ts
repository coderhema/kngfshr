export type ContactConfidence = "published" | "unconfirmed" | "none";

export interface YcPublicCompany {
  name: string;
  slug: string;
  batch: string;
  location: string;
  workSetup: string;
  sampleRoles: string[];
  founder: string;
  pay: string;
  hiringChecked: string;
  sources: string;
}

export interface YcContact {
  slug: string;
  name: string;
  email: string;
  provenance: string;
  confidence: Exclude<ContactConfidence, "none">;
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Lowercase letters and digits. "Optifye.ai" becomes "optifyeai". */
export function ycSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function redactEmails(value: string): string {
  return value.replace(EMAIL, "[redacted]");
}

export function contactConfidence(email: string, provenance: string): ContactConfidence {
  if (!email.includes("@")) return "none";
  if (/unconfirmed/i.test(provenance)) return "unconfirmed";
  return "published";
}

/** Quoted CSV, including newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else quoted = false;
      } else cell += char;
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ",") {
      row.push(cell);
      cell = "";
      continue;
    }
    if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell);
      cell = "";
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      continue;
    }
    cell += char;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((value) => value.trim())) rows.push(row);
  }
  return rows;
}

/** Public catalog fields, and contacts that have a sourced address. Emails never land in the public rows. */
export function splitYcSheet(text: string): { publicRows: YcPublicCompany[]; contacts: YcContact[] } {
  const rows = parseCsv(text);
  const header = rows.findIndex((row) => (row[0] ?? "").trim() === "Company");
  if (header < 0) return { publicRows: [], contacts: [] };
  const publicRows: YcPublicCompany[] = [];
  const contacts: YcContact[] = [];
  for (const row of rows.slice(header + 1)) {
    const name = (row[0] ?? "").replace(/\s+/g, " ").trim();
    const slug = ycSlug(name);
    if (!name || slug.length < 2 || /want the full list|textbackdoor|text backdoor/i.test(name)) continue;
    const email = (row[1] ?? "").trim();
    const roles = parseRoles(row[2] ?? "");
    const provenance = (row[11] ?? "").replace(/\s+/g, " ").trim();
    const company: YcPublicCompany = {
      name,
      slug,
      batch: roles.batch,
      location: redactEmails(clean(row[3] ?? "")),
      workSetup: redactEmails(clean(row[4] ?? "")),
      sampleRoles: roles.sampleRoles,
      founder: redactEmails(clean(row[7] ?? "")),
      pay: redactEmails(clean(row[8] ?? "")),
      hiringChecked: redactEmails(clean(row[9] ?? "")),
      sources: redactEmails(clean(row[10] ?? "")),
    };
    publicRows.push(company);
    const confidence = contactConfidence(email, provenance);
    if (confidence === "none") continue;
    contacts.push({ slug, name, email, provenance, confidence });
  }
  return { publicRows, contacts };
}

function parseRoles(cell: string): { batch: string; sampleRoles: string[] } {
  const batch = /YC\s+([A-Z]\d{2})/i.exec(cell)?.[1]?.toUpperCase() ?? "";
  const rest = cell.split(/\n/).slice(1).join(" ");
  const sampleRoles = rest
    .split(";")
    .map((part) =>
      redactEmails(part)
        .replace(/\(\+\d+\s+more\)/gi, "")
        .replace(/\([^)]*\)/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((part) => part.length > 1 && !part.includes("@"))
    .slice(0, 8);
  return { batch, sampleRoles };
}

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
