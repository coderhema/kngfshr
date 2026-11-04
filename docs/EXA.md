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

## Morning picks

`src/picks/morning.ts`. Once a day, about 8:30 in the student's time zone (Africa/Lagos when unknown),
students who messaged the bot in the last 7 days and saved target roles get up to 5 fresh picks.

- Two Exa `/search` calls per shared group (first target role + level + country), cached for the day:
  `category: "news"` with `startPublishedDate` 3 days back (funding, launch, hiring news), and a careers-page
  search with `includeDomains` (Greenhouse, Lever, Ashby, Workable, Wellfound, SmartRecruiters, LinkedIn)
  and the same publish window. Both ask for `highlights` only.
- `MORNING_PICKS_MAX_QUERIES` (default 10) caps searches per Lagos day across all students.
  At $7 per 1k auto searches that's about $0.07 a day at the cap, plus highlight contents.
- `MORNING_PICKS=off` stops the daily send. Students say "morning picks on/off".
- Picks already sent, or already shown in that student's searches in the last 60 days, are skipped.
- Sends are staggered 3-8 s apart, at most 40 per 5-minute check, and the day is claimed before sending.
- `GET /admin/morning-picks?dry=1` (admin token) shows what would be sent. It never sends.
