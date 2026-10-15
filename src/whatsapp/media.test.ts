import { describe, expect, it } from "vitest";

import { downloadWhatsAppDocument, flattenMediaMessage, type MediaDownload } from "./media.js";
import type { RawInbound } from "./normalize.js";

const wrapped: RawInbound = {
  key: { id: "doc-1", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
  message: {
    ephemeralMessage: {
      message: {
        viewOnceMessageV2: {
          message: {
            documentWithCaptionMessage: {
              message: {
                documentMessage: {
                  fileName: "Ada.pdf",
                  mimetype: "application/octet-stream",
                  url: "https://mmg.whatsapp.net/ada.pdf",
                },
              },
            },
          },
        },
      },
    },
  },
};

describe("downloadWhatsAppDocument", () => {
  it("unwraps caption, ephemeral, and view-once wrappers before the download", async () => {
    const seen: RawInbound[] = [];
    const download: MediaDownload = async (message, type, _options, ctx) => {
      expect(type).toBe("buffer");
      expect(typeof ctx.reuploadRequest).toBe("function");
      seen.push(message);
      return Buffer.from("%PDF-1.4");
    };
    const bytes = await downloadWhatsAppDocument(wrapped, async (message) => message, { download });
    expect(bytes[0]).toBe(0x25);
    expect(seen[0]?.message).toMatchObject({
      documentMessage: { fileName: "Ada.pdf", mimetype: "application/octet-stream" },
    });
    expect(seen[0]?.message).not.toHaveProperty("ephemeralMessage");
    expect(seen[0]?.message).not.toHaveProperty("documentWithCaptionMessage");
  });

  it("asks Baileys to reupload when the media URL is gone", async () => {
    let calls = 0;
    const logs: string[] = [];
    const download: MediaDownload = async (message, _type, _options, ctx) => {
      calls += 1;
      if (calls === 1) {
        expect(typeof ctx.reuploadRequest).toBe("function");
        const error = new Error("media expired") as Error & { status: number };
        error.status = 410;
        throw error;
      }
      expect(message.message).toMatchObject({ documentMessage: { url: "https://mmg.whatsapp.net/fresh.pdf" } });
      return Buffer.from("fresh");
    };
    const bytes = await downloadWhatsAppDocument(
      wrapped,
      async (message) => {
        const flat = flattenMediaMessage(message);
        const document = flat.message?.documentMessage as { url?: string };
        document.url = "https://mmg.whatsapp.net/fresh.pdf";
        return flat;
      },
      { download, log: (message) => logs.push(message) },
    );
    expect(Buffer.from(bytes).toString()).toBe("fresh");
    expect(calls).toBe(2);
    expect(logs).toEqual(["CV download reupload"]);
    expect(logs.join(" ")).not.toContain("Ada");
  });

  it("does not loop when there is no reupload handler", async () => {
    let calls = 0;
    const download: MediaDownload = async () => {
      calls += 1;
      const error = new Error("not a media message");
      throw error;
    };
    await expect(downloadWhatsAppDocument(wrapped, undefined, { download })).rejects.toThrow(/not a media message/);
    expect(calls).toBe(1);
  });
});
