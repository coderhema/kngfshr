import { ChatError, stripThink } from "../chat/client.js";
import type { ChatClient } from "../chat/types.js";
import { countryCodeFor, matchPlaceName } from "../opportunities/places.js";
import { isRolePhrase, namedCompany } from "./constraints.js";
import { employerLabel, isKnownEmployer } from "./employers.js";
import { extractSlots, storedStage, storedWorkplace, type Slots } from "./slots.js";

/** Slots the model may add. Pay, level, and programme stay with the deterministic parser. */
export type ModelSlots = Partial<Pick<Slots, "role" | "company" | "location" | "country" | "stage" | "workplace">>;

export type SlotReader = (text: string) => Promise<ModelSlots | null>;

/** A slower reader is skipped, so the turn goes on with what the parser found. */
export const SLOT_READ_TIMEOUT_MS = 4_000;

const STAGES = ["", "internship", "job", "full_time", "part_time", "contract", "open_source", "graduate", "apprenticeship", "fellowship"];
const WORKPLACES = ["", "remote", "onsite", "hybrid"];

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["role", "company", "location", "stage", "workplace"],
  properties: {
    role: { type: "string", description: "Job role in English, lowercase, such as software engineer or nurse. Empty when none." },
    company: { type: "string", description: "Employer exactly as the student wrote it. Empty when none." },
    location: { type: "string", description: "City or country in English. Empty when none, and empty for worldwide." },
    stage: { type: "string", enum: STAGES },
    workplace: { type: "string", enum: WORKPLACES },
  },
};

const SYSTEM = [
  "Read one WhatsApp message from a student looking for work and return the search slots it names.",
  "Use only this message. Never guess a slot the message does not state. Translate a role or place to English.",
  "SWE and SDE are software engineer, PM is product manager, DS is data scientist, ML is machine learning engineer.",
  "A word is a company only if it is a real employer the student named, never a role abbreviation.",
].join(" ");

/** The chat model as a structured slot reader. It sees only the message, so a profile field cannot leak in. */
export function modelSlotReader(client: ChatClient, timeoutMs = SLOT_READ_TIMEOUT_MS): SlotReader {
  return async (text) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref?.();
    });
    try {
      const completion = await Promise.race([
        client.complete({
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content: text.slice(0, 500) },
          ],
          tools: [],
          responseFormat: { type: "json_schema", json_schema: { name: "search_slots", strict: true, schema: SCHEMA } },
        }),
        timeout,
      ]);
      return completion ? validateModelSlots(completion.content, text) : null;
    } catch (error) {
      if (error instanceof ChatError) throw error;
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Keeps a model slot only when it checks out: a role from the role vocabulary, a place from the place
 * list, a stage or workplace from the enums, and a company that is a known employer or appears in the message.
 */
export function validateModelSlots(content: string, utterance: string): ModelSlots | null {
  let record: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(stripThink(content));
    if (!parsed || typeof parsed !== "object") return null;
    record = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const out: ModelSlots = {};
  const role = extractSlots(text(record.role)).role;
  if (role && isRolePhrase(role)) out.role = role;
  const company = text(record.company).trim();
  const grounded = isKnownEmployer(company) || utterance.toLowerCase().includes(company.toLowerCase());
  const readsAsRole = !isKnownEmployer(company) && isRolePhrase(extractSlots(company).role);
  if (company && namedCompany(company) && grounded && !readsAsRole) out.company = employerLabel(company);
  const location = text(record.location).trim();
  if (location && matchPlaceName(location.toLowerCase())) {
    out.location = location;
    out.country = countryCodeFor(location) ?? null;
  }
  const stage = storedStage(record.stage);
  if (stage) out.stage = stage;
  const workplace = storedWorkplace(record.workplace);
  if (workplace) out.workplace = workplace;
  return Object.keys(out).length > 0 ? out : null;
}

const SEARCH_CUE = /\b(?:jobs?|roles?|intern|internships?|work|position|vacanc\w*|openings?|hiring|careers?|find|looking|search\w*|apply|stage|stagiaire|empleo|trabajo|emploi|stelle|praktikum|vaga|estagio|estágio|practicas|prácticas|pasant\w*|graduate|grad|placement|apprentice\w*|freelance|contract)\b/iu;

/** Worth a model read: short, and it sounds like a search the parser could not place. */
export function worthReading(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length >= 4 && trimmed.length <= 300 && SEARCH_CUE.test(trimmed);
}

/** The parser's slots win. The model only fills slots the parser left empty. */
export function mergeModelSlots(parsed: Slots, model: ModelSlots | null): Slots {
  if (!model) return parsed;
  return {
    ...parsed,
    role: parsed.role && isRolePhrase(parsed.role) ? parsed.role : model.role || parsed.role,
    company: parsed.company || model.company || "",
    location: parsed.location || (parsed.anyPlace ? "" : model.location || ""),
    country: parsed.location ? parsed.country : parsed.anyPlace ? null : (model.country ?? parsed.country),
    stage: parsed.stage ?? (parsed.anyStage ? null : (model.stage ?? null)),
    workplace: parsed.workplace ?? model.workplace ?? null,
  };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
