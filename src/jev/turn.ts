import type { TurnPlan } from "../chat/turn.js";
import { isExplicitCancel, isExplicitConfirm } from "../commands/parse.js";
import { assertNever } from "../assert-never.js";
import { noteJev } from "../jobs/diagnostics.js";
import type { JobSearchRequest } from "../jobs/search.js";
import { PAGE_SIZE } from "../pipeline/meter.js";
import type { SearchHit } from "../types.js";
import { loosenLine } from "../pipeline/filter.js";
import {
  applyPick,
  canSearch,
  findConflict,
  mergeSpecs,
  normalizeSpec,
  withDefaultCountry,
  type NormalizedSearch,
} from "../pipeline/normalize.js";
import { runJobPipeline, type PipelineResult } from "../pipeline/run.js";
import type { SearchSpec } from "../pipeline/spec.js";
import type { ReplyPrompt } from "../types.js";
import { clarificationFor, clarificationPrompt, conflictPrompt } from "./ask.js";
import { pollBypass, type SpecBook } from "./book.js";
import { applyRankFrom, routeKind, type JevOutcome } from "./decide.js";
import type { JevAction } from "./schema.js";

export interface JevClient {
  decide(text: string): Promise<JevOutcome>;
  extract(text: string): Promise<SearchSpec | null>;
}

export type JevTurnResult =
  | { kind: "ask"; text: string; prompt?: ReplyPrompt }
  | { kind: "chat" }
  | { kind: "apply"; rank: number | null }
  | { kind: "confirm" }
  | { kind: "cancel" }
  | { kind: "reminders" }
  | { kind: "results"; pipeline: PipelineResult; spec: NormalizedSearch }
  | { kind: "page"; start: number; count: number }
  | { kind: "limited"; warn: boolean };

export async function runJevTurn(input: {
  text: string;
  userJid: string;
  now: number;
  country: string;
  hasResults: boolean;
  jev: JevClient;
  book: SpecBook;
  search(request: JobSearchRequest): Promise<SearchHit[]>;
  fetchImpl?: typeof fetch;
  fetchPage?: (url: string) => Promise<string>;
  expandBoard?: (url: string) => Promise<string[]>;
  xBearerToken?: string;
  log?: (line: string) => void;
  allowSearch?: () => "allow" | "warn" | "silent";
}): Promise<JevTurnResult> {
  const bypass = pollBypass(input.text);
  if (bypass === "show") return showMore(input);
  if (bypass === "new") {
    input.book.clear(input.userJid);
    return ask(["title"]);
  }
  if (bypass && typeof bypass === "object") return resolvePick(input, bypass.pick);

  const outcome = await input.jev.decide(input.text);
  noteJev({
    at: input.now,
    action: outcome.action,
    confidence: outcome.confidence,
    missing: outcome.missing.join(","),
    text: input.text,
  });
  input.log?.(`jev action=${outcome.action} confidence=${outcome.confidence} missing=${outcome.missing.join(",")}`);
  return dispatch(input, outcome);
}

async function dispatch(
  input: Parameters<typeof runJevTurn>[0],
  outcome: JevOutcome,
): Promise<JevTurnResult> {
  const kind = routeKind(outcome.action);
  switch (kind) {
    case "ask":
      return ask(outcome.missing);
    case "show":
      return showMore(input);
    case "apply":
      return { kind: "apply", rank: applyRankFrom(input.text) };
    // The model may guess confirm or cancel from small talk. Only clear words act on an application.
    case "confirm":
      return isExplicitConfirm(input.text) ? { kind: "confirm" } : { kind: "chat" };
    case "cancel":
      return isExplicitCancel(input.text) ? { kind: "cancel" } : { kind: "chat" };
    case "reminders":
      return { kind: "reminders" };
    case "chat":
      return { kind: "chat" };
    case "search":
      return search(input, outcome.action);
    default: {
      const never: never = kind;
      return never;
    }
  }
}

async function search(input: Parameters<typeof runJevTurn>[0], action: JevAction): Promise<JevTurnResult> {
  if (action === "new_search") input.book.clear(input.userJid);
  const extracted = await input.jev.extract(input.text);
  if (!extracted) return ask(["title"]);
  let spec = normalizeSpec(extracted, input.text);
  if (action === "refine_search") {
    const prior = input.book.get(input.userJid);
    if (prior) spec = mergeSpecs(prior, spec);
  }
  const conflict = findConflict(input.text, spec);
  if (conflict) {
    input.book.setPick(input.userJid, { spec, conflict });
    return {
      kind: "ask",
      text: conflict.question,
      prompt: conflictPrompt(conflict.question, conflict.options),
    };
  }
  spec = withDefaultCountry(spec, input.country);
  if (!canSearch(spec)) return ask(["title"]);
  return runSpec(input, spec);
}

async function resolvePick(input: Parameters<typeof runJevTurn>[0], choice: 0 | 1 | "both"): Promise<JevTurnResult> {
  const pending = input.book.takePick(input.userJid);
  if (!pending) return ask(["title"]);
  input.book.clearPick(input.userJid);
  const spec = withDefaultCountry(applyPick(pending.spec, pending.conflict, choice), input.country);
  if (!canSearch(spec)) return ask(["title"]);
  return runSpec(input, spec);
}

async function runSpec(input: Parameters<typeof runJevTurn>[0], spec: NormalizedSearch): Promise<JevTurnResult> {
  const allowed = input.allowSearch?.() ?? "allow";
  if (allowed !== "allow") return { kind: "limited", warn: allowed === "warn" };
  input.book.set(input.userJid, spec);
  const pipeline = await runJobPipeline(spec, {
    search: input.search,
    now: input.now,
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    ...(input.fetchPage ? { fetchPage: input.fetchPage } : {}),
    ...(input.expandBoard ? { expandBoard: input.expandBoard } : {}),
    ...(input.xBearerToken ? { xBearerToken: input.xBearerToken } : {}),
    ...(input.log ? { log: input.log } : {}),
  });
  input.book.setShown(input.userJid, Math.min(PAGE_SIZE, pipeline.listings.length));
  return { kind: "results", pipeline, spec };
}

function showMore(input: Parameters<typeof runJevTurn>[0]): JevTurnResult {
  if (!input.hasResults || input.book.shownCount(input.userJid) === 0) {
    return { kind: "ask", text: input.hasResults ? "That's everything I saved from the last search." : "I don't have a saved search yet. Name a role or a company." };
  }
  const start = input.book.shownCount(input.userJid);
  input.book.setShown(input.userJid, start + PAGE_SIZE);
  return { kind: "page", start, count: PAGE_SIZE };
}

function ask(missing: JevOutcome["missing"]): JevTurnResult {
  const question = clarificationFor(missing);
  return {
    kind: "ask",
    text: question.text,
    ...(question.options ? { prompt: clarificationPrompt(question.options) } : {}),
  };
}

/** Free-text search plans go to Jev. Offers, greetings, job links, and intake stay on the local path. */
export function jevOwnsPlan(kind: TurnPlan["kind"], offer: boolean): boolean {
  if (offer) return false;
  switch (kind) {
    case "search":
    case "ask":
    case "menu":
    case "understand":
      return true;
    case "keep":
    case "intake":
    case "job_link":
    case "check_post":
    case "blank":
    case "greet":
    case "moment":
    case "still_searching":
      return false;
    default:
      return assertNever(kind);
  }
}

export function resultLead(pipeline: PipelineResult): string {
  return [loosenLine(pipeline.loosened), pipeline.partial ? "Still checking a few sources." : ""].filter(Boolean).join("\n");
}
