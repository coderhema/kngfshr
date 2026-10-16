/**
 * Pre-recorded Nova transcription for WhatsApp voice notes.
 * https://developers.deepgram.com/docs/pre-recorded-audio
 * https://developers.deepgram.com/docs/language-detection
 */
const LISTEN_BASE = "https://api.deepgram.com/v1/listen";

/** Below this the bot repeats what it heard before acting. */
export const LOW_CONFIDENCE = 0.75;
/** Below this the transcript is treated as unheard and the student is asked to resend or type. */
export const UNUSABLE_CONFIDENCE = 0.35;
/** WhatsApp voice notes past this are refused before download. */
export const MAX_VOICE_SECONDS = 5 * 60;
export const MAX_VOICE_BYTES = 20 * 1024 * 1024;
export const DEEPGRAM_TIMEOUT_MS = 30_000;

/**
 * Detection is limited to languages a student here is likely to speak. Open detection can read
 * Nigerian-accented English as Dutch or Malay and return nonsense.
 */
const DETECT_LANGUAGES = ["en", "fr", "es", "pt"] as const;
/** A non-English pick under this is retried as English. */
const LANGUAGE_FALLBACK_BELOW = 0.6;

export interface Transcript {
  text: string;
  confidence: number;
  language: string;
  /** 0..1 when Deepgram detected the language. Absent with a fixed language. */
  languageConfidence?: number;
}

export type DeepgramFailure = "auth" | "quota" | "http" | "timeout" | "network" | "empty";

export interface TranscribeInput {
  apiKey: string;
  bytes: Uint8Array;
  mime: string;
  /** "en", "multi", or another Deepgram code. Empty runs restricted detection. */
  language?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Status lines only. Never receives the audio, the key, or the transcript. */
  log?: (level: "info" | "warn", message: string) => void;
}

export function listenUrl(language = ""): string {
  const params = new URLSearchParams({ model: "nova-3", smart_format: "true", punctuate: "true" });
  const fixed = language.trim().toLowerCase();
  if (fixed && fixed !== "auto") params.set("language", fixed);
  else for (const code of DETECT_LANGUAGES) params.append("detect_language", code);
  return `${LISTEN_BASE}?${params.toString()}`;
}

export async function transcribeVoice(input: TranscribeInput): Promise<Transcript | null> {
  const key = input.apiKey.trim();
  if (!key || input.bytes.byteLength === 0) return null;
  const first = await listenOnce(input, key, input.language ?? "");
  if (!("text" in first)) {
    if (first.failure !== "empty") input.log?.("warn", `Deepgram voice note failed: ${first.failure}${first.status ? ` (HTTP ${first.status})` : ""}.`);
    return null;
  }
  const detected = !input.language || input.language.trim().toLowerCase() === "auto";
  const unsure =
    detected &&
    first.language &&
    !first.language.toLowerCase().startsWith("en") &&
    (first.languageConfidence ?? 1) < LANGUAGE_FALLBACK_BELOW;
  if (!unsure) return first;
  const english = await listenOnce(input, key, "en");
  if ("text" in english && english.confidence >= first.confidence) return english;
  return first;
}

type ListenResult = Transcript | { failure: DeepgramFailure; status?: number };

/** One request with one retry on timeout, network error, 429, or 5xx. */
async function listenOnce(input: TranscribeInput, key: string, language: string): Promise<ListenResult> {
  let last: ListenResult = { failure: "network" };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    last = await post(input, key, language);
    if ("text" in last) return last;
    const retryable = last.failure === "timeout" || last.failure === "network" || (last.failure === "http" && ((last.status ?? 0) === 429 || (last.status ?? 0) >= 500));
    if (!retryable) return last;
  }
  return last;
}

async function post(input: TranscribeInput, key: string, language: string): Promise<ListenResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEEPGRAM_TIMEOUT_MS);
  try {
    const response = await (input.fetchImpl ?? fetch)(listenUrl(language), {
      method: "POST",
      headers: {
        Authorization: `Token ${key}`,
        "Content-Type": input.mime || "audio/ogg",
        Accept: "application/json",
      },
      body: ownedBytes(input.bytes),
      signal: controller.signal,
    });
    if (response.status === 401 || response.status === 403) return { failure: "auth", status: response.status };
    if (response.status === 402) return { failure: "quota", status: 402 };
    if (!response.ok) return { failure: "http", status: response.status };
    return transcriptFrom((await response.json()) as unknown) ?? { failure: "empty" };
  } catch (error) {
    if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) return { failure: "timeout" };
    return { failure: "network" };
  } finally {
    clearTimeout(timer);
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
  const transcript: Transcript = { text: text.slice(0, 2_000), confidence, language };
  if (typeof channel?.language_confidence === "number" && Number.isFinite(channel.language_confidence)) {
    transcript.languageConfidence = channel.language_confidence;
  }
  return transcript;
}

export function heardEcho(transcript: Transcript): string | null {
  if (transcript.confidence >= LOW_CONFIDENCE) return null;
  return heardLine(transcript.text);
}

export function heardLine(text: string): string {
  const short = text.length > 200 ? `${text.slice(0, 197).trimEnd()}…` : text;
  return `I heard: "${short}"`;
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
