import { describe, expect, it } from "vitest";

import { botJidsFromUser, isBotMentioned } from "../jid.js";
import { normalizeMessage } from "./normalize.js";

describe("normalizeMessage", () => {
  it("reads text, captions, mentions, and phone jids", () => {
    const extended = normalizeMessage(
      {
        key: {
          id: "1",
          remoteJid: "120363@g.us",
          participant: "15550002222@lid",
          participantAlt: "15550002222@s.whatsapp.net",
          fromMe: false,
        },
        message: {
          extendedTextMessage: {
            text: "!jobs nurse",
            contextInfo: { mentionedJid: ["15550001111@s.whatsapp.net"] },
          },
        },
        messageTimestamp: 1_700_000_000,
      },
      0,
    );
    expect(extended).toMatchObject({
      id: "1",
      chatJid: "120363@g.us",
      senderJid: "15550002222@s.whatsapp.net",
      text: "!jobs nurse",
      isGroup: true,
      mentionedJids: ["15550001111@s.whatsapp.net"],
      timestamp: 1_700_000_000_000,
    });

    const wrapped = normalizeMessage(
      {
        key: { id: "2", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: { ephemeralMessage: { message: { conversation: "help" } } },
      },
      50,
    );
    expect(wrapped?.text).toBe("help");
  });

  it("reads a quoted reply when both the stanza and the sender are present", () => {
    const quoted = normalizeMessage(
      {
        key: {
          id: "q",
          remoteJid: "120363@g.us",
          participant: "15550002222@s.whatsapp.net",
          fromMe: false,
        },
        message: {
          extendedTextMessage: {
            text: "what about this one",
            contextInfo: { stanzaId: "bot-1", participant: "15550001111@s.whatsapp.net" },
          },
        },
      },
      0,
    );
    expect(quoted?.replyTo).toEqual({ id: "bot-1", senderJid: "15550001111@s.whatsapp.net", text: "" });

    const missingSender = normalizeMessage(
      {
        key: { id: "q2", remoteJid: "120363@g.us", participant: "15550002222@s.whatsapp.net", fromMe: false },
        message: { extendedTextMessage: { text: "what about this one", contextInfo: { stanzaId: "bot-1" } } },
      },
      0,
    );
    expect(missingSender?.replyTo).toEqual({ id: "bot-1", senderJid: "", text: "" });
  });

  it("reads a quoted conversation, caption, or document name", () => {
    const conversation = normalizeMessage(
      {
        key: { id: "q", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: {
          extendedTextMessage: {
            text: "2",
            contextInfo: {
              stanzaId: "bot-1",
              participant: "15550001111@s.whatsapp.net",
              quotedMessage: { conversation: "• *2. Ward nurse* — Kuda" },
            },
          },
        },
      },
      0,
    );
    expect(conversation?.replyTo).toEqual({
      id: "bot-1",
      senderJid: "15550001111@s.whatsapp.net",
      text: "• *2. Ward nurse* — Kuda",
    });

    const caption = normalizeMessage(
      {
        key: { id: "q2", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: {
          extendedTextMessage: {
            text: "more details",
            contextInfo: {
              stanzaId: "pic-1",
              participant: "15550001111@s.whatsapp.net",
              quotedMessage: { imageMessage: { caption: "Proof for the nurse role" } },
            },
          },
        },
      },
      0,
    );
    expect(caption?.replyTo?.text).toBe("Proof for the nurse role");

    const named = normalizeMessage(
      {
        key: { id: "q3", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: {
          extendedTextMessage: {
            text: "this one",
            contextInfo: {
              stanzaId: "doc-1",
              participant: "15550001111@s.whatsapp.net",
              quotedMessage: {
                documentWithCaptionMessage: {
                  message: { documentMessage: { fileName: "Ada-CV.pdf", mimetype: "application/pdf" } },
                },
              },
            },
          },
        },
      },
      0,
    );
    expect(named?.replyTo?.text).toBe("Ada-CV.pdf");
  });

  it("reads button, list, and quick-reply taps as the command id", () => {
    const button = normalizeMessage(
      {
        key: { id: "b", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: { buttonsResponseMessage: { selectedButtonId: "confirm", selectedDisplayText: "Confirm" } },
      },
      0,
    );
    expect(button?.text).toBe("confirm");

    const list = normalizeMessage(
      {
        key: {
          id: "l",
          remoteJid: "120363@g.us",
          participant: "15550002222@s.whatsapp.net",
          fromMe: false,
        },
        message: {
          listResponseMessage: {
            title: "Internships",
            singleSelectReply: { selectedRowId: "jobs type:internship" },
            contextInfo: { stanzaId: "menu-1", participant: "15550001111@s.whatsapp.net" },
          },
        },
      },
      0,
    );
    expect(list?.text).toBe("jobs type:internship");
    expect(list?.replyTo).toEqual({ id: "menu-1", senderJid: "15550001111@s.whatsapp.net", text: "" });

    const chip = normalizeMessage(
      {
        key: { id: "c", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: {
          interactiveResponseMessage: {
            nativeFlowResponseMessage: { name: "quick_reply", paramsJson: JSON.stringify({ id: "cancel", display_text: "Cancel" }) },
          },
        },
      },
      0,
    );
    expect(chip?.text).toBe("cancel");
  });

  it("drops broadcasts and messages with no text", () => {
    expect(
      normalizeMessage(
        { key: { id: "3", remoteJid: "status@broadcast", fromMe: false }, message: { conversation: "hi" } },
        0,
      ),
    ).toBeNull();
    expect(
      normalizeMessage({ key: { id: "4", remoteJid: "15550002222@s.whatsapp.net" }, message: {} }, 0),
    ).toBeNull();
  });

  it("keeps a document with or without a caption", () => {
    const bare = normalizeMessage(
      {
        key: { id: "doc", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: { documentMessage: { fileName: "Ada.pdf", mimetype: "application/pdf" } },
      },
      0,
    );
    expect(bare).toMatchObject({
      text: "",
      document: { fileName: "Ada.pdf", mimetype: "application/pdf" },
    });

    const captioned = normalizeMessage(
      {
        key: { id: "cap", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: {
          documentWithCaptionMessage: {
            message: {
              documentMessage: {
                fileName: "Ada.docx",
                mimetype: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                caption: "Ada Lovelace",
              },
            },
          },
        },
      },
      0,
    );
    expect(captioned?.text).toBe("Ada Lovelace");
    expect(captioned?.document?.fileName).toBe("Ada.docx");

    const photo = normalizeMessage(
      {
        key: { id: "pic", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: { imageMessage: { mimetype: "image/jpeg", caption: "Ada Lovelace" } },
      },
      0,
    );
    expect(photo?.text).toBe("Ada Lovelace");
    expect(photo?.document).toEqual({ fileName: "cv.jpg", mimetype: "image/jpeg" });

    const nested = normalizeMessage(
      {
        key: { id: "nest", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: {
          ephemeralMessage: {
            message: {
              viewOnceMessageV2Extension: {
                message: {
                  documentWithCaptionMessage: {
                    message: {
                      documentMessage: {
                        title: "Ada.docx",
                        mimetype: "application/octet-stream",
                        caption: "Ada Lovelace",
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      0,
    );
    expect(nested?.text).toBe("Ada Lovelace");
    expect(nested?.document).toEqual({
      fileName: "Ada.docx",
      mimetype: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
  });

  it("marks a forwarded message", () => {
    const inbound = normalizeMessage(
      {
        key: { id: "fwd", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: {
          extendedTextMessage: {
            text: "Internship at City Hospital",
            contextInfo: { isForwarded: true, forwardingScore: 1 },
          },
        },
      },
      0,
    );
    expect(inbound?.forwarded).toBe(true);
    expect(inbound?.text).toBe("Internship at City Hospital");
  });

  it("keeps a voice note and its mention even when there is no caption", () => {
    const inbound = normalizeMessage(
      {
        key: {
          id: "ptt",
          remoteJid: "120363@g.us",
          participant: "15550002222@s.whatsapp.net",
          fromMe: false,
        },
        message: {
          audioMessage: {
            mimetype: "audio/ogg; codecs=opus",
            ptt: true,
            seconds: 6,
            contextInfo: {
              mentionedJid: ["15550001111@s.whatsapp.net"],
              stanzaId: "bot-1",
              participant: "15550001111@s.whatsapp.net",
            },
          },
        },
        messageTimestamp: 1_700_000_000,
      },
      0,
    );
    expect(inbound).toMatchObject({
      id: "ptt",
      text: "",
      mentionedJids: ["15550001111@s.whatsapp.net"],
      audio: { mimetype: "audio/ogg; codecs=opus", seconds: 6 },
      replyTo: { id: "bot-1", senderJid: "15550001111@s.whatsapp.net" },
    });
    expect(normalizeMessage({
      key: { id: "v", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
      message: { videoMessage: { mimetype: "video/mp4" } },
    }, 0)).toBeNull();
  });

  it("maps a phone and a LID on one stanza and keeps the original id of an edit", () => {
    const paired = normalizeMessage(
      {
        key: {
          id: "dm",
          remoteJid: "999888777@lid",
          remoteJidAlt: "15550002222@s.whatsapp.net",
          fromMe: false,
        },
        message: { conversation: "nurse jobs" },
      },
      0,
    );
    expect(paired).toMatchObject({
      senderJid: "15550002222@s.whatsapp.net",
      aliasJid: "999888777@lid",
      text: "nurse jobs",
      editedFromId: null,
    });

    const edited = normalizeMessage(
      {
        key: { id: "edit-1", remoteJid: "15550002222@s.whatsapp.net", fromMe: false },
        message: {
          editedMessage: {
            message: {
              protocolMessage: {
                key: { id: "orig-1" },
                type: 14,
                editedMessage: { conversation: "data scientist jobs" },
              },
            },
          },
        },
      },
      0,
    );
    expect(edited).toMatchObject({
      id: "edit-1",
      text: "data scientist jobs",
      editedFromId: "orig-1",
    });
  });
});

describe("isBotMentioned", () => {
  it("matches a mention jid or an @phone token against the bot user id", () => {
    const bot = ["15550001111:1@s.whatsapp.net"];
    expect(isBotMentioned("hi", ["15550001111@s.whatsapp.net"], bot)).toBe(true);
    expect(isBotMentioned("@15550001111 jobs", [], bot)).toBe(true);
    expect(isBotMentioned("hello", [], bot)).toBe(false);
    expect(isBotMentioned("hi", ["999888777@lid"], [...bot, "999888777@lid"])).toBe(true);
    expect(isBotMentioned("hi", ["999888777@lid"], bot)).toBe(false);
    expect(botJidsFromUser({ id: "15550001111:1@s.whatsapp.net", lid: "999888777@lid", phoneNumber: "15550001111@s.whatsapp.net" })).toEqual([
      "15550001111@s.whatsapp.net",
      "15550001111:1@s.whatsapp.net",
      "999888777@lid",
    ]);
  });
});
