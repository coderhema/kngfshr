import { assertNever } from "../assert-never.js";
import { isVagueOpportunityAsk } from "../chat/intent.js";
import type { StudentLanguage } from "../chat/language.js";
import { clarifyOpportunity, type MissChoice } from "../messages.js";
import { countryName } from "../opportunities/places.js";
import { knownEducation } from "../opportunities/student.js";
import type { EducationLevel, OpportunityType, TrainingProgramme } from "../opportunities/types.js";
import { isRolePhrase, namedCompany, parseSearchText, roleShapedCompany, searchFromSlots } from "./constraints.js";
import { wantsYcBlob } from "./yc.js";
import { mergeModelSlots, type ModelSlots } from "./slot-model.js";
import { storedPay, type PayAsk } from "./pay.js";
import { storedPostedWindow, type PostedWindow } from "./posted-window.js";
import { knownIndustry, type Industry } from "./employers.js";
import { extractSlots, stageType, storedStage, storedWorkplace, type Stage, type Workplace } from "./slots.js";

/** A remembered search older than this does not carry into a new role or company. */
export const SESSION_GAP_MS = 45 * 60_000;

/** Filters remembered for one student across turns. An open slot is not a keyword. */
export interface SearchDraft {
  company: string;
  role: string;
  level: EducationLevel | null;
  location: string;
  remote: boolean;
  type: OpportunityType | null;
  country: string | null;
  programme: TrainingProgramme | null;
  stage: Stage | null;
  workplace: Workplace | null;
  pay: PayAsk | null;
  /** "today" or "last 3 days" from the message that started this search. */
  posted?: PostedWindow | null;
  industry: Industry | "";
  /** Set from the raw message before YC and startup are stripped out of the role. */
  startupOnly: boolean;
  roleOpen: boolean;
  locationOpen: boolean;
  asked: boolean;
  pending: "function" | "place" | "role" | null;
  /** The wider search the last miss offered. A bare "yes" takes the first entry in `offers`. */
  offer: MissChoice | null;
  /** Every choice the last miss showed, first one first. */
  offers: MissChoice[];
  /** Set when the chosen offer is a note, not another search. */
  hold: string;
  updatedAt: number;
}

export type SearchTurn =
  | { action: "search"; draft: SearchDraft }
  | { action: "ask"; draft: SearchDraft; text: string }
  | { action: "menu"; draft: SearchDraft; text: string }
  | { action: "pass" };

/** Shown when they want a function picked. The first option is the one "1" selects. */
export const FUNCTION_OPTIONS: readonly { role: string; label: string }[] = [
  { role: "data analytics", label: "Data analytics" },
  { role: "engineering", label: "Engineering" },
  { role: "operations", label: "Operations" },
];

export function emptyDraft(now: number): SearchDraft {
  return {
    company: "",
    role: "",
    level: null,
    location: "",
    remote: false,
    type: null,
    country: null,
    programme: null,
    stage: null,
    workplace: null,
    pay: null,
    posted: null,
    industry: "",
    startupOnly: false,
    roleOpen: false,
    locationOpen: false,
    asked: false,
    pending: null,
    offer: null,
    offers: [],
    hold: "",
    updatedAt: now,
  };
}

/** What the student already told us: their profile and last search. Used instead of asking again. */
export interface SavedPreferences {
  role: string;
  location: string;
  country: string | null;
  remote: boolean;
  type: OpportunityType | null;
  level: EducationLevel | null;
}

export function hasSavedPreferences(saved: SavedPreferences | null | undefined): saved is SavedPreferences {
  return Boolean(saved && (isRolePhrase(saved.role) || saved.location.trim() || saved.country || saved.remote));
}

/**
 * Fill only the slots this search left empty. Anything the student said now, or waived ("anywhere",
 * "any role"), wins. A named company, programme, or industry keeps its own role scope.
 */
export function fillFromSaved(draft: SearchDraft, saved: SavedPreferences | null | undefined): boolean {
  if (!hasSavedPreferences(saved)) return false;
  let filled = false;
  const scoped = namedCompany(draft.company) || Boolean(draft.programme) || Boolean(draft.industry);
  if (!draft.role && !draft.roleOpen && !scoped && isRolePhrase(saved.role)) {
    draft.role = saved.role.trim();
    filled = true;
  }
  // A saved city, country, or remote choice is not a hard filter here: the search scopes to their country
  // first and ranks their city (or remote) at the top, so a quiet city never leaves them with nothing.
  if (!draft.type && !draft.stage && saved.type) {
    draft.type = saved.type;
    filled = true;
  }
  if (!draft.level && saved.level) draft.level = saved.level;
  return filled;
}

const MORE_OF_THE_SAME = /\b(?:new|more|again|other|another|latest|fresh|recent)\b/i;

const YES = new Set([
  "yes",
  "yes please",
  "yeah",
  "yea",
  "yep",
  "yup",
  "sure",
  "ok",
  "okay",
  "ok sure",
  "go ahead",
  "do it",
  "please",
  "yes pls",
  "yes plz",
  "yup pls",
  "ok pls",
  "sure thing",
]);

/** A bare yes to the last miss's offer. */
export function acceptsOffer(text: string): boolean {
  const folded = text
    .trim()
    .toLowerCase()
    .replace(/^!+/, "")
    .replace(/[.!?,👍🙏]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return YES.has(folded);
}

/** The choice this reply accepts, or null when it is a new search. "yes" takes the first offer. */
export function pickOffer(prior: SearchDraft | null, text: string): MissChoice | null {
  if (!prior) return null;
  const offers = prior.offers.length > 0 ? prior.offers : prior.offer ? [prior.offer] : [];
  if (offers.length === 0) return null;
  const folded = foldOffer(text);
  if (!folded || folded.length > 80) return null;
  if (offers.includes("remote") && /^(?:yes |ok |okay |sure )?(?:try )?remote$/.test(folded)) return "remote";
  for (const id of offers) {
    if (folded === offerPhrase(id)) return id;
  }
  if (offers.includes("worldwide") && /(?:other countries|worldwide)$/.test(folded)) return "worldwide";
  if (!acceptsOffer(text)) return null;
  return offers[0] ?? null;
}

/** The remembered search widened the way the miss offered, or null when nothing was offered. */
export function takeOffer(prior: SearchDraft | null, now: number): SearchDraft | null {
  if (!prior?.offer) return null;
  return applyOffer(prior, prior.offer, now);
}

/** Apply one offered next step. Watch leaves a note and does not search again. */
export function applyOffer(prior: SearchDraft | null, choice: MissChoice, now: number): SearchDraft | null {
  if (!prior) return null;
  const draft = cloneDraft(prior, now);
  switch (choice) {
    case "remote":
      draft.remote = true;
      draft.location = "remote";
      draft.country = null;
      draft.locationOpen = false;
      draft.hold = "";
      break;
    case "sector":
      draft.company = "";
      draft.industry = "finance and tech";
      draft.role = "";
      draft.roleOpen = true;
      draft.hold = "";
      break;
    case "worldwide":
      draft.location = "";
      draft.country = null;
      draft.remote = false;
      draft.locationOpen = true;
      draft.hold = "";
      break;
    case "watch":
      draft.hold = "I'll watch for new ones and message you here when a match is open.";
      break;
    default:
      return assertNever(choice);
  }
  draft.offer = null;
  draft.offers = [];
  draft.pending = null;
  draft.asked = true;
  return draft;
}

function offerPhrase(id: MissChoice): string {
  switch (id) {
    case "remote":
      return "remote";
    case "sector":
      return "other uk finance and tech firms";
    case "worldwide":
      return "worldwide";
    case "watch":
      return "watch for new ones";
    default:
      return assertNever(id);
  }
}

function foldOffer(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/^!+/, "")
    .replace(/[.!?,👍🙏]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function applyJobsCommand(
  prior: SearchDraft | null,
  command: {
    role: string;
    location: string;
    opportunityType: OpportunityType | null;
    country: string | null;
    level: EducationLevel | null;
    remoteOnly: boolean;
    company: string;
    programme: TrainingProgramme | null;
    roleWaived: boolean;
    locationWaived: boolean;
    stage?: Stage | null;
    stageWaived?: boolean;
    workplace?: Workplace | null;
    pay?: PayAsk | null;
    posted?: PostedWindow | null;
  },
  now: number,
): SearchDraft {
  const draft = cloneDraft(prior, now);
  draft.offer = null;
  draft.offers = [];
  draft.hold = "";
  if (roleShapedCompany(draft.company)) draft.company = "";
  if (command.company && namedCompany(command.company)) {
    draft.company = command.company;
    draft.industry = "";
  }
  else if (startsOver({ role: command.role, type: command.opportunityType, location: command.location }, draft)) {
    draft.company = "";
  }
  if (command.roleWaived) {
    draft.role = "";
    draft.roleOpen = true;
  } else if (command.role && isRolePhrase(command.role)) {
    draft.role = command.role;
    draft.roleOpen = false;
  }
  if (command.locationWaived) {
    draft.location = "";
    draft.country = null;
    draft.remote = false;
    draft.locationOpen = true;
  } else if (command.remoteOnly) {
    draft.remote = true;
    draft.location = command.location || "remote";
    draft.country = null;
    draft.locationOpen = false;
  } else if (command.location) {
    draft.location = command.location;
    draft.country = command.country;
    draft.remote = false;
    draft.locationOpen = false;
  }
  if (!draft.locationOpen && command.country) draft.country = command.country;
  mergeStage(draft, command.opportunityType, command.stage ?? null, command.stageWaived === true);
  mergeExtras(draft, command.workplace ?? null, command.pay ?? null);
  draft.posted = command.posted ?? null;
  if (command.level) draft.level = command.level;
  if (command.programme) draft.programme = command.programme;
  draft.pending = null;
  if (draftIsSpecific(draft)) draft.asked = true;
  return draft;
}

export function commandFromDraft(draft: SearchDraft): {
  role: string;
  location: string;
  opportunityType: OpportunityType | null;
  country: string | null;
  level: EducationLevel | null;
  remoteOnly: boolean;
  company: string;
  programme: TrainingProgramme | null;
  roleWaived: boolean;
  locationWaived: boolean;
  stage: Stage | null;
  workplace: Workplace | null;
  pay: PayAsk | null;
  posted: PostedWindow | null;
  industry: Industry | "";
  startupOnly: boolean;
} {
  return {
    role: draft.roleOpen ? "" : draft.role,
    location: draft.locationOpen ? "" : draft.location,
    opportunityType: draft.type,
    country: draft.locationOpen ? null : draft.country,
    level: draft.level,
    remoteOnly: draft.locationOpen ? false : draft.remote,
    company: roleShapedCompany(draft.company) ? "" : draft.company,
    programme: draft.programme,
    roleWaived: draft.roleOpen,
    locationWaived: draft.locationOpen,
    stage: draft.stage,
    workplace: draft.locationOpen && draft.workplace === "remote" ? null : draft.workplace,
    pay: draft.pay,
    posted: draft.posted ?? null,
    industry: draft.industry,
    startupOnly: draft.startupOnly,
  };
}

function functionMenuText(company: string): string {
  const name = company.trim() || "this company";
  return `Which ${name} function?`;
}

/**
 * Merge one utterance into the remembered search.
 * A wildcard searches now. A question is asked at most once, and only when nothing is usable.
 */
export function advanceSearch(
  text: string,
  prior: SearchDraft | null,
  now: number,
  language: StudentLanguage = "en",
  modelSlots: ModelSlots | null = null,
  saved: SavedPreferences | null = null,
): SearchTurn {
  const draft = cloneDraft(prior, now);
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed) return { action: "pass" };

  if (exactPhrase(trimmed, "new search")) {
    const fresh = emptyDraft(now);
    fresh.asked = true;
    fresh.pending = "role";
    return { action: "ask", draft: fresh, text: clarifyOpportunity(language) };
  }
  if (exactPhrase(trimmed, "more like this")) {
    if (prior && draftIsSpecific(draft)) {
      draft.offer = null;
      return searchNow(draft);
    }
    draft.asked = true;
    draft.pending = "role";
    return { action: "ask", draft, text: clarifyOpportunity(language) };
  }

  const picked = functionPick(trimmed, draft);
  if (picked) return picked;
  if (wantsFunctionMenu(trimmed)) {
    if (namedCompany(draft.company) && !isRolePhrase(draft.role)) {
      draft.role = "";
      draft.roleOpen = true;
      draft.pending = "function";
      draft.asked = true;
      return { action: "menu", draft, text: functionMenuText(draft.company) };
    }
    return { action: "pass" };
  }

  const prepared = prepareUtterance(trimmed);
  const widened = widenPhrase(prepared, draft.pending);
  const parsed = modelSlots ? searchFromSlots(mergeModelSlots(extractSlots(widened.text), modelSlots)) : parseSearchText(widened.text);
  const roleWaived = widened.role || parsed.roleWaived;
  const locationWaived = widened.place || parsed.locationWaived;
  const wildcard = roleWaived || locationWaived;
  const signal = looksLikeSearch(parsed, roleWaived, locationWaived) || (hasContext(prior) && refinesSearch(parsed));
  if (isVagueOpportunityAsk(trimmed) && !wildcard && !signal) {
    if (prior && draftIsSpecific(draft) && MORE_OF_THE_SAME.test(trimmed)) {
      // "look for new jobs" reruns the remembered search, with the type they just named.
      if (parsed.type) draft.type = parsed.type;
      if (parsed.posted) draft.posted = parsed.posted;
      draft.offer = null;
      return searchNow(draft);
    }
    if (!draftIsSpecific(draft) && hasSavedPreferences(saved)) {
      // They told us before. Search with that instead of asking again.
      if (parsed.type) draft.type = parsed.type;
      draft.posted = parsed.posted ?? null;
      fillFromSaved(draft, saved);
      if (!draftIsBlank(draft)) {
        draft.offer = null;
        draft.asked = true;
        return searchNow(draft);
      }
    }
    if (prior?.pending === "role") {
      // They were just asked. A second vague answer searches what is known instead of asking again.
      if (parsed.type) draft.type = parsed.type;
      draft.offer = null;
      return searchNow(draft);
    }
    draft.asked = true;
    draft.pending = "role";
    return { action: "ask", draft, text: clarifyOpportunity(language) };
  }
  if (!signal && !wildcard) return { action: "pass" };

  const namesSearch = (parsed.role && isRolePhrase(parsed.role)) || namedCompany(parsed.company);
  const base = prior && namesSearch && now - prior.updatedAt > SESSION_GAP_MS ? emptyDraft(now) : draft;
  mergeParsed(base, parsed, roleWaived, locationWaived);
  // A date window belongs to the search it was said with. A new search without one drops it;
  // an answer to our own question or a refinement keeps it.
  if (parsed.posted) base.posted = parsed.posted;
  else if (namesSearch && !prior?.pending) base.posted = null;
  if (wantsYcBlob(trimmed)) base.startupOnly = true;
  else if (namesSearch || !prior) base.startupOnly = false;

  if (!draftIsSpecific(base)) fillFromSaved(base, saved);
  if (wildcard || draftIsSpecific(base)) return searchNow(base);
  if (hasSavedPreferences(saved) && !draftIsBlank(base)) return searchNow(base);
  if (!base.asked) {
    base.asked = true;
    base.pending = "role";
    return { action: "ask", draft: base, text: clarifyOpportunity(language) };
  }
  return searchNow(base);
}

/** Newer slots override older ones. A slot this message did not name keeps its remembered value. */
function mergeParsed(draft: SearchDraft, parsed: ReturnType<typeof parseSearchText>, roleWaived: boolean, locationWaived: boolean): void {
  draft.offer = null;
  draft.offers = [];
  draft.hold = "";
  if (roleShapedCompany(draft.company)) draft.company = "";
  if (parsed.industry) {
    draft.industry = parsed.industry;
    if (!parsed.company) draft.company = "";
  }
  if (parsed.company && namedCompany(parsed.company)) {
    draft.company = parsed.company;
    draft.industry = "";
  } else if (startsOver(parsed, draft)) draft.company = "";
  mergeStage(draft, parsed.type, parsed.stage, parsed.stageWaived);
  mergeExtras(draft, parsed.workplace, parsed.pay);
  if (parsed.level) draft.level = parsed.level;
  if (parsed.programme) draft.programme = parsed.programme;
  if (roleWaived) {
    draft.role = "";
    draft.roleOpen = true;
    draft.pending = null;
  } else if (parsed.role && isRolePhrase(parsed.role)) {
    draft.role = parsed.role;
    draft.roleOpen = false;
    draft.pending = null;
  }
  if (locationWaived) {
    draft.location = "";
    draft.country = null;
    draft.remote = false;
    draft.locationOpen = true;
  } else if (parsed.remoteOnly) {
    draft.remote = true;
    draft.location = parsed.location || "remote";
    draft.country = null;
    draft.locationOpen = false;
  } else if (parsed.location) {
    draft.location = parsed.location;
    draft.country = parsed.country;
    draft.remote = false;
    draft.locationOpen = false;
  }
}

/** "both" clears the stage. A named stage replaces the old one, and its type follows. */
function mergeStage(draft: SearchDraft, type: OpportunityType | null, stage: Stage | null, waived: boolean): void {
  if (waived) {
    draft.type = null;
    draft.stage = null;
    return;
  }
  if (stage) {
    draft.stage = stage;
    draft.type = stageType(stage);
    return;
  }
  if (type) {
    draft.type = type;
    draft.stage = null;
  }
}

function mergeExtras(draft: SearchDraft, workplace: Workplace | null, pay: PayAsk | null): void {
  if (workplace) {
    draft.workplace = workplace;
    if (workplace !== "remote" && draft.remote) {
      draft.remote = false;
      if (draft.location === "remote") draft.location = "";
    }
  }
  if (pay) draft.pay = pay;
}

export function rememberQuery(
  draft: SearchDraft,
  query: {
    role: string;
    location: string;
    type: OpportunityType | null;
    country: string | null;
    level: EducationLevel | null;
    remoteOnly: boolean;
    company: string;
    programme: TrainingProgramme | null;
    industry?: string;
    startupOnly?: boolean;
  },
): SearchDraft {
  const next = cloneDraft(draft, draft.updatedAt);
  next.company = query.company;
  const industry = knownIndustry(query.industry ?? "");
  if (namedCompany(query.company)) next.industry = "";
  else if (industry) next.industry = industry;
  next.role = next.roleOpen ? "" : query.role;
  next.location = next.locationOpen ? "" : query.location;
  next.remote = next.locationOpen ? false : query.remoteOnly;
  next.type = query.type;
  next.country = next.locationOpen ? null : query.country;
  next.level = query.level;
  next.programme = query.programme;
  next.startupOnly = query.startupOnly === true;
  if (!next.locationOpen && (query.location || query.remoteOnly || query.country)) next.locationOpen = false;
  return next;
}

function draftIsBlank(draft: SearchDraft): boolean {
  const command = commandFromDraft(draft);
  return queryIsBlank({ ...command, type: command.opportunityType });
}

export function queryIsBlank(query: {
  role: string;
  location: string;
  type: OpportunityType | null;
  country: string | null;
  level: EducationLevel | null;
  remoteOnly: boolean;
  company: string;
  programme: TrainingProgramme | null;
  industry?: string;
  startupOnly?: boolean;
  posted?: PostedWindow | null;
}): boolean {
  if (query.startupOnly) return false;
  // "What's new today?" is a search on its own: everything posted in that window.
  if (query.posted) return false;
  return (
    !query.role.trim() &&
    !query.location.trim() &&
    !query.type &&
    !query.country &&
    !query.level &&
    !query.remoteOnly &&
    !query.company.trim() &&
    !query.programme &&
    !query.industry?.trim()
  );
}

export function parseStoredDraft(payload: string, updatedAt: number): SearchDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as Partial<SearchDraft>;
  const draft = emptyDraft(updatedAt);
  const company = stringField(row.company);
  draft.company = namedCompany(company) ? company : "";
  draft.offer = offerField(row.offer);
  draft.offers = offerList(row.offers, draft.offer);
  draft.industry = industryField(row.industry);
  draft.hold = "";
  draft.role = stringField(row.role);
  draft.startupOnly = row.startupOnly === true;
  draft.location = stringField(row.location);
  draft.country = stringField(row.country) || null;
  draft.remote = row.remote === true;
  draft.roleOpen = row.roleOpen === true;
  draft.locationOpen = row.locationOpen === true;
  draft.asked = row.asked === true;
  draft.level = educationField(row.level);
  draft.type = typeField(row.type);
  draft.programme = programmeField(row.programme);
  draft.stage = storedStage(row.stage);
  draft.workplace = storedWorkplace(row.workplace);
  draft.pay = storedPay(row.pay);
  draft.posted = storedPostedWindow(row.posted);
  draft.pending = pendingField(row.pending);
  draft.updatedAt = updatedAt;
  return draft;
}

function searchNow(draft: SearchDraft): SearchTurn {
  draft.pending = null;
  draft.asked = true;
  return { action: "search", draft };
}

function exactPhrase(text: string, phrase: string): boolean {
  return text.trim().toLowerCase().replace(/[.!?]+$/g, "") === phrase;
}

function functionPick(text: string, draft: SearchDraft): SearchTurn | null {
  if (draft.pending !== "function") return null;
  const folded = text.trim().toLowerCase().replace(/[.!?]+$/g, "");
  const number = /^#?\s*(\d{1,4})[.)]?$/.exec(folded);
  if (number?.[1]) {
    const option = FUNCTION_OPTIONS[Number(number[1]) - 1];
    if (!option) return { action: "menu", draft, text: functionMenuText(draft.company) };
    return chooseFunction(draft, option.role);
  }
  const named = FUNCTION_OPTIONS.find((option) => option.role === folded || option.label.toLowerCase() === folded);
  if (!named) return null;
  return chooseFunction(draft, named.role);
}

function chooseFunction(draft: SearchDraft, role: string): SearchTurn {
  draft.role = role;
  draft.roleOpen = false;
  draft.pending = null;
  draft.asked = true;
  return { action: "search", draft };
}

function cloneDraft(prior: SearchDraft | null, now: number): SearchDraft {
  if (!prior) return emptyDraft(now);
  return { ...prior, updatedAt: now };
}

function prepareUtterance(text: string): string {
  return text.replace(/^(?:please\s+)?(?:search|find|look(?:\s+for)?|show(?:\s+me)?|get(?:\s+me)?)\s+/i, "").trim();
}

function widenPhrase(text: string, pending: SearchDraft["pending"]): { text: string; role: boolean; place: boolean } {
  if (/^(?:please\s+)?(?:just\s+)?(?:pick|choose|select)\s+all(?:\s+(?:that|which)\s+match(?:es)?)?$/i.test(text)) {
    return { text: "any role", role: true, place: false };
  }
  if (/^(?:please\s+)?all\s+(?:that|which)\s+match(?:es)?$/i.test(text)) {
    return { text: "any role", role: true, place: false };
  }
  if (/^(?:please\s+)?(?:anywhere|everywhere|worldwide)$/i.test(text)) {
    return { text: "all locations", role: false, place: true };
  }
  if (/^(?:please\s+)?all$/i.test(text)) {
    if (pending === "place") return { text: "all locations", role: false, place: true };
    return { text: "any role", role: true, place: false };
  }
  if (/^(?:please\s+)?any$/i.test(text)) {
    if (pending === "place") return { text: "all locations", role: false, place: true };
    return { text: "any role", role: true, place: false };
  }
  return { text, role: false, place: false };
}

function wantsFunctionMenu(text: string): boolean {
  const folded = text.trim().toLowerCase().replace(/[.!?]+$/g, "");
  switch (folded) {
    case "okay do that":
    case "ok do that":
    case "do that":
    case "pick one":
    case "choose one":
    case "which function":
    case "pick a function":
    case "choose a function":
    case "what function":
    case "what functions":
      return true;
    default:
      return false;
  }
}

function looksLikeSearch(
  parsed: ReturnType<typeof parseSearchText>,
  roleWaived: boolean,
  locationWaived: boolean,
): boolean {
  if (roleWaived || locationWaived) return true;
  if (parsed.company && namedCompany(parsed.company)) return true;
  if (parsed.industry) return true;
  if (parsed.role && isRolePhrase(parsed.role)) return true;
  if (parsed.location || parsed.programme || parsed.remoteOnly || parsed.level) return true;
  return false;
}

/** With a remembered search, "internship", "both", "hybrid", or "£40k" alone refines it. */
function refinesSearch(parsed: ReturnType<typeof parseSearchText>): boolean {
  return Boolean(parsed.type || parsed.stage || parsed.stageWaived || parsed.workplace || parsed.pay || parsed.posted);
}

/** A new role with a type or a place, and no employer, is a new search. The old employer goes. */
function startsOver(parsed: { role: string; type: OpportunityType | null; location: string }, draft: SearchDraft): boolean {
  if (!draft.company || !isRolePhrase(parsed.role)) return false;
  if (!parsed.type && !parsed.location) return false;
  return parsed.role.trim().toLowerCase() !== draft.role.trim().toLowerCase();
}

function hasContext(draft: SearchDraft | null): boolean {
  if (!draft) return false;
  return Boolean(
    draft.company ||
      draft.industry ||
      draft.role ||
      draft.location ||
      draft.type ||
      draft.programme ||
      draft.level ||
      draft.remote ||
      draft.asked ||
      draft.pending ||
      draft.roleOpen ||
      draft.locationOpen,
  );
}

/** Enough slots to search without asking: a programme, a role, a company, or a place with a type or role. */
export function draftIsSpecific(draft: SearchDraft): boolean {
  if (draft.programme) return true;
  if (!draft.roleOpen && isRolePhrase(draft.role)) return true;
  if (namedCompany(draft.company)) return true;
  const place = draft.locationOpen ? "" : draft.location;
  const remote = draft.locationOpen ? false : draft.remote;
  if (draft.industry && (place || remote || draft.type)) return true;
  if (place && (draft.type || (!draft.roleOpen && draft.role))) return true;
  if (remote && draft.type) return true;
  return false;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function educationField(value: unknown): EducationLevel | null {
  return typeof value === "string" ? knownEducation(value) : null;
}

function offerField(value: unknown): MissChoice | null {
  switch (value) {
    case "remote":
    case "sector":
    case "worldwide":
    case "watch":
      return value;
    default:
      return null;
  }
}

function offerList(value: unknown, first: MissChoice | null): MissChoice[] {
  if (!Array.isArray(value)) return first ? [first] : [];
  const offers: MissChoice[] = [];
  for (const item of value) {
    const choice = offerField(item);
    if (choice && !offers.includes(choice)) offers.push(choice);
  }
  if (offers.length === 0 && first) return [first];
  return offers;
}

function industryField(value: unknown): Industry | "" {
  return typeof value === "string" ? (knownIndustry(value) ?? "") : "";
}

function typeField(value: unknown): OpportunityType | null {
  switch (value) {
    case "job":
    case "internship":
    case "opportunity":
      return value;
    default:
      return null;
  }
}

function programmeField(value: unknown): TrainingProgramme | null {
  switch (value) {
    case "nysc":
    case "siwes":
    case "it":
      return value;
    default:
      return null;
  }
}

function pendingField(value: unknown): SearchDraft["pending"] {
  switch (value) {
    case "function":
    case "place":
    case "role":
      return value;
    default:
      return null;
  }
}
