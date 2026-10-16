import type { ChatClient } from "../chat/types.js";
import { EXTRACT_JSON_SCHEMA, EXTRACT_SYSTEM, parseSearchSpec, type SearchSpec } from "../pipeline/spec.js";
import { decideJev, type JevComplete, type JevOutcome } from "./decide.js";
import type { JevClient } from "./turn.js";
import { JEV_JSON_SCHEMA } from "./schema.js";

export function modelJev(client: ChatClient): JevClient {
  return {
    decide(text: string): Promise<JevOutcome> {
      return decideJev(text, jsonCompleter(client, "jev_decision", JEV_JSON_SCHEMA));
    },
    extract(text: string): Promise<SearchSpec | null> {
      return extractSpec(text, jsonCompleter(client, "search_spec", EXTRACT_JSON_SCHEMA));
    },
  };
}

async function extractSpec(text: string, complete: JevComplete): Promise<SearchSpec | null> {
  const first = parseSearchSpec(await complete(EXTRACT_SYSTEM, text));
  if (first.ok) return first.value;
  const retry = parseSearchSpec(
    await complete(EXTRACT_SYSTEM, `${text}\n\nThe previous reply was invalid (${first.reason}). Reply with one JSON object.`),
  );
  return retry.ok ? retry.value : null;
}

function jsonCompleter(client: ChatClient, name: string, schema: Record<string, unknown>): JevComplete {
  return async (system, user) => {
    const completion = await client.complete({
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      tools: [],
      responseFormat: { type: "json_schema", json_schema: { name, strict: true, schema } },
    });
    return completion.content;
  };
}
