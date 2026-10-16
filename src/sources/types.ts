import type { AudienceHint, IngestedPosting } from "../opportunities/types.js";
import type { SearchHit } from "../types.js";

export type SourceAdapter =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "workable"
  | "smartrecruiters"
  | "page"
  | "discovery"
  | "bamboohr"
  | "jsonfeed"
  | "remotive"
  | "remoteok"
  | "linkedin";

export interface SourceSpec {
  id: string;
  adapter: SourceAdapter;
  organisation: string;
  board: string;
  url: string;
  audienceHint: AudienceHint;
  query: string;
  /** ISO country for a discovery search. Empty means no location bias. */
  country: string;
}

export interface CollectResult {
  complete: boolean;
  postings: IngestedPosting[];
}

export interface SourceClient {
  getJson(url: string): Promise<unknown>;
  fetchPage(url: string): Promise<string>;
  searchWeb(query: string, countryCode?: string): Promise<SearchHit[]>;
  scrapeListings?(url: string): Promise<string>;
}

export interface Source {
  id: string;
  /** Page and discovery rows are noisy enough to send through the decision model. */
  scraped?: boolean;
  collect(client: SourceClient): Promise<CollectResult>;
}
