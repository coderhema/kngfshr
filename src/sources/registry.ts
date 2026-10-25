import { assertNever } from "../assert-never.js";
import type { AudienceHint } from "../opportunities/types.js";
import { ashbySource, bamboohrSource, greenhouseSource, jsonFeedSource, leverSource, remoteOkSource, remotiveSource, smartRecruitersSource, workableSource } from "./ats.js";
import { discoverySource } from "./discovery.js";
import { asRecord, stringField } from "./json.js";
import { linkedInCatalogSource } from "./linkedin.js";
import { pageSource } from "./page.js";
import { hintOf } from "./posting.js";
import type { Source, SourceAdapter, SourceSpec } from "./types.js";

export const DEFAULT_SOURCE_SPECS: SourceSpec[] = [
  spec({ id: "greenhouse:gitlab", adapter: "greenhouse", board: "gitlab", organisation: "GitLab" }),
  spec({ id: "greenhouse:monzo", adapter: "greenhouse", board: "monzo", organisation: "Monzo" }),
  spec({ id: "greenhouse:contentful", adapter: "greenhouse", board: "contentful", organisation: "Contentful" }),
  spec({ id: "greenhouse:cloudflare", adapter: "greenhouse", board: "cloudflare", organisation: "Cloudflare" }),
  spec({ id: "greenhouse:discord", adapter: "greenhouse", board: "discord", organisation: "Discord" }),
  spec({ id: "greenhouse:intercom", adapter: "greenhouse", board: "intercom", organisation: "Intercom" }),
  spec({ id: "greenhouse:duolingo", adapter: "greenhouse", board: "duolingo", organisation: "Duolingo" }),
  spec({ id: "greenhouse:stripe", adapter: "greenhouse", board: "stripe", organisation: "Stripe" }),
  spec({ id: "greenhouse:airbnb", adapter: "greenhouse", board: "airbnb", organisation: "Airbnb" }),
  spec({ id: "greenhouse:coinbase", adapter: "greenhouse", board: "coinbase", organisation: "Coinbase" }),
  spec({ id: "greenhouse:databricks", adapter: "greenhouse", board: "databricks", organisation: "Databricks" }),
  spec({ id: "greenhouse:figma", adapter: "greenhouse", board: "figma", organisation: "Figma" }),
  spec({ id: "greenhouse:pinterest", adapter: "greenhouse", board: "pinterest", organisation: "Pinterest" }),
  spec({ id: "greenhouse:dropbox", adapter: "greenhouse", board: "dropbox", organisation: "Dropbox" }),
  spec({ id: "greenhouse:asana", adapter: "greenhouse", board: "asana", organisation: "Asana" }),
  spec({ id: "greenhouse:lyft", adapter: "greenhouse", board: "lyft", organisation: "Lyft" }),
  spec({ id: "greenhouse:squarespace", adapter: "greenhouse", board: "squarespace", organisation: "Squarespace" }),
  spec({ id: "greenhouse:robinhood", adapter: "greenhouse", board: "robinhood", organisation: "Robinhood" }),
  spec({ id: "greenhouse:instacart", adapter: "greenhouse", board: "instacart", organisation: "Instacart" }),
  spec({ id: "ashby:andela", adapter: "ashby", board: "andela", organisation: "Andela" }),
  spec({ id: "bamboohr:flutterwave", adapter: "bamboohr", board: "flutterwavego", organisation: "Flutterwave" }),
  spec({
    id: "jsonfeed:paystack",
    adapter: "jsonfeed",
    organisation: "Paystack",
    url: "https://careers.paystack.com/jobs.json",
  }),
  spec({ id: "lever:spotify", adapter: "lever", board: "spotify", organisation: "Spotify" }),
  spec({ id: "lever:plaid", adapter: "lever", board: "plaid", organisation: "Plaid" }),
  spec({ id: "lever:palantir", adapter: "lever", board: "palantir", organisation: "Palantir" }),
  spec({ id: "lever:rippling", adapter: "lever", board: "rippling", organisation: "Rippling" }),
  spec({ id: "ashby:notion", adapter: "ashby", board: "notion", organisation: "Notion" }),
  spec({ id: "ashby:ramp", adapter: "ashby", board: "ramp", organisation: "Ramp" }),
  spec({ id: "ashby:linear", adapter: "ashby", board: "linear", organisation: "Linear" }),
  spec({ id: "ashby:vercel", adapter: "ashby", board: "vercel", organisation: "Vercel" }),
  spec({ id: "ashby:posthog", adapter: "ashby", board: "posthog", organisation: "PostHog" }),
  spec({ id: "ashby:supabase", adapter: "ashby", board: "supabase", organisation: "Supabase" }),
  spec({ id: "ashby:openai", adapter: "ashby", board: "openai", organisation: "OpenAI" }),
  spec({ id: "workable:kuda", adapter: "workable", board: "kuda", organisation: "Kuda" }),
  spec({ id: "smartrecruiters:bosch", adapter: "smartrecruiters", board: "BoschGroup", organisation: "Bosch" }),
  spec({ id: "smartrecruiters:visa", adapter: "smartrecruiters", board: "Visa", organisation: "Visa" }),
  spec({
    id: "smartrecruiters:schneider",
    adapter: "smartrecruiters",
    board: "SchneiderElectric",
    organisation: "Schneider Electric",
  }),
  spec({ id: "smartrecruiters:unilever", adapter: "smartrecruiters", board: "Unilever", organisation: "Unilever" }),
  spec({
    id: "remotive:remote",
    adapter: "remotive",
    organisation: "Remotive",
    url: "https://remotive.com/api/remote-jobs",
  }),
  spec({
    id: "remoteok:remote",
    adapter: "remoteok",
    organisation: "Remote OK",
    url: "https://remoteok.com/api",
  }),
  spec({
    id: "linkedin:internships",
    adapter: "linkedin",
    organisation: "LinkedIn",
    query: "internship",
  }),
  spec({
    id: "linkedin:remote",
    adapter: "linkedin",
    organisation: "LinkedIn",
    query: "remote internship",
  }),
  spec({
    id: "board:jobberman",
    adapter: "page",
    organisation: "Jobberman",
    url: "https://www.jobberman.com/jobs",
    audienceHint: "nigeria-board",
    country: "NG",
  }),
  spec({
    id: "board:myjobmag",
    adapter: "page",
    organisation: "MyJobMag",
    url: "https://www.myjobmag.com/jobs",
    audienceHint: "nigeria-board",
    country: "NG",
  }),
  spec({
    id: "board:hotnigerianjobs",
    adapter: "page",
    organisation: "Hot Nigerian Jobs",
    url: "https://www.hotnigerianjobs.com/feed/",
    audienceHint: "nigeria-board",
    country: "NG",
  }),
  spec({
    id: "board:opportunity-desk",
    adapter: "page",
    organisation: "Opportunity Desk",
    url: "https://opportunitydesk.org/",
    audienceHint: "africa-opportunity",
  }),
  spec({
    id: "board:ofa",
    adapter: "page",
    organisation: "Opportunities for Africans",
    url: "https://www.opportunitiesforafricans.com/",
    audienceHint: "africa-opportunity",
  }),
  spec({
    id: "board:after-school",
    adapter: "page",
    organisation: "After School Africa",
    url: "https://www.afterschoolafrica.com/career/jobs/",
    audienceHint: "africa-opportunity",
  }),
  spec({
    id: "board:ofy",
    adapter: "page",
    organisation: "Opportunities for Youth",
    url: "https://opportunitiesforyouth.org/",
    audienceHint: "africa-opportunity",
  }),
  spec({
    id: "board:brighter-monday",
    adapter: "page",
    organisation: "BrighterMonday",
    url: "https://www.brightermonday.co.ke/jobs",
    audienceHint: "africa-opportunity",
    country: "KE",
  }),
  spec({
    id: "board:gradcracker",
    adapter: "page",
    organisation: "Gradcracker",
    url: "https://www.gradcracker.com/search/internships",
    audienceHint: "emea-board",
  }),
  spec({
    id: "board:eurobrussels",
    adapter: "page",
    organisation: "EuroBrussels",
    url: "https://www.eurobrussels.com/jobs",
    audienceHint: "emea-board",
  }),
  spec({
    id: "tinyfish:discovery",
    adapter: "discovery",
    organisation: "Discovery",
    query: "student internships graduate programmes fellowships entry level visa sponsorship",
  }),
  spec({
    id: "tinyfish:discovery-us",
    adapter: "discovery",
    organisation: "Discovery United States",
    query: "student internships graduate programmes United States New York entry level",
    country: "US",
  }),
  spec({
    id: "tinyfish:discovery-apac",
    adapter: "discovery",
    organisation: "Discovery Asia Pacific",
    query: "student internships graduate programmes Singapore Sydney Tokyo Bengaluru entry level",
  }),
  spec({
    id: "tinyfish:discovery-latam",
    adapter: "discovery",
    organisation: "Discovery Latin America",
    query: "student internships graduate programmes Sao Paulo Mexico City entry level",
  }),
  spec({
    id: "tinyfish:discovery-ng",
    adapter: "discovery",
    organisation: "Discovery Nigeria",
    query: "entry level jobs internships graduate programmes Nigeria Lagos Abuja student OND HND BSc",
    country: "NG",
  }),
  spec({
    id: "tinyfish:discovery-eu",
    adapter: "discovery",
    organisation: "Discovery Europe",
    query: "student internships graduate schemes UK Europe visa sponsorship entry level",
  }),
  spec({
    id: "tinyfish:discovery-remote",
    adapter: "discovery",
    organisation: "Discovery Remote",
    query: "remote internships graduate jobs open to international applicants entry level",
  }),
];

export function createSource(spec: SourceSpec): Source {
  switch (spec.adapter) {
    case "greenhouse":
      return greenhouseSource(spec);
    case "lever":
      return leverSource(spec);
    case "ashby":
      return ashbySource(spec);
    case "workable":
      return workableSource(spec);
    case "smartrecruiters":
      return smartRecruitersSource(spec);
    case "page":
      return pageSource(spec);
    case "discovery":
      return discoverySource(spec);
    case "bamboohr":
      return bamboohrSource(spec);
    case "jsonfeed":
      return jsonFeedSource(spec);
    case "remotive":
      return remotiveSource(spec);
    case "remoteok":
      return remoteOkSource(spec);
    case "linkedin":
      return linkedInCatalogSource(spec);
    default:
      return assertNever(spec.adapter);
  }
}

export function loadSourceSpecs(body: unknown): SourceSpec[] {
  if (!Array.isArray(body)) throw new Error("sources file must be a JSON array");
  return body.map((item, index) => {
    const record = asRecord(item);
    if (!record) throw new Error(`Source ${index + 1} must be an object`);
    const adapter = asAdapter(stringField(record, "adapter"));
    if (!adapter) throw new Error(`Source ${index + 1} has an unknown adapter`);
    const id = stringField(record, "id");
    if (!id) throw new Error(`Source ${index + 1} is missing an id`);
    return spec({
      id,
      adapter,
      organisation: stringField(record, "organisation") || id,
      board: stringField(record, "board"),
      url: stringField(record, "url"),
      audienceHint: hintOf(stringField(record, "audienceHint")),
      query: stringField(record, "query"),
      country: stringField(record, "country"),
    });
  });
}

function spec(input: {
  id: string;
  adapter: SourceAdapter;
  organisation: string;
  board?: string;
  url?: string;
  audienceHint?: AudienceHint;
  query?: string;
  country?: string;
}): SourceSpec {
  return {
    id: input.id,
    adapter: input.adapter,
    organisation: input.organisation,
    board: input.board ?? "",
    url: input.url ?? "",
    audienceHint: input.audienceHint ?? "general",
    query: input.query ?? "",
    country: (input.country ?? "").trim().toUpperCase(),
  };
}

function asAdapter(value: string): SourceAdapter | null {
  switch (value) {
    case "greenhouse":
    case "lever":
    case "ashby":
    case "workable":
    case "smartrecruiters":
    case "page":
    case "discovery":
    case "bamboohr":
    case "jsonfeed":
    case "remotive":
    case "remoteok":
    case "linkedin":
      return value;
    default:
      return null;
  }
}
