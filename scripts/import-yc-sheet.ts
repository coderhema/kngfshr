/**
 * Split the YC job sheet into a public catalog and a private contact file.
 * The public file is safe to commit. Contacts stay under data/, which git ignores.
 *
 *   npx tsx scripts/import-yc-sheet.ts path/to/jobsheet.csv
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { splitYcSheet } from "../src/jobs/yc-sheet.js";

const csvPath = process.argv[2]?.trim() ?? "";
if (!csvPath) {
  process.stderr.write("Usage: tsx scripts/import-yc-sheet.ts <jobsheet.csv>\n");
  process.exit(2);
}

const split = splitYcSheet(readFileSync(csvPath, "utf8"));
const publicPath = "src/jobs/yc-public.json";
const privatePath = "data/yc-contacts.json";
const publicJson = `${JSON.stringify(split.publicRows, null, 2)}\n`;
if (publicJson.includes("@")) {
  process.stderr.write("Refusing to write the public catalog because an email is still in it.\n");
  process.exit(1);
}
writeFileSync(publicPath, publicJson);
mkdirSync(dirname(privatePath), { recursive: true });
writeFileSync(privatePath, `${JSON.stringify(split.contacts, null, 2)}\n`);
process.stdout.write(`public companies: ${split.publicRows.length}\nprivate contacts: ${split.contacts.length}\n`);
