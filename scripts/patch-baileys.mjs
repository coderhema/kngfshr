// Two Baileys 7.0.0-rc14 pairing-code fixes, applied after npm ci. Idempotent.
// 1. WhatsApp sends link_code_companion_reg without key data when the phone
//    opens Linked devices. Baileys throws on it (upstream PR #2602). Skip it.
// 2. requestPairingCode used sendNode, so a server rejection (rate limit, bad
//    number) still returned a code that was never registered. Use query so it throws.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const lib = "node_modules/@whiskeysockets/baileys/lib/Socket";
const patches = [
  {
    file: `${lib}/messages-recv.js`,
    marker: "kngfshr: skip companion_reg without pairing data",
    from: "const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');",
    to:
      "const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');\n" +
      "                // kngfshr: skip companion_reg without pairing data\n" +
      "                if (!getBinaryNodeChildBuffer(linkCodeCompanionReg, 'primary_identity_pub') || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_wrapped_primary_ephemeral_pub')) {\n" +
      "                    logger.info('link_code_companion_reg without pairing data, skipped');\n" +
      "                    break;\n" +
      "                }",
  },
  {
    file: `${lib}/socket.js`,
    marker: "kngfshr: companion_hello via query",
    from: "ev.emit('creds.update', authState.creds);\n        await sendNode({",
    to: "ev.emit('creds.update', authState.creds);\n        // kngfshr: companion_hello via query\n        await query({",
  },
];

let failed = false;
for (const patch of patches) {
  if (!existsSync(patch.file)) {
    console.warn(`patch-baileys: ${patch.file} missing`);
    failed = true;
    continue;
  }
  const text = readFileSync(patch.file, "utf8");
  if (text.includes(patch.marker)) continue;
  if (!text.includes(patch.from)) {
    console.warn(`patch-baileys: anchor not found in ${patch.file}; Baileys changed`);
    failed = true;
    continue;
  }
  writeFileSync(patch.file, text.replace(patch.from, patch.to));
  console.log(`patch-baileys: patched ${patch.file}`);
}
if (failed && process.argv.includes("--strict")) process.exit(1);
