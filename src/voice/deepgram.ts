/** Pre-recorded Nova transcription. https://developers.deepgram.com/docs/language-detection */
const LISTEN_URL = "https://api.deepgram.com/v1/listen?model=nova-3-general&detect_language=true&smart_format=true&punctuate=true";

export const LOW_CONFIDENCE = 0.75;

export interface Transcript {
  text: string;
  confidence: number;
  language: string;
}

export async function transcribeVoice(input: {
  apiKey: string;
  bytes: Uint8Array;
  mime: string;
  fetchImpl?: typeof fetch;
}): Promise<Transcript | null> {
  const key = input.apiKey.trim();
  if (!key || input.bytes.byteLength === 0) return null;
  try {
    const response = await (input.fetchImpl ?? fetch)(LISTEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Token ${key}`,
        "Content-Type": input.mime || "audio/ogg",
        Accept: "application/json",
      },
      body: ownedBytes(input.bytes),
    });
    if (!response.ok) return null;
    return transcriptFrom((await response.json()) as unknown);
  } catch {
    return null;
  }
}

export function transcriptFrom(payload: unknown): Transcript | null {
  const record = asRecord(payload);
  const results = asRecord(record?.results);
  const channels = Array.isArray(results?.channels) ? results.channels : [];
  const channel = asRecord(channels[0]);
  const alternatives = Array.isArray(channel?.alternatives) ? channel.alternatives : [];
  const alternative = asRecord(alternatives[0]);
  const text = typeof alternative?.transcript === "string" ? alternative.transcript.replace(/\s+/g, " ").trim() : "";
  if (!text) return null;
  const confidence = typeof alternative?.confidence === "number" && Number.isFinite(alternative.confidence) ? alternative.confidence : 1;
  const language = typeof channel?.detected_language === "string" ? channel.detected_language : "";
  return { text: text.slice(0, 2_000), confidence, language };
}

export function heardEcho(transcript: Transcript): string | null {
  if (transcript.confidence >= LOW_CONFIDENCE) return null;
  return `I heard: "${transcript.text}"`;
}

function ownedBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}
