import { assertNever } from "./assert-never.js";
import type { StudentLanguage } from "./chat/language.js";
import type { CvFields } from "./cv/extract.js";
import type { CvDelivery } from "./cv/files.js";
import { countryName, countryQueryCode, isRemoteWord } from "./opportunities/places.js";
import { payLabel } from "./jobs/pay.js";
import { stageLabel } from "./jobs/slots.js";
import type { CatalogListing, OpportunityQuery, RemoteMode } from "./opportunities/types.js";
import { sanitizeIdentity } from "./commands/profile.js";
import { levelLabel } from "./profile/edit.js";
import { educationLabel, remotePreferenceLabel, workAuthLabel } from "./opportunities/student.js";
import { cleanApplyUrl, takeOpening } from "./jobs/search.js";
import { timeInfo } from "./jobs/time-info.js";
import { applyWallFor } from "./jobs/apply-wall.js";
import type { ApplicationRecord, ApplicationStatus, Listing, ListingDraft, Profile } from "./types.js";

export function helpText(audience: "group" | "dm", prefix: string): string {
  const commands = [
    `*Commands* (mention me in a group, or send them here)`,
    `- ${prefix}help`,
    `- ${prefix}jobs nurse in Lagos`,
    `- ${prefix}filters country:ng level:bsc remote`,
    `- ${prefix}results`,
    `- ${prefix}apply 1`,
    `- ${prefix}submit`,
    `- ${prefix}cancel`,
    `- ${prefix}status`,
    `- ${prefix}polls off`,
    `- ${prefix}reminders`,
    `- ${prefix}reminders off`,
    `- ${prefix}outreach`,
  ];
  if (audience === "group") {
    return [
      "kngfshr finds jobs, internships, and student programmes worldwide. A place you name is required.",
      "",
      ...commands,
      "",
      "Send a job link and I'll open the form. Profile, CV, and submit stay in a private chat.",
      "Reply with the number next to a menu. A poll is the same choice, and everyone in the group can see that vote.",
    ].join("\n");
  }
  return [
    "kngfshr finds openings worldwide. Paste a job link and I'll open the form, ask only for what's missing, and submit after you say yes.",
    "",
    ...commands,
    `- ${prefix}profile`,
    `- ${prefix}cv`,
    `- ${prefix}check then paste a post`,
    `- ${prefix}delete`,
    `- ${prefix}updates off`,
    `- ${prefix}join https://chat.whatsapp.com/...`,
    "",
    "Send a PDF or DOCX CV here, with your name as the caption.",
    `${prefix}profile name: Ada Lovelace | email: ada@university.edu | phone: +2348012345678 | school: Unilag | course: nursing | level: bsc | graduation: 2026 | location: Lagos`,
    "",
    "Nothing is submitted until you reply yes.",
  ].join("\n");
}

export function filtersText(
  filters: { type: string | null; country: string; level: string | null; location: string; remote: boolean } | null,
  prefix: string,
): string {
  if (!filters || (!filters.type && !filters.country && !filters.level && !filters.location && !filters.remote)) {
    return `No filters saved.\nExample: ${prefix}filters type:internship country:ng level:bsc remote`;
  }
  return [
    "*Saved filters*",
    `- type: ${filters.type ?? "any"}`,
    `- country: ${filters.country || "any"}`,
    `- level: ${filters.level ?? "any"}`,
    `- location: ${filters.location || "any"}`,
    `- remote: ${filters.remote ? "yes" : "no"}`,
    "",
    `Change them with ${prefix}filters country:uk`,
  ].join("\n");
}

export function jobsUsage(prefix: string): string {
  return [
    "Tell me a role, or filter the list.",
    `Example: ${prefix}jobs software engineer in Lagos`,
    `Example: ${prefix}jobs type:internship country:ng level:bsc`,
    "Filters: type (job, internship, opportunity), country, level (high school, diploma, associate, ond, hnd, bachelor's, master's, bootcamp, fresh), and remote.",
  ].join("\n");
}

export function profileInstructions(prefix: string): string {
  return [
    "Send your profile in this private chat:",
    "",
    `${prefix}profile name: Your Name | email: you@university.edu | phone: +2348012345678 | cv: https://link-to-your-cv | skills: python, writing`,
    "",
    "Or send a PDF or DOCX in this chat with your name as the caption. I read it, store the file privately, and ask you to correct anything missing.",
    "I need a name, email, phone, skills, and either that file or a CV link before I can apply.",
    "Optional, and used only to rank openings: level (high school, diploma, associate, ond, hnd, bachelor's, master's, bootcamp, fresh), year (1–6), field, country, nationality, auth (authorised or sponsorship), remote (yes, no, or either).",
    "Tell me your country if you want. If you leave it blank, I use the country on your phone number only to rank matches and to reset the daily limit. It is never a search filter.",
    "Until you set a level, I assume a bachelor's student.",
  ].join("\n");
}

export function profileSaved(profile: Profile, prefix: string): string {
  return ["Saved your profile.", ...profileLines(profile), "", `Search with ${prefix}jobs <role> in <location>, then ${prefix}apply <number>.`].join("\n");
}

export function profileSummary(profile: Profile, facts: ReadonlyArray<{ label: string; value: string }> = []): string {
  const lines = ["Your saved profile:", ...profileLines(profile)];
  if (facts.length > 0) lines.push("", "Other answers I reuse on forms:", ...facts.slice(0, 15).map((fact) => bullet(`${fact.label}: ${fact.value}`)));
  lines.push("", PROFILE_EDIT_HINT);
  return lines.join("\n");
}

export const PROFILE_EDIT_HINT =
  'To change something, reply like *update city Abuja* or just tell me ("I prefer remote"). *forget pay* removes a field.';

/** About ten openings per WhatsApp message, and short enough that clip() does not cut a URL. */
export const LISTINGS_PER_MESSAGE = 10;
/** WhatsApp shows one link preview per message, so only the top results get their own card. */
export const PREVIEW_CARD_LIMIT = 5;
const LISTING_PAGE_CHARS = 3200;
export const APPLY_BY_NUMBER = "Reply with a number to apply";

export function listingPlace(listing: Pick<CatalogListing, "city" | "country" | "remote">): string {
  if (listing.remote === "remote") return "Remote";
  const city = listing.city.trim();
  const country = listing.country ? countryName(listing.country) : "";
  if (city && country && !city.toLowerCase().includes(country.toLowerCase())) return `${city}, ${country}`;
  if (city) return city;
  if (country) return country;
  if (listing.remote === "hybrid") return "Hybrid";
  return "";
}

export function listingDeadline(deadlineAt: number | null): string {
  if (deadlineAt === null || !Number.isFinite(deadlineAt)) return "";
  return new Date(deadlineAt).toISOString().slice(0, 10);
}

export function workplaceLabel(remote: RemoteMode): string {
  switch (remote) {
    case "remote":
      return "remote";
    case "hybrid":
      return "hybrid";
    case "onsite":
      return "on-site";
    case "unknown":
      return "";
    default: {
      const neverMode: never = remote;
      return neverMode;
    }
  }
}

/** Facts copied onto a saved listing so later pages still show the same lines. */
export function listingFacts(listing: CatalogListing): Pick<ListingDraft, "place" | "deadline" | "postedAt" | "commitment" | "workplace" | "summary" | "pay"> {
  return {
    pay: listing.pay ?? "",
    place: listingPlace(listing),
    deadline: listingDeadline(listing.deadlineAt),
    postedAt: listing.postedAt,
    commitment: listing.commitment,
    workplace: workplaceLabel(listing.remote),
    summary: listing.summary,
  };
}

function plain(value: string): string {
  return value.replace(/[*_~`]/g, "").trim();
}

/** Pay as listed, or "Pay not listed". */
export function listingPay(listing: Pick<Listing, "pay">): string {
  return plain(listing.pay ?? "") || "Pay not listed";
}

/**
 * `• *1.* Posted 2 hours ago · Deadline Oct 31 (8 days left)`, then `*Title* — Company, Place`,
 * pay with type and workplace, the summary, and the apply URL.
 */
export function formatListingEntry(listing: Listing, now = Date.now()): string {
  const lines = [`• *${listing.rank}.* ${timeInfo(listing, now)}`, `  ${listingTitleLine(listing)}`, ...listingDetailLines(listing)];
  const url = cleanApplyUrl(listing.url);
  if (url) lines.push(`  ${url}`);
  return lines.join("\n");
}

function listingDetailLines(listing: Listing): string[] {
  const lines: string[] = [];
  const commitment = plain(listing.commitment);
  const facts = [
    listingPay(listing),
    commitment.toLowerCase() === "job" ? "" : commitment,
    plain(listing.workplace),
    applyWallFor(listing.url) ? "🔒 apply on site" : "",
  ].filter(Boolean);
  lines.push(`  ${facts.join(" · ")}`);
  const summary = plain(listing.summary);
  if (summary) lines.push(`  ${summary}`);
  return lines;
}

/** One job from a quoted bullet: title, time facts, pay, summary, and the apply URL. */
export function formatJobDetails(listing: Listing, now = Date.now()): string {
  const lines = [`*${listing.rank}.* ${listingTitleLine(listing)}`, timeInfo(listing, now), listingPay(listing)];
  const body = plain(listing.summary) || plain(listing.snippet);
  if (body) lines.push(body);
  const url = cleanApplyUrl(listing.url);
  if (url) lines.push(url);
  lines.push(`Reply apply ${listing.rank} if you want this one. Nothing is submitted until you confirm.`);
  return lines.join("\n");
}

function listingTitleLine(listing: Listing): string {
  const title = plain(listing.title) || "Untitled";
  const company = plain(listing.siteName) || "the company";
  const place = plain(listing.place);
  const where = [company, place].filter(Boolean).join(", ");
  return `*${title}* — ${where}`;
}

/** Every match, in rank order. The last message ends with the apply instruction. */
export function formatListingMessages(listings: readonly Listing[], now = Date.now()): string[] {
  const pages: string[] = [];
  const seenUrl = new Set<string>();
  const seenTitle = new Set<string>();
  let chunk: string[] = [];
  let chars = 0;
  const flush = (): void => {
    if (chunk.length === 0) return;
    pages.push(chunk.join("\n\n"));
    chunk = [];
    chars = 0;
  };
  for (const listing of listings) {
    const url = cleanApplyUrl(listing.url);
    if (!url) continue;
    const shown = url === listing.url ? listing : { ...listing, url };
    if (!takeOpening(seenUrl, seenTitle, shown.title, shown.siteName, shown.url)) continue;
    const entry = formatListingEntry(shown, now);
    const next = chars + entry.length + (chunk.length > 0 ? 2 : 0);
    if (chunk.length >= LISTINGS_PER_MESSAGE || (chunk.length > 0 && next > LISTING_PAGE_CHARS)) flush();
    chunk.push(entry);
    chars += entry.length + 2;
  }
  flush();
  if (pages.length === 0) return [];
  const last = pages.length - 1;
  const current = pages[last];
  if (current) pages[last] = `${current}\n\n${APPLY_BY_NUMBER}`;
  return pages;
}

/** Short follow-up messages. The URL is first so that message's preview is this job. */
export function previewCards(listings: readonly Listing[], now = Date.now()): Array<{ text: string; url: string }> {
  const cards: Array<{ text: string; url: string }> = [];
  const seenUrl = new Set<string>();
  const seenTitle = new Set<string>();
  for (const listing of listings) {
    const url = cleanApplyUrl(listing.url);
    if (!url) continue;
    const shown = url === listing.url ? listing : { ...listing, url };
    if (!takeOpening(seenUrl, seenTitle, shown.title, shown.siteName, shown.url)) continue;
    if (!/^https?:\/\//i.test(url)) continue;
    const lines = [url, `• *${shown.rank}.* ${timeInfo(shown, now)}`, `  ${listingTitleLine(shown)}`, ...listingDetailLines(shown)];
    cards.push({ url, text: lines.join("\n") });
    if (cards.length >= PREVIEW_CARD_LIMIT) break;
  }
  return cards;
}

/** Pages the app should send. Null when this tool result is not a rendered job list. */
export function renderedListingMessages(toolName: string, raw: string): string[] | null {
  if (toolName !== "search_jobs") return null;
  try {
    const parsed = JSON.parse(raw) as { messages?: unknown };
    if (!Array.isArray(parsed.messages)) return null;
    const pages = parsed.messages.filter((item): item is string => typeof item === "string" && item.includes("http"));
    return pages.length > 0 ? pages : null;
  } catch {
    return null;
  }
}

/** True when search_jobs finished, including a search that matched nothing. */
export function searchToolAnswered(toolName: string, raw: string): boolean {
  if (toolName !== "search_jobs") return false;
  try {
    const parsed = JSON.parse(raw) as { listings?: unknown };
    return Array.isArray(parsed.listings);
  } catch {
    return false;
  }
}

/** The honest miss line from search_jobs, when the tool found nothing to list. */
export function searchMissText(toolName: string, raw: string): string | null {
  if (toolName !== "search_jobs") return null;
  try {
    const parsed = JSON.parse(raw) as { miss?: unknown };
    return typeof parsed.miss === "string" && parsed.miss.trim() ? parsed.miss : null;
  } catch {
    return null;
  }
}

export const SEARCH_FAILED = "The search hit an error on my side, so I have no list yet. Your filters are saved. Send the same message again in a minute.";

/** "Still waiting?" while their search runs. */
export const STILL_SEARCHING = "Still on it. Your list will land in this chat as soon as the search finishes.";

/** Sent when a search passes its budget. The list follows in another message. */
export const SEARCH_SLOW = "Still searching the live sources. I'll send the list here as soon as it's ready.";

export const CATALOG_EMPTY =
  "I have no openings saved yet, and the live job sources returned none. The list refreshes in the background, so try again in a little while.";

export const CATALOG_MISS =
  "I couldn't find an open match for that right now, including the live job sources. Try a broader role, or drop a country or level filter.";

/** Honest empty result. Names what they asked for and offers one wider search. */
export function noMatchMessage(query: OpportunityQuery): string {
  const company = query.company.trim();
  if (company && query.type === "internship" && isUnitedKingdom(query)) {
    return `I couldn't find open ${company} internships in the UK right now. I can look at other UK finance and tech firms, ${company} in other countries, or watch for new ones.`;
  }
  const what = describeAsk(query);
  const place = query.location.trim();
  if (query.remoteOnly || isRemoteWord(place)) {
    return `${couldNotFind(what, " remote")} Want me to try a city instead?`;
  }
  if (place && !countryQueryCode(place)) {
    return `${couldNotFind(what, ` in ${place}`)} Want remote?`;
  }
  if (query.country) {
    return `${couldNotFind(what, ` in ${countryWithArticle(query.country)}`)} Want remote, or another country?`;
  }
  return `${couldNotFind(what, "")} ${widenOffer(query)}`;
}

/** Shown when the phone country was too thin and the list includes the wider pass. */
export const COUNTRY_WIDENED = "I widened this past your country to remote and worldwide.";

/** Shown when the fan-out budget cut a source and the student already has a list. */
export const STILL_CHECKING_SOURCES = "Still checking more sources.";

/** One line of what the search understood: "Software engineer · UK · KPMG · internship · £40k+/year". */
export function filterEcho(query: OpportunityQuery): string {
  const role = query.role.trim();
  const place = query.remoteOnly
    ? "remote"
    : query.location.trim()
      ? query.location.trim()
      : query.country
        ? countryName(query.country)
        : "worldwide";
  const kind = query.programme
    ? query.programme.toUpperCase()
    : query.stage
      ? stageLabel(query.stage)
      : query.type === "internship"
        ? "internship"
        : query.type === "job"
          ? "job"
          : query.type === "opportunity"
            ? "graduate programme"
            : "";
  const workplace = query.workplace && query.workplace !== "remote" ? query.workplace : "";
  const parts = [
    role ? role.charAt(0).toUpperCase() + role.slice(1) : "Any role",
    place,
    query.company.trim(),
    query.industry?.trim() ?? "",
    kind,
    workplace,
    query.pay ? payLabel(query.pay) : "",
  ].filter(Boolean);
  return `Looking for: ${parts.join(" · ")}`;
}

function countryWithArticle(code: string): string {
  const name = countryName(code);
  return ["GB", "US", "AE", "NL"].includes(code) ? `the ${name}` : name;
}

function couldNotFind(what: string, where: string): string {
  return `I couldn't find ${what}${where} open right now. I checked saved listings and the live job sources.`;
}

export type MissChoice = "remote" | "sector" | "worldwide" | "watch";

export interface MissOption {
  id: MissChoice;
  label: string;
  /** Sent when they tap the poll or reply with the number. */
  text: string;
}

/** Choices a miss offers. The first one is what "yes" runs. */
export function missOptions(query: OpportunityQuery): MissOption[] {
  const company = query.company.trim();
  if (company && query.type === "internship" && isUnitedKingdom(query)) {
    return [
      { id: "sector", label: "Other UK finance and tech firms", text: "other uk finance and tech firms" },
      { id: "worldwide", label: `${company} in other countries`, text: "worldwide" },
      { id: "watch", label: "Watch for new ones", text: "watch for new ones" },
    ];
  }
  const place = query.location.trim();
  if (query.remoteOnly || isRemoteWord(place)) return [];
  if ((place && !countryQueryCode(place)) || query.country) {
    return [{ id: "remote", label: "Remote", text: "remote" }];
  }
  return [];
}

/** The wider search noMatchMessage offers, so a bare "yes" can take it. */
export function missOffer(query: OpportunityQuery): MissChoice | null {
  return missOptions(query)[0]?.id ?? null;
}

/** A second identical reply keeps the answer and adds one line, so the chat does not repeat itself. */
export function avoidRepeat(previous: string, next: string): string {
  if (!previous.trim() || foldMessage(previous) !== foldMessage(next)) return next;
  const note = "\nSame as what I just sent. Name a company or a place if you want a different list.";
  if (foldMessage(previous) === foldMessage(`${next}${note}`)) return `${next}\nSend a company and a place.`;
  return `${next}${note}`;
}

function foldMessage(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Offer to open a slot they did not waive. */
function widenOffer(query: OpportunityQuery): string {
  if (query.role.trim()) return "I can widen the role if you want.";
  if (query.company.trim()) return "I can widen it past the company if you want.";
  if (query.type || query.programme) return "I can widen the type if you want.";
  if (query.location.trim() || query.country || query.remoteOnly) return "I can widen the place if you want.";
  return "I can widen the search if you want.";
}

function article(kind: string): string {
  return /^[aeiou]/i.test(kind) ? `an ${kind}` : `a ${kind}`;
}

function describeAsk(query: OpportunityQuery): string {
  const kind = query.programme
    ? query.programme.toUpperCase()
    : query.type === "internship"
      ? "internship"
      : query.type === "opportunity"
        ? "graduate programme"
        : query.type === "job"
          ? "job"
          : "";
  const role = query.role.trim();
  const company = query.company.trim();
  const industry = query.industry?.trim() ?? "";
  if (role && company && kind) return `a ${role} ${kind} at ${company}`;
  if (!role && !company && industry && kind) return `a ${industry} ${kind}`;
  if (!role && !company && industry) return industry;
  if (role && company) return `${role} at ${company}`;
  if (company && kind) return `${kind === "job" ? "a job" : article(kind)} at ${company}`;
  if (company) return company;
  if (role && kind) return `a ${role} ${kind}`;
  if (role) return role;
  if (kind === "internship") return "an internship";
  if (kind === "graduate programme") return "a graduate programme";
  if (kind === "job") return "a job";
  if (kind) return kind;
  return "that";
}

export const RANKING_HINT = "Set your level and field in a private chat and I'll use them next time.";
/** Shown when Fetch could not replace a LinkedIn posting with the employer's own apply page. */
export const LINKEDIN_UNRESOLVED = "I couldn't find the company's own apply page, so the LinkedIn link stays.";
/** Persisted so the ranking hint is shown once per student, not once per search draft. */
export const PROFILE_TIP_NOTE = "profile-tip";

function isUnitedKingdom(query: OpportunityQuery): boolean {
  if (query.country === "GB") return true;
  const place = query.location.trim();
  return countryQueryCode(place) === "GB";
}

function profileLines(profile: Profile): string[] {
  const clean = sanitizeIdentity(profile);
  const lines = [
    bullet(`Name: ${clean.name}`),
    bullet(`Email: ${clean.email}`),
    bullet(phoneLine(clean.phone)),
    bullet(`Skills: ${profile.skills}`),
    bullet(`Education: ${educationLabel(profile.education)}`),
  ];
  if (profile.cvFileName) lines.push(bullet(`CV file: ${profile.cvFileName}`));
  if (profile.cvUrl) lines.push(bullet(`CV link: ${profile.cvUrl}`));
  if (!profile.cvFileName && !profile.cvUrl) lines.push(bullet("CV: not saved"));
  if (profile.experience) lines.push(bullet(`Experience: ${profile.experience.slice(0, 180)}`));
  if (profile.studyYear !== null) lines.push(bullet(`Year: ${profile.studyYear}`));
  if (profile.school) lines.push(bullet(`School: ${profile.school}`));
  if (profile.field) lines.push(bullet(`Course: ${profile.field}`));
  if (profile.graduationYear) lines.push(bullet(`Graduation: ${profile.graduationYear}`));
  if (profile.city) lines.push(bullet(`Location: ${profile.city}`));
  if (profile.linkedin) lines.push(bullet(`LinkedIn: ${profile.linkedin}`));
  if (profile.github) lines.push(bullet(`GitHub: ${profile.github}`));
  if (profile.portfolio) lines.push(bullet(`Portfolio: ${profile.portfolio}`));
  if (profile.links?.trim() && !profile.linkedin && !profile.github && !profile.portfolio) {
    lines.push(bullet(`Links: ${profile.links.replace(/\n/g, ", ")}`));
  }
  lines.push(bullet(`Based in: ${countryName(profile.basedCountry) || "not set"}`));
  lines.push(bullet(`Nationality: ${countryName(profile.nationality) || "not set"}`));
  lines.push(bullet(`Work authorisation: ${workAuthLabel(profile.workAuth)}`));
  lines.push(bullet(`Remote: ${remotePreferenceLabel(profile.wantsRemote)}`));
  if (profile.targetRoles) lines.push(bullet(`Target roles: ${profile.targetRoles}`));
  if (profile.careerLevel) lines.push(bullet(`Level: ${levelLabel(profile.careerLevel)}`));
  if (profile.payExpectation) lines.push(bullet(`Pay expectation: ${profile.payExpectation}`));
  if (profile.availability) lines.push(bullet(`Availability: ${profile.availability}`));
  if (profile.languages) lines.push(bullet(`Languages: ${profile.languages}`));
  return lines;
}

function bullet(text: string): string {
  return `- ${text}`;
}

export function formatPreview(listing: Listing, profile: Profile, delivery: CvDelivery | null): string {
  const clean = sanitizeIdentity(profile);
  return [
    `I'll apply to ${listing.title} (${listing.siteName}).`,
    listing.url,
    "",
    "Details that will be entered:",
    bullet(`Name: ${clean.name}`),
    bullet(`Email: ${clean.email}`),
    bullet(phoneLine(clean.phone)),
    bullet(`Skills: ${profile.skills}`),
    bullet(cvDeliveryLine(profile, delivery).replace(/\n/g, "\n  ")),
    "",
    "Expires in 10 minutes. Nothing is sent until you reply.",
    "",
    "Reply *good* to submit or *cancel*.",
  ].join("\n");
}

export function cvSavedMessage(profile: Profile, prefix: string, replaced: boolean, extracted: CvFields): string {
  const rows = cvRows(profile, extracted);
  const found = rows.filter((row) => row.value);
  const missing = rows.filter((row) => !row.value).map((row) => row.label);
  const lines = [replaced ? "Replaced your CV." : "Saved your CV.", "", "Found:"];
  if (found.length === 0) lines.push("- Nothing I could trust in the file.");
  else lines.push(...found.map((row) => `- ${row.label}: ${row.value}`));
  if (missing.length > 0) lines.push("", `Missing: ${missing.join(", ")}.`);
  lines.push(
    "",
    `Correct anything in this chat. Example: ${prefix}profile phone: +2348012345678 | field: nursing | school: University of Lagos | city: Lagos | graduation: 2026`,
    "",
    "I only submit an application after you reply confirm in this chat.",
  );
  return lines.join("\n");
}

function cvRows(profile: Profile, extracted: CvFields): Array<{ label: string; value: string }> {
  return [
    { label: "Name", value: profile.name.trim() },
    { label: "Email", value: (extracted.email || profile.email).trim() },
    { label: "Phone", value: (extracted.phone || profile.phone).trim() },
    { label: "Location", value: (extracted.city || profile.city || "").trim() },
    { label: "School", value: (extracted.school || profile.school || "").trim() },
    { label: "Course", value: (extracted.field || profile.field).trim() },
    { label: "Level", value: extracted.education ? educationLabel(extracted.education) : "" },
    {
      label: "Graduation year",
      value: extracted.graduationYear ? String(extracted.graduationYear) : profile.graduationYear ? String(profile.graduationYear) : "",
    },
    { label: "Skills", value: (extracted.skills.length > 0 ? extracted.skills.join(", ") : profile.skills).trim() },
    { label: "Experience", value: (extracted.experience || profile.experience).trim().slice(0, 180) },
    {
      label: "Links",
      value: (extracted.links.length > 0 ? extracted.links.join(", ") : (profile.links ?? "").replace(/\n/g, ", ")).trim(),
    },
  ];
}

export function cvUnreadable(prefix: string, replaced: boolean): string {
  return [
    replaced ? "Replaced your CV, but I couldn't read the text in the new file." : "I saved the file, but I couldn't read the text.",
    "Send a text-based PDF, a Word file, or a clearer photo, or fill the missing details yourself.",
    `${prefix}profile name: Your Name | email: you@university.edu | phone: +2348012345678 | skills: python, writing`,
    "",
    "Nothing is submitted until you reply confirm in this chat.",
  ].join("\n");
}

export function cvInstructions(prefix: string): string {
  return `Send a PDF, Word file, or photo in this chat. Put your name in the caption, for example Ada Lovelace, or ${prefix}cv Ada Lovelace. A new file replaces the old one. I keep it out of groups.`;
}

export function askForCv(_job: { title: string; company: string }): string {
  return "📎 Send your CV here (PDF, Word or a photo works). No CV? Just reply *skip* and I'll ask a few quick questions.";
}

export const CV_WRONG_TYPE =
  "I can read a PDF, a Word file, or a JPG or PNG photo. An older .doc file won't open.";
export const CV_TOO_LARGE = "That file is empty or larger than 8 MB. Send a smaller PDF, Word file, or photo.";
export const CV_DOWNLOAD_FAILED = "I couldn't download that file from WhatsApp. Send it again.";
export const CHECK_DM = "check your DM";
export const CV_GROUP = "Send your CV to me in a private chat. I didn't download or save it here.";
export const DELETE_GROUP = "I only delete your data in a private chat.";

export function deleteWarning(prefix: string): string {
  return `This deletes your profile, CV file, searches, and application history from this bot. Reply ${prefix}delete confirm to go ahead.`;
}

export const DATA_DELETED = "Deleted your profile, CV, searches, and applications from this bot.";

export const CHECK_GROUP = "Send that post to me in a private chat. I won't classify it here.";

export function checkNeedsText(prefix: string): string {
  return `Forward a post into this chat, or send the text after ${prefix}check.`;
}

export function checkUnavailable(prefix: string): string {
  return `The decision model is off, so I can't classify that post. Search openings with ${prefix}jobs.`;
}

export function retryMessage(title: string): string {
  return `The form for ${title} didn't go through. I'm trying once more.`;
}

export function handoffMessage(title: string, url: string, summary: string): string {
  return `I stopped the application for ${title} so you can finish it yourself.\n${url}\n${summary}`;
}

/** Live sign-in view. The student signs in with their own email. The bot never sees the password. */
export function signInMessage(title: string, liveUrl: string): string {
  return `*${plain(title) || "This job"}* needs an account. Tap here to sign in or create one (use your own email): ${liveUrl}. I'll notice when you're in and keep filling. Reply *done* if I don't.`;
}

/** One unknown screening question. The next answer continues the same form. */
export function screeningQuestion(title: string, label: string): string {
  return `*${plain(title) || "This job"}* asks: ${label}\nReply with your answer. I'll ask one question at a time.`;
}

/** Sent once, halfway through the sign-in window, if the student has not finished. */
export function signInReminder(title: string): string {
  return `Still waiting for you to sign in to *${plain(title) || "this job"}*. Open the link I sent, sign in or create the account, and I'll continue on that same page. Reply cancel to stop.`;
}

export type GuidedReason = "closed" | "failed" | "blocked" | "linkedin" | "offsite";

/** Direct apply link plus the saved answers, when the live session cannot continue. */
export function guidedApplyMessage(
  title: string,
  url: string,
  profile: Profile,
  extras: Readonly<Record<string, string>> = {},
  cvAttached = false,
  reason: GuidedReason = "closed",
): string {
  const clean = sanitizeIdentity(profile);
  const lines = [
    guidedLead(reason, title),
    url,
    "",
    "Copy these answers:",
    `Name: ${clean.name}`,
    `Email: ${clean.email}`,
    phoneLine(clean.phone),
  ];
  const school = profile.school?.trim() ?? "";
  const course = profile.field.trim();
  const city = profile.city?.trim() ?? "";
  if (school) lines.push(`School: ${school}`);
  if (course) lines.push(`Course: ${course}`);
  if (profile.graduationYear) lines.push(`Graduation year: ${profile.graduationYear}`);
  if (city) lines.push(`Location: ${city}`);
  if (profile.skills.trim()) lines.push(`Skills: ${profile.skills.trim()}`);
  for (const [label, value] of Object.entries(extras)) {
    if (value.trim()) lines.push(`${label}: ${value.trim()}`);
  }
  lines.push("", cvAttached ? "Your CV is attached." : "I don't have a CV file to attach.", "Nothing was submitted.");
  return lines.join("\n");
}

function guidedLead(reason: GuidedReason, title: string): string {
  const name = plain(title) || "this job";
  switch (reason) {
    case "closed":
      return `I closed the sign-in page for *${name}*. Apply here:`;
    case "failed":
      return `I couldn't open a sign-in page for *${name}*. Apply here:`;
    case "blocked":
      return `The sign-in browser was blocked (HTTP 403) before it could open a sign-in page for *${name}*. Apply here:`;
    case "linkedin":
      return `This posting needs a LinkedIn login. Apply here:`;
    case "offsite":
      return `This posting applies on the company's site, and I couldn't open that page. Apply here:`;
    default:
      return assertNever(reason);
  }
}

function phoneLine(phone: string): string {
  const value = phone.trim();
  if (value) return `Phone: ${value}`;
  return "Phone: not set. Reply with your phone number";
}

/** Proof of what was written. The image, when there is one, is sent beside this text. */
export function filledProofText(fields: readonly { label: string; value: string }[], hasImage: boolean): string {
  const lines = fields
    .filter((field) => field.label.trim() && field.value.trim())
    .map((field) => `- ${field.label.trim()}: ${field.value.trim()}`);
  const summary = lines.length > 0 ? `What I filled:\n${lines.join("\n")}` : "No fields were filled.";
  return hasImage ? summary : `${summary}\nI couldn't take a screenshot of the page.`;
}

export function profileFilledLines(profile: Profile): Array<{ label: string; value: string }> {
  const clean = sanitizeIdentity(profile);
  const lines: Array<{ label: string; value: string }> = [];
  if (clean.name.trim()) lines.push({ label: "Name", value: clean.name.trim() });
  if (clean.email.trim()) lines.push({ label: "Email", value: clean.email.trim() });
  if (clean.phone.trim()) lines.push({ label: "Phone", value: clean.phone.trim() });
  if (profile.school?.trim()) lines.push({ label: "School", value: profile.school.trim() });
  if (profile.field.trim()) lines.push({ label: "Course", value: profile.field.trim() });
  if (profile.graduationYear) lines.push({ label: "Graduation", value: String(profile.graduationYear) });
  if (profile.city?.trim()) lines.push({ label: "Location", value: profile.city.trim() });
  if (profile.skills.trim()) lines.push({ label: "Skills", value: profile.skills.trim() });
  return lines;
}

/** The first open answer the form still needs. The next is asked after the reply. */
export function askMissingOne(title: string, labels: readonly string[], opening: boolean): string {
  const name = plain(title) || "this job";
  const first = labels[0] ?? "";
  const lines: string[] = [];
  if (opening) {
    lines.push(
      labels.length > 1
        ? `Before I fill *${name}* I need ${labels.length} answers. I'll ask one at a time.`
        : `Before I fill *${name}* I need one answer.`,
      "",
    );
  }
  lines.push(labels.length > 1 && !opening ? `*${first}* (${labels.length} left)` : `*${first}*`, "Reply with your answer.");
  if (opening && labels.length > 1) lines.push("", "Tip: you can also send several answers at once as a numbered list.");
  return lines.join("\n");
}

/** One WhatsApp message for every required answer the form still needs. */
export function askMissingFields(title: string, labels: readonly string[]): string {
  const name = plain(title) || "this job";
  const example = labels
    .slice(0, 4)
    .map((label) => `${label}: your answer`)
    .join(" | ");
  const numbered = labels.map((label, index) => `${index + 1}. ${label}`);
  if (labels.length === 1) return [`Before I fill *${name}* I still need:`, ...numbered, "", "Reply with your answer."].join("\n");
  return [
    `Before I fill *${name}* I still need:`,
    ...numbered,
    "",
    "Reply in one message with one answer per line, in the same order (a numbered or dash list works too).",
    `Or label them, like: ${example}`,
    "Reply skip for any you want to leave for now.",
  ].join("\n");
}

function cvDeliveryLine(profile: Profile, delivery: CvDelivery | null): string {
  if (!delivery) return "CV: missing";
  switch (delivery.mode) {
    case "upload":
      return `CV file: ${profile.cvFileName || "resume"}\nI will give the browser this private link so it can upload the file. If the form has no file button, it will paste the link instead.\n${delivery.url}`;
    case "link":
      return `CV link: ${delivery.url}`;
    case "local":
      return `CV file: ${profile.cvFileName || "resume"} is saved on this bot. The browser cannot fetch this machine, so it will fill the form without uploading the file. Set CV_PUBLIC_BASE to allow the upload.`;
    default: {
      const neverDelivery: never = delivery;
      return neverDelivery;
    }
  }
}

export function formatStatus(applications: ApplicationRecord[], prefix: string): string {
  if (applications.length === 0) {
    return `You don't have any applications yet. Search with ${prefix}jobs <role> in <location>.`;
  }
  const lines = ["*Your applications*", ""];
  for (const application of applications) {
    const title = plain(application.title) || "Untitled";
    lines.push(`• *${application.id.slice(0, 8)}* — ${statusLabel(application.status)} — ${title}`);
    const url = application.url.trim();
    if (url) lines.push(`  ${url}`);
    if (application.summary) lines.push(`  ${plain(application.summary).slice(0, 220)}`);
    if (application.proofPath) lines.push(`  Proof: ${application.proofPath}`);
    lines.push("");
  }
  return lines.join("\n").trim();
}

export function statusLabel(status: ApplicationStatus): string {
  switch (status) {
    case "awaiting_confirm":
      return "waiting for confirm";
    case "running":
      return "submitting";
    case "submitted":
      return "submitted";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return assertNever(status);
  }
}

export function clip(text: string, max = 3500): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 24)}\n…(message trimmed)`;
}

export const SLOW_DOWN = "Too many messages in a short time. Wait a minute so this WhatsApp number doesn't get flagged.";

export function chatUnavailable(prefix: string): string {
  return `I couldn't get a reply from the chat model just now. Try again in a moment, or send ${prefix}help for the menu.`;
}

/** A greeting. First meetings get a short intro. No listings. */
/** A greeting from a student with a remembered search. `echo` is the filterEcho line. */
export function welcomeBack(language: StudentLanguage, echo: string): string {
  const filters = echo.replace(/^Looking for: /, "");
  switch (language) {
    case "pcm":
      return `I dey. I still get your search: ${filters}. Send new role, place, or company to change am, or say "new jobs" for fresh list.`;
    case "fr":
      return `Salut. Je garde ta recherche : ${filters}. Envoie un autre poste, lieu ou employeur pour la changer, ou dis "new jobs" pour une nouvelle liste.`;
    case "en":
    case "other":
      return `Hey again. I still have your search: ${filters}. Send a new role, place, or company to change it, or say "new jobs" for a fresh list.`;
    default:
      return assertNever(language);
  }
}

export function greetingText(language: StudentLanguage, firstMeeting: boolean): string {
  switch (language) {
    case "pcm":
      return firstMeeting
        ? "I dey. I'm kngfshr. I help students find a job or internship and apply when you're ready. Which role, which city, and is it an internship or a job?"
        : "I dey. Which role and city, and internship or job?";
    case "fr":
      return firstMeeting
        ? "Salut. Je suis kngfshr. J'aide les étudiants à trouver un job ou un stage et à postuler. Quel poste, quelle ville, et c'est un stage ou un job ?"
        : "Salut. Quel poste et quelle ville, et c'est un stage ou un job ?";
    case "en":
    case "other":
      return firstMeeting
        ? "Hey. I'm kngfshr. I help students find a job or internship and apply when you're ready. What are you looking for: a role, a city, and an internship or a job?"
        : "Hey. What role and city should I look for, and is it an internship or a job?";
    default:
      return assertNever(language);
  }
}

/** One question when they asked for openings without a role, employer, or place. */
export function clarifyOpportunity(language: StudentLanguage): string {
  switch (language) {
    case "pcm":
      return "Which kind of role, and where? For example: frontend internship in Lagos.";
    case "fr":
      return "Quel type de poste, et où ? Par exemple : stage frontend à Lagos.";
    case "en":
    case "other":
      return "What kind of role, and where? For example: frontend internship in Lagos.";
    default:
      return assertNever(language);
  }
}
export function interviewNote(language: StudentLanguage): string {
  switch (language) {
    case "pcm":
      return "Interview don set. Read the posting once, remember one thing you really do, and get one question for them.";
    case "fr":
      return "C'est l'heure de l'entretien. Relis l'offre une fois, prépare un exemple de ce que tu as vraiment fait, et une question pour eux.";
    case "en":
    case "other":
      return "Interview time. Read the posting once, pick one thing you actually did, and have one question for them.";
    default:
      return assertNever(language);
  }
}

export function hiredNote(language: StudentLanguage): string {
  switch (language) {
    case "pcm":
      return "You don get am. Na the win be that. Rest, then tell me if you want the next one.";
    case "fr":
      return "Tu l'as eu. C'est la victoire. Repose-toi, et dis-moi si tu veux la suivante.";
    case "en":
    case "other":
      return "You got it. That's the win. Rest, then tell me if you want the next one.";
    default:
      return assertNever(language);
  }
}

export const SEARCH_COOLDOWN = "You have searched a lot in the last few minutes, so I am pausing new searches briefly. Your filters are saved; send the same message again in a few minutes.";
export const APPLY_COOLDOWN = "You've started several applications recently. Wait before applying again.";
