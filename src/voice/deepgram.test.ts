import { describe, expect, it } from "vitest";

import { heardEcho, listenUrl, transcribeVoice } from "./deepgram.js";

function reply(text: string, confidence: number, language = "en", languageConfidence?: number): Response {
  return Response.json({
    results: {
      channels: [{ detected_language: language, language_confidence: languageConfidence, alternatives: [{ transcript: text, confidence }] }],
    },
  });
}

describe("Deepgram", () => {
  it("posts the audio bytes to nova-3 with restricted detection and the opus mime", async () => {
    let seen = "";
    let mime = "";
    const transcript = await transcribeVoice({
      apiKey: "dg_test",
      bytes: new Uint8Array([9, 8, 7]),
      mime: "audio/ogg; codecs=opus",
      fetchImpl: async (url, init) => {
        const size = init?.body instanceof ArrayBuffer ? init.body.byteLength : 0;
        const headers = new Headers(init?.headers);
        mime = headers.get("Content-Type") ?? "";
        seen = `${url} ${headers.get("Authorization")} ${size}`;
        return reply("how far, find nursing work", 0.91, "en", 0.98);
      },
    });
    expect(seen).toContain("model=nova-3");
    expect(seen).toContain("detect_language=en");
    expect(seen).toContain("detect_language=fr");
    expect(seen).toContain("smart_format=true");
    expect(seen).toContain("punctuate=true");
    expect(seen).toContain("Token dg_test");
    expect(seen).toContain(" 3");
    expect(mime).toBe("audio/ogg; codecs=opus");
    expect(transcript).toEqual({ text: "how far, find nursing work", confidence: 0.91, language: "en", languageConfidence: 0.98 });
    expect(heardEcho(transcript!)).toBeNull();
  });

  it("pins the language when one is set", () => {
    expect(listenUrl("en")).toContain("language=en");
    expect(listenUrl("en")).not.toContain("detect_language");
    expect(listenUrl("multi")).toContain("language=multi");
    expect(listenUrl("auto")).toContain("detect_language=en");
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

  it("retries once after a 5xx and then succeeds", async () => {
    let calls = 0;
    const transcript = await transcribeVoice({
      apiKey: "k",
      bytes: new Uint8Array([1]),
      mime: "audio/ogg",
      fetchImpl: async () => {
        calls += 1;
        return calls === 1 ? new Response("busy", { status: 503 }) : reply("apply 2", 0.9);
      },
    });
    expect(calls).toBe(2);
    expect(transcript?.text).toBe("apply 2");
  });

  it("times out, retries once, and logs without the key", async () => {
    let calls = 0;
    const logs: string[] = [];
    const transcript = await transcribeVoice({
      apiKey: "secret-key",
      bytes: new Uint8Array([1]),
      mime: "audio/ogg",
      timeoutMs: 20,
      log: (_level, line) => logs.push(line),
      fetchImpl: (_url, init) => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
      },
    });
    expect(transcript).toBeNull();
    expect(calls).toBe(2);
    expect(logs.join(" ")).toContain("timeout");
    expect(logs.join(" ")).not.toContain("secret-key");
  });

  it("does not retry a bad key", async () => {
    let calls = 0;
    const logs: string[] = [];
    const transcript = await transcribeVoice({
      apiKey: "bad",
      bytes: new Uint8Array([1]),
      mime: "audio/ogg",
      log: (_level, line) => logs.push(line),
      fetchImpl: async () => {
        calls += 1;
        return new Response("no", { status: 401 });
      },
    });
    expect(transcript).toBeNull();
    expect(calls).toBe(1);
    expect(logs[0]).toContain("auth");
  });

  it("retries an unsure non-English pick as English and keeps the better one", async () => {
    const urls: string[] = [];
    const transcript = await transcribeVoice({
      apiKey: "k",
      bytes: new Uint8Array([1]),
      mime: "audio/ogg",
      fetchImpl: async (url) => {
        urls.push(String(url));
        return urls.length === 1 ? reply("ik zoek werk", 0.5, "nl", 0.3) : reply("I'm looking for work", 0.88);
      },
    });
    expect(urls[1]).toContain("language=en");
    expect(transcript?.text).toBe("I'm looking for work");
  });

  it("returns null for an empty transcript", async () => {
    const transcript = await transcribeVoice({
      apiKey: "k",
      bytes: new Uint8Array([1]),
      mime: "audio/ogg",
      fetchImpl: async () => reply("", 0),
    });
    expect(transcript).toBeNull();
  });
});
