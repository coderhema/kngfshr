import { createHash } from "node:crypto";

import { listingFacts } from "../messages.js";
import { toCatalogListing } from "../opportunities/normalize.js";
import { parsePostedAt } from "../sources/posted.js";
import type { CatalogListing, IngestedPosting } from "../opportunities/types.js";
import type { Store } from "../store.js";
import { explainTinyFish, TinyFishError, type JobPage, type TinyFish } from "../tinyfish/client.js";
import type { Profile } from "../types.js";
import { jobPageFromContent, pageFromPartial, readJobPageFast } from "./page.js";
import { readPostingWithFetch } from "./read-posting.js";

const LINK_CHECK = /\bcheck (?:this|that|the) job\b/i;
const URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;

export interface JobLinkRequest {
  url: string;
  asked: boolean;
}

export function jobLinkRequest(text: string): JobLinkRequest | null {
  const asked = LINK_CHECK.test(text);
  const url = firstJobUrl(text);
  if (!url && !asked) return null;
  return { url, asked };
}

export async function checkJobLink(input: {
  tinyfish: TinyFish;
  store: Store;
  userJid: string;
  url: string;
  now: number;
  audience: "dm" | "group";
  profile: Profile | null;
  fetchImpl?: typeof fetch;
  /** A TinyFish browser session, when a posting is too slow for the fast read and the agent. */
  pageBackup?: { readPage?(url: string): Promise<string | null> } | null;
  /** Sends the "still reading" note while TinyFish keeps going. Typing should stay on around this call. */
  onStillReading?: (text: string) => void | Promise<void>;
}): Promise<string> {
  const fast = await readJobPageFast(input.url, input.fetchImpl);
  let page: JobPage | null = fast?.page ?? null;
  if (!page) page = await readPostingWithFetch(input.tinyfish, input.url);
  if (!page) {
    try {
      page = await input.tinyfish.inspectJob(input.url, {
        onStillReading: async (update) => {
          const partial = pageFromPartial(update.partial, input.url);
          if (partial) saveJobPage(input.store, input.userJid, partial, input.now);
          await input.onStillReading?.(stillReadingText(input.url, partial));
        },
      });
    } catch (error) {
      const timeout = error instanceof TinyFishError && error.code === "TIMEOUT";
      const partial = timeout && error instanceof TinyFishError ? pageFromPartial(error.partial, input.url) : null;
      if (partial) saveJobPage(input.store, input.userJid, partial, input.now);
      const recovered = await recoverSlowPage(input.pageBackup, input.url);
      if (recovered) {
        page = recovered;
      } else {
        return JSON.stringify({
          ok: false,
          error: timeout ? "timeout" : "unavailable",
          saved: Boolean(partial),
          title: partial?.title ?? "",
          company: partial?.company ?? "",
          message: timeout ? jobLinkNextStep(input.url, partial) : explainTinyFish(error),
        });
      }
    }
  }
  const saved = saveJobPage(input.store, input.userJid, page, input.now);
  const listing = saved.catalog;
  return JSON.stringify({
    ok: true,
    saved: true,
    rank: 1,
    title: listing.title,
    company: listing.organisation,
    location: page.location || listing.city,
    remote: listing.remote,
    deadline: page.deadline,
    requirements: clipField(page.requirements),
    eligibility: clipField(page.eligibility),
    salary: page.salary,
    applyUrl: page.applyUrl,
    verdict: verdictFor(listing, input.audience === "dm" ? input.profile : null),
    offer: "Nothing is submitted until they confirm. They can say apply to the first one.",
  });
}

export function needLinkReport(): string {
  return JSON.stringify({
    ok: false,
    error: "need_a_url",
    message: "Ask them to paste the job link. You can open it. Never say you cannot open links.",
  });
}

/** Spoken fallback when the chat model is not configured. */
export function linkReportText(report: string | undefined): string {
  if (!report) return "Paste the job link and I'll open it.";
  let parsed: {
    ok?: boolean;
    error?: string;
    message?: string;
    title?: string;
    company?: string;
    location?: string;
    remote?: string;
    verdict?: { reason?: string };
  };
  try {
    parsed = JSON.parse(report) as typeof parsed;
  } catch {
    return "I couldn't read that page. Paste the job link again, or apply on the company site.";
  }
  if (!parsed.ok) {
    if (parsed.error === "need_a_url") return "Paste the job link and I'll open it.";
    return parsed.message || "I couldn't open that link. Apply on the company site, or paste a different link to the posting.";
  }
  const where = [parsed.location, parsed.remote].filter((part) => part && part !== "unknown").join(", ");
  const headline = `${parsed.title ?? "That role"} at ${parsed.company ?? "the company"}${where ? ` (${where})` : ""}.`;
  return [headline, parsed.verdict?.reason ?? "", "Want me to start an application? Nothing is submitted until you confirm."]
    .filter(Boolean)
    .join(" ");
}

export function stillReadingText(url: string, partial: JobPage | null): string {
  const saved = savedPartial(partial);
  return `${saved}That page is taking a while to open. I'm still reading it, so you don't need to send the link again. I'll message you here when it's ready.`;
}

export function jobLinkNextStep(url: string, partial: JobPage | null): string {
  const saved = savedPartial(partial);
  return `${saved}I couldn't finish opening that page. You can apply on the company site: ${url}\n\nOr paste a different link to the same posting and I'll try that one.`;
}

async function recoverSlowPage(
  backup: { readPage?(url: string): Promise<string | null> } | null | undefined,
  url: string,
): Promise<JobPage | null> {
  if (!backup?.readPage) return null;
  try {
    const html = await backup.readPage(url);
    return html ? jobPageFromContent(html, url) : null;
  } catch {
    return null;
  }
}

function savedPartial(partial: JobPage | null): string {
  if (!partial?.title) return "";
  const what = partial.company ? `${partial.title} at ${partial.company}` : partial.title;
  return `I saved ${what} from what the page showed so far. `;
}

export function pageCatalog(page: JobPage, now: number): CatalogListing {
  return toCatalogListing(postingFrom(page), now);
}

export function saveJobPage(
  store: Store,
  userJid: string,
  page: JobPage,
  now: number,
): { listingId: string; catalog: CatalogListing } {
  const catalog = pageCatalog(page, now);
  store.upsertCatalog([catalog]);
  const facts = listingFacts(catalog);
  const search = store.saveSearch({
    userJid,
    role: catalog.title,
    location: catalog.city || page.location,
    query: page.pageUrl,
    createdAt: now,
    listings: [
      {
        title: catalog.title,
        siteName: catalog.organisation,
        url: page.applyUrl || catalog.url,
        snippet: catalog.snippet,
        ...facts,
        place: catalog.remote === "remote" ? "Remote" : page.location,
        deadline: page.deadline || facts.deadline,
      },
    ],
  });
  return { listingId: search.listings[0]?.id ?? "", catalog };
}

function postingFrom(page: JobPage): IngestedPosting {
  const externalId = createHash("sha256").update(page.pageUrl).digest("hex").slice(0, 16);
  const description = [page.requirements, page.eligibility, page.salary].filter(Boolean).join("\n");
  return {
    sourceId: "link",
    externalId,
    title: page.title,
    organisation: page.company,
    url: page.applyUrl || page.pageUrl,
    locationText: page.location,
    description,
    department: "",
    workplace: page.remote,
    employmentType: "",
    educationText: page.eligibility,
    experienceText: page.requirements,
    deadlineText: page.deadline,
    postedAt: parsePostedAt(page.posted ?? ""),
    audienceHint: "general",
  };
}

export function verdictFor(listing: CatalogListing, profile: Profile | null): { verdict: "yes" | "no" | "unclear"; reason: string } {
  if (!listing.studentEligible) {
    return {
      verdict: "no",
      reason: "The page does not clearly welcome students, or it asks for more experience than a student role usually does.",
    };
  }
  if (!profile) {
    return {
      verdict: "unclear",
      reason: "The posting looks open to students. A personal verdict needs their saved level, in a private chat.",
    };
  }
  if (listing.educationLevels.length > 0 && !listing.educationLevels.includes(profile.education)) {
    return {
      verdict: "no",
      reason: `Your saved level is ${profile.education} and this posting lists ${listing.educationLevels.join(", ")}.`,
    };
  }
  return {
    verdict: "yes",
    reason: "Your saved level fits what the page asks. That is not an offer or a visa.",
  };
}

function firstJobUrl(text: string): string {
  const matches = text.match(URL_PATTERN) ?? [];
  for (const raw of matches) {
    const url = raw.replace(/[),.;]+$/, "");
    if (isJobUrl(url)) return url;
  }
  return "";
}

function isJobUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "wa.me" || host === "chat.whatsapp.com" || host.endsWith(".whatsapp.com")) return false;
    return host.includes(".");
  } catch {
    return false;
  }
}

function clipField(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 400);
}
