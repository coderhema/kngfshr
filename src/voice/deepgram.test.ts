import { describe, expect, it } from "vitest";

import { heardEcho, transcribeVoice } from "./deepgram.js";

describe("Deepgram", () => {
  it("posts the audio bytes to nova and detects the language", async () => {
    let seen = "";
    const transcript = await transcribeVoice({
      apiKey: "dg_test",
      bytes: new Uint8Array([9, 8, 7]),
      mime: "audio/ogg",
      fetchImpl: async (url, init) => {
        const size = init?.body instanceof ArrayBuffer ? init.body.byteLength : 0;
        seen = `${url} ${init?.headers && new Headers(init.headers).get("Authorization")} ${size}`;
        return Response.json({
          results: {
            channels: [{ detected_language: "en", alternatives: [{ transcript: "how far, find nursing work", confidence: 0.91 }] }],
          },
        });
      },
    });
    expect(seen).toContain("model=nova-3-general");
    expect(seen).toContain("detect_language=true");
    expect(seen).toContain("Token dg_test");
    expect(seen).toContain(" 3");
    expect(transcript).toEqual({ text: "how far, find nursing work", confidence: 0.91, language: "en" });
    expect(heardEcho(transcript!)).toBeNull();
  });

  it("echoes a low-confidence transcript and treats a missing score as sure", () => {
    expect(heardEcho({ text: "help", confidence: 0.4, language: "" })).toBe('I heard: "help"');
    expect(heardEcho({ text: "bonjour", confidence: 1, language: "fr" })).toBeNull();
  });

  it("stays off when the key is empty", async () => {
    let called = 0;
    const transcript = await transcribeVoice({
      apiKey: "",
      bytes: new Uint8Array([1]),
      mime: "audio/ogg",
      fetchImpl: async () => {
        called += 1;
        return Response.json({});
      },
    });
    expect(transcript).toBeNull();
    expect(called).toBe(0);
  });
});
