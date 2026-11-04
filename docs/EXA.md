# Exa

kngfshr reads the web through [Exa](https://exa.ai) when `EXA_API_KEY` is set. The key is sent as `x-api-key` and stays in the environment.

| Bot need | Exa call |
| --- | --- |
| Job search (student asks, careers hosts, LinkedIn/Indeed/Glassdoor/Wellfound) | `POST /search`, `type: auto`, `numResults: 10`, `highlights` |
| A named board or site | `includeDomains` (Exa's replacement for `site:`) |
| Everything else | `excludeDomains` with the re-posting aggregators and social sites |
| "Posted today / this week" | `startPublishedDate` = now minus the window. An empty dated search retries once undated; the bot still applies its own posted window. |
| Country | `userLocation` (ISO alpha-2) |
| Read one posting, check links | `POST /contents`, `text`, `extras.links`, `maxAgeHours: 1`, `livecrawlTimeout: 15000` (12000 for link checks) |
| Board pages for link scrapers | `POST /contents` with `text.includeHtmlTags`, links appended as anchors |
| Structured posting/form/listing reads | `POST /contents` `summary.schema` (same JSON schemas the TinyFish agent used) |

Per-URL failures come from `statuses[]`: `CRAWL_NOT_FOUND`/404/410 → page not found, 401/403/429 → site blocked, `*_TIMEOUT` → timeout.
A 401 or 402 pauses Exa for 10 minutes and treg (when `TREG_TOKEN` is set) answers instead.
Search stays under 8 requests a second (team limit 10 QPS); `/contents` under 60 (limit 100).

Exa does not click, log in, or submit. Form filling uses the apply browser: Steel, then local Chrome.
TinyFish agent runs and fill browsers are used only when `TINYFISH_AGENT=on` and `TINYFISH_API_KEY` is set.
Without `EXA_API_KEY` the old TinyFish reader is used unchanged.
