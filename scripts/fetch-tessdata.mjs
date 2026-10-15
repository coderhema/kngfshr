import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";

const dir = "tessdata";
const file = `${dir}/eng.traineddata.gz`;
const url = "https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz";

if (existsSync(file) && statSync(file).size > 100_000) {
  console.log(`tessdata present (${statSync(file).size} bytes)`);
  process.exit(0);
}

mkdirSync(dir, { recursive: true });
const response = await fetch(url);
if (!response.ok) {
  console.error(`tessdata download failed: HTTP ${response.status}`);
  process.exit(1);
}
const bytes = Buffer.from(await response.arrayBuffer());
if (bytes.length < 100_000 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
  console.error("tessdata download was not a gzip file");
  process.exit(1);
}
writeFileSync(file, bytes);
console.log(`tessdata saved (${bytes.length} bytes)`);
