import { assertNever } from "./assert-never.js";
import type { StudentLanguage } from "./chat/language.js";
import type { CvFields } from "./cv/extract.js";
import { missingProfileFields } from "./cv/profile.js";
import type { CvDelivery } from "./cv/files.js";
import { countryName, countryQueryCode, isRemoteWord } from "./opportunities/places.js";
import type { CatalogListing, OpportunityQuery, RemoteMode } from "./opportunities/types.js";
import { educationLabel, remotePreferenceLabel, workAuthLabel } from "./opportunities/student.js";
import { takeOpening } from "./jobs/search.js";
import { formatPostedLabel } from "./sources/posted.js";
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
  ];
  if (audience === "group") {
    return [
      "kngfshr finds jobs, internships, and student programmes for people in EMEA, with Nigeria as home.",
      "",
      ...commands,
      "",
      "Send a job link and I'll open the form. Profile, CV, and submit stay in a private chat.",
      "Reply with the number next to a menu.",
    ].join("\n");
  }
  return [
    "kngfshr finds openings you can apply to from EMEA. Paste a job link and I'll open the form, ask only for what's missing, and submit after you say yes.",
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
    "Tell me a role, or filter the catalog.",
    `Example: ${prefix}jobs software engineer in Lagos`,
    `Example: ${prefix}jobs type:internship country:ng level:bsc`,
    "Filters: type (job, internship, opportunity), country, level (ond, hnd, bsc, fresh), and remote.",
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
    "Optional, and used only to rank openings: level (ond, hnd, bsc, fresh), year (1–6), field, country, nationality, auth (authorised or sponsorship), remote (yes, no, or either).",
    "Until you set those, I assume a BSc student based in Nigeria.",
  ].join("\n");
}

export function profileSaved(profile: Profile, prefix: string): string {
  return ["Saved your profile.", ...profileLines(profile), "", `Search with ${prefix}jobs <role> in <location>, then ${prefix}apply <number>.`].join("\n");
}

export function profileSummary(profile: Profile): string {
  return ["Your saved profile:", ...profileLines(profile)].join("\n");
}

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
export function listingFacts(listing: CatalogListing): Pick<ListingDraft, "place" | "deadline" | "postedAt" | "commitment" | "workplace" | "summary"> {
  return {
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

/** `• *1. Title* — Company, Place`, then posted date, deadline, type, and the apply URL. */
export function formatListingEntry(listing: Listing, now = Date.now()): string {
  const lines = [listingHeadline(listing), ...listingDetailLines(listing, now)];
  const url = listing.url.trim();
  if (url) lines.push(`  ${url}`);
  return lines.join("\n");
}

function listingDetailLines(listing: Listing, now: number): string[] {
  const lines = [`  ${formatPostedLabel(listing.postedAt, now)}`];
  const deadline = plain(listing.deadline);
  if (deadline) lines.push(`  Deadline: ${deadline}`);
  const facts = [plain(listing.commitment), plain(listing.workplace)].filter(Boolean);
  if (facts.length > 0) lines.push(`  ${facts.join(" · ")}`);
  const summary = plain(listing.summary);
  if (summary) lines.push(`  ${summary}`);
  return lines;
}

function listingHeadline(listing: Listing): string {
  const title = plain(listing.title) || "Untitled";
  const company = plain(listing.siteName) || "the company";
  const place = plain(listing.place);
  const where = [company, place].filter(Boolean).join(", ");
  return `• *${listing.rank}. ${title}* — ${where}`;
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
    if (!takeOpening(seenUrl, seenTitle, listing.title, listing.siteName, listing.url)) continue;
    const entry = formatListingEntry(listing, now);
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
    if (!takeOpening(seenUrl, seenTitle, listing.title, listing.siteName, listing.url)) continue;
    const url = listing.url.trim();
    if (!/^https?:\/\//i.test(url)) continue;
    const lines = [url, listingHeadline(listing), ...listingDetailLines(listing, now)];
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

export const CATALOG_EMPTY =
  "The opportunity list is empty right now. It refreshes in the background from career pages and boards. Try again in a little while.";

export const CATALOG_MISS =
  "Nothing in the catalog matches that yet. Try a broader role, or drop a country or level filter.";

/** Honest empty result. Names what they asked for and offers one wider search. */
export function noMatchMessage(query: OpportunityQuery): string {
  const what = describeAsk(query);
  const place = query.location.trim();
  if (query.remoteOnly || isRemoteWord(place)) {
    return `Nothing in the catalog matches ${what} remote. Want me to try a city instead?`;
  }
  if (place && !countryQueryCode(place)) {
    return `Nothing in the catalog matches ${what} in ${place}. Want remote?`;
  }
  if (query.country) {
    const name = countryName(query.country);
    return `Nothing in the catalog matches ${what} in ${name}. Want remote, or another country?`;
  }
  return `Nothing in the catalog matches ${what}. I can broaden the role or the place if you want.`;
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
  if (role && company && kind) return `a ${role} ${kind} at ${company}`;
  if (role && company) return `${role} at ${company}`;
  if (company && kind) return `${kind === "job" ? "a job" : `a ${kind}`} at ${company}`;
  if (company) return company;
  if (role && kind) return `a ${role} ${kind}`;
  if (role) return role;
  if (kind === "internship") return "an internship";
  if (kind === "graduate programme") return "a graduate programme";
  if (kind === "job") return "a job";
  if (kind) return kind;
  return "that";
}

export const RANKING_HINT =
  "Ranking uses a default student profile until you set level and field in a private chat.";

function profileLines(profile: Profile): string[] {
  const lines = [
    bullet(`Name: ${profile.name}`),
    bullet(`Email: ${profile.email}`),
    bullet(`Phone: ${profile.phone}`),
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
  if (profile.links?.trim()) lines.push(bullet(`Links: ${profile.links.replace(/\n/g, ", ")}`));
  lines.push(bullet(`Based in: ${countryName(profile.basedCountry)}`));
  lines.push(bullet(`Nationality: ${countryName(profile.nationality)}`));
  lines.push(bullet(`Work authorisation: ${workAuthLabel(profile.workAuth)}`));
  lines.push(bullet(`Remote: ${remotePreferenceLabel(profile.wantsRemote)}`));
  return lines;
}

function bullet(text: string): string {
  return `- ${text}`;
}

export function formatPreview(listing: Listing, profile: Profile, delivery: CvDelivery | null): string {
  return [
    `I'll apply to ${listing.title} (${listing.siteName}).`,
    listing.url,
    "",
    "Details that will be entered:",
    bullet(`Name: ${profile.name}`),
    bullet(`Email: ${profile.email}`),
    bullet(`Phone: ${profile.phone}`),
    bullet(`Skills: ${profile.skills}`),
    bullet(cvDeliveryLine(profile, delivery).replace(/\n/g, "\n  ")),
    "",
    "Reply confirm to submit, or cancel to drop it. This preview expires in 10 minutes. Nothing is sent until you confirm.",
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
  return `The decision model is off, so I can't classify that post. Search the catalog with ${prefix}jobs.`;
}

export function retryMessage(title: string): string {
  return `The form for ${title} didn't go through. I'm trying once more.`;
}

export function handoffMessage(title: string, url: string, summary: string): string {
  return `I stopped the application for ${title} so you can finish it yourself.\n${url}\n${summary}`;
}

function cvDeliveryLine(profile: Profile, delivery: CvDelivery | null): string {
  if (!delivery) return "CV: missing";
  switch (delivery.mode) {
    case "upload":
      return `CV file: ${profile.cvFileName || "resume"}\nI'll give TinyFish this private link so it can upload the file. If the form has no file button, it will paste the link instead.\n${delivery.url}`;
    case "link":
      return `CV link: ${delivery.url}`;
    case "local":
      return `CV file: ${profile.cvFileName || "resume"} is saved on this bot. TinyFish cannot fetch this machine, so it will fill the form without uploading the file. Set CV_PUBLIC_BASE to allow the upload.`;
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

export const SEARCH_COOLDOWN = "I just looked that up for you. Wait a few minutes before the next one.";
export const APPLY_COOLDOWN = "You've started several applications recently. Wait before applying again.";
