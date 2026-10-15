/**
 * LlamaParse v2. Upload and parse in one call, then poll for markdown.
 * https://developers.llamaindex.ai/llamaparse/parse/guides/api-reference/
 * Field extraction stays in the local reader. This module only returns text.
 */

const PARSE_ORIGIN = "https://api.cloud.llamaindex.ai";
const POLLS = 8;

export async function llamaParseText(input: {
  apiKey: string;
  bytes: Uint8Array;
  fileName: string;
  mime: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}): Promise<string | null> {
  const key = input.apiKey.trim();
  if (!key || input.bytes.byteLength === 0) return null;
  const fetchImpl = input.fetchImpl ?? fetch;
  const sleep = input.sleep ?? delay;
  let jobId = "";
  try {
    const body = new FormData();
    body.append("file", new Blob([ownedBytes(input.bytes)], { type: input.mime || "application/octet-stream" }), input.fileName || "cv");
    body.append("configuration", JSON.stringify({ tier: "fast", version: "latest" }));
    const started = await fetchImpl(`${PARSE_ORIGIN}/api/v2/parse/upload`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      body,
    });
    if (!started.ok) return null;
    const created = (await started.json()) as unknown;
    jobId = jobIdFrom(created);
    const immediate = markdownFrom(created);
    if (immediate.length >= 40 && isDone(created)) return immediate;
  } catch {
    return null;
  }
  if (!jobId) return null;
  let wait = 1_000;
  for (let attempt = 0; attempt < POLLS; attempt += 1) {
    await sleep(wait);
    wait = Math.min(4_000, wait + 500);
    try {
      const response = await fetchImpl(`${PARSE_ORIGIN}/api/v2/parse/${encodeURIComponent(jobId)}?expand=markdown`, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      });
      if (!response.ok) continue;
      const payload = (await response.json()) as unknown;
      const status = jobStatus(payload);
      if (status === "FAILED" || status === "ERROR" || status === "CANCELLED") return null;
      const text = markdownFrom(payload);
      if (isDone(payload) && text.length > 0) return text;
    } catch {
      return null;
    }
  }
  return null;
}

function isDone(payload: unknown): boolean {
  const status = jobStatus(payload);
  return status === "COMPLETED" || status === "SUCCESS" || status === "SUCCEEDED";
}

function jobIdFrom(payload: unknown): string {
  const record = asRecord(payload);
  if (!record) return "";
  const direct = firstString(record, ["id", "job_id", "jobId"]);
  if (direct) return direct;
  const job = asRecord(record.job);
  return job ? firstString(job, ["id", "job_id", "jobId"]) : "";
}

function jobStatus(payload: unknown): string {
  const record = asRecord(payload);
  if (!record) return "";
  const job = asRecord(record.job);
  const nested = job ? firstString(job, ["status"]) : "";
  return (nested || firstString(record, ["status"])).toUpperCase();
}

export function markdownFrom(payload: unknown): string {
  const parts: string[] = [];
  collectMarkdown(payload, parts, 0);
  return parts.join("\n\n").replace(/\s+\n/g, "\n").trim().slice(0, 80_000);
}

function collectMarkdown(value: unknown, parts: string[], depth: number): void {
  if (depth > 8 || parts.join("").length > 80_000) return;
  if (typeof value === "string") {
    const text = value.trim();
    if (text.length >= 20) parts.push(text);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectMarkdown(item, parts, depth + 1);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  const pages = record.pages ?? record.markdown;
  if (pages && pages !== value) collectMarkdown(pages, parts, depth + 1);
  const named = firstString(record, ["markdown", "markdown_full", "text", "text_full"]);
  if (named.length >= 20) parts.push(named);
  else {
    for (const child of Object.values(record)) {
      if (typeof child === "string" || Array.isArray(child) || asRecord(child)) collectMarkdown(child, parts, depth + 1);
    }
  }
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function ownedBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
