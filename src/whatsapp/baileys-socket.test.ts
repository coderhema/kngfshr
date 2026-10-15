import { describe, expect, it, vi } from "vitest";

vi.mock("@whiskeysockets/baileys", () => ({
  default: vi.fn(() => ({ ev: { on: vi.fn() } })),
  useMultiFileAuthState: vi.fn(async () => ({
    state: { creds: { registered: false }, keys: {} },
    saveCreds: vi.fn(),
  })),
  fetchLatestBaileysVersion: vi.fn(async () => ({ version: [2, 3000, 1043857760], isLatest: true })),
  fetchLatestWaWebVersion: vi.fn(async () => ({ version: [2, 3000, 1050302056], isLatest: true })),
  makeCacheableSignalKeyStore: vi.fn((keys: unknown) => keys),
  Browsers: {
    macOS: (name: string) => ["Mac OS", name, "14.4.1"] as [string, string, string],
  },
}));

import makeWASocket, { fetchLatestBaileysVersion, fetchLatestWaWebVersion, useMultiFileAuthState } from "@whiskeysockets/baileys";

import { createBaileysSocket } from "./baileys-socket.js";

describe("createBaileysSocket", () => {
  it("persists auth and keeps the WhatsApp session quiet", async () => {
    await createBaileysSocket("/tmp/kngfshr-auth");
    const firstSocket = vi.mocked(makeWASocket).mock.results[0]?.value as { ev: { on: ReturnType<typeof vi.fn> } };
    expect(firstSocket.ev.on).toHaveBeenCalledWith("creds.update", expect.any(Function));
    const config = vi.mocked(makeWASocket).mock.calls[0]?.[0];
    expect(config).toMatchObject({
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: true,
      version: [2, 3000, 1050302056],
      browser: ["Mac OS", "Desktop", "14.4.1"],
    });
    expect(config?.qrTimeout).toBeUndefined();
    expect(config?.shouldSyncHistoryMessage?.({} as never)).toBe(false);
    expect(config?.shouldIgnoreJid?.("status@broadcast")).toBe(true);

    vi.mocked(fetchLatestWaWebVersion).mockRejectedValueOnce(new Error("offline"));
    vi.mocked(fetchLatestBaileysVersion).mockRejectedValueOnce(new Error("offline"));
    await createBaileysSocket("/tmp/kngfshr-auth");
    const fallback = vi.mocked(makeWASocket).mock.calls[1]?.[0];
    expect(fallback?.version).toBeUndefined();
  });

  it("pairs as Chrome and drops a half-finished login", async () => {
    const saveCreds = vi.fn();
    const creds: { registered: boolean; me?: { id: string }; pairingCode?: string } = {
      registered: false,
      me: { id: "2348023008587@s.whatsapp.net" },
      pairingCode: "ABCD1234",
    };
    vi.mocked(useMultiFileAuthState).mockResolvedValueOnce({
      state: { creds, keys: {} },
      saveCreds,
    } as never);
    const notes: string[] = [];
    await createBaileysSocket("/tmp/kngfshr-auth", {
      authMode: "pairing",
      onLog: (_level, message) => notes.push(message),
    });
    expect(creds.me).toBeUndefined();
    expect(creds.pairingCode).toBeUndefined();
    expect(saveCreds).toHaveBeenCalledOnce();
    expect(notes.some((note) => note.includes("unfinished"))).toBe(true);
    const config = vi.mocked(makeWASocket).mock.calls.at(-1)?.[0];
    expect(config?.browser).toEqual(["Mac OS", "Chrome", "14.4.1"]);
    expect(config?.qrTimeout).toBe(120_000);
    expect(config?.version).toEqual([2, 3000, 1050302056]);
  });
});
