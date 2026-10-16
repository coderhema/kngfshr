import makeWASocket, {
  Browsers,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import pino from "pino";

import type { WaSocket } from "./connection.js";
import { clearUnregisteredIdentity, pickWaVersion, type VersionProbe } from "./pairing.js";

export interface BaileysSocketOptions {
  authMode?: "qr" | "pairing";
  onLog?: (level: "info" | "warn", message: string) => void;
}

/**
 * Baileys is an unofficial WhatsApp Web client. These options keep the session
 * quiet: no online presence and no full history sync. Job links use a
 * high-quality preview when Baileys can build one.
 * Auth files in `authDir` are what let the process reconnect without a new QR.
 *
 * Pairing must look like a browser (Chrome), not the desktop app. WhatsApp
 * rejects a desktop companion code with "Couldn't link device".
 */
export async function createBaileysSocket(authDir: string, options: BaileysSocketOptions = {}): Promise<WaSocket> {
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  if (clearUnregisteredIdentity(state.creds)) {
    await saveCreds();
    options.onLog?.("warn", "Cleared an unfinished WhatsApp login so pairing can start again.");
  }
  const logger = pino({ level: process.env.WA_LOG_LEVEL?.trim() || "warn" });
  const chosen = pickWaVersion(await probe(fetchLatestWaWebVersion), await probe(fetchLatestBaileysVersion));
  const pairing = options.authMode === "pairing";
  const browser = pairing ? Browsers.macOS("Chrome") : Browsers.macOS("Desktop");
  if (chosen.version) {
    options.onLog?.("info", `WhatsApp client ${chosen.version.join(".")} via ${chosen.source}.`);
  } else {
    options.onLog?.("warn", "Could not fetch a WhatsApp client version. Baileys will use its bundled revision.");
  }
  const sock = makeWASocket({
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger as never),
    },
    ...(chosen.version ? { version: chosen.version } : {}),
    ...(pairing ? { qrTimeout: 120_000 } : {}),
    logger: logger as never,
    browser,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: true,
    shouldSyncHistoryMessage: () => false,
    shouldIgnoreJid: (jid: string) =>
      jid === "status@broadcast" || jid.endsWith("@broadcast") || jid.endsWith("@newsletter"),
  });
  sock.ev.on("creds.update", saveCreds);
  return sock as unknown as WaSocket;
}

async function probe(load: () => Promise<{ version: number[]; isLatest: boolean }>): Promise<VersionProbe> {
  try {
    const result = await load();
    return { version: result.version, isLatest: result.isLatest };
  } catch {
    return { version: [], isLatest: false };
  }
}
