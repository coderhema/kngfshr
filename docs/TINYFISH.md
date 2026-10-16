# TinyFish

kngfshr talks to TinyFish with `TINYFISH_API_KEY`, sent as `X-API-Key`. The key stays in the environment. Search and Fetch stay on the free allowance. An agent run spends wallet credits. Steel is a separate key and is only for a live student sign-in.

Confirm before submit, and two confirmed submissions a day, are unchanged.

## Search

| | |
| --- | --- |
| Endpoint | `GET https://api.search.tinyfish.ai` |
| Our usage | Discovery on each catalog refresh (`src/sources/discovery.ts`). A student search calls it again when the stored catalog has fewer than five matches (`src/jobs/find.ts`): the employer's own host first, then Indeed, Glassdoor, Wellfound, LinkedIn, a Google Jobs style query, and the plain student query. At most four searches run at once, inside one 25 second budget. |
| Why | Search returns titles and links without opening each board. The client times out at 10 seconds, stays under the 30-requests-a-minute cap (28), and pauses for `Retry-After` after a 429. |

## Fetch

| | |
| --- | --- |
| Endpoint | `POST https://api.fetch.tinyfish.ai` |
| Our usage | Board pages with no API ask Fetch for HTML and links (`fetchPage` in `src/sources/page.ts`). Reading one posting tries Fetch (`readPosting`) after a plain HTTP read and before any agent run (`src/jobs/link.ts`, `src/jobs/read-posting.ts`, and the apply form in `src/bot.ts`). A thin student search uses the same Fetch to replace an aggregator or LinkedIn link with the employer's posting when the page names one. |
| Why | Fetch returns rendered text and links and does not spend wallet credits. An agent run is the fallback when that text is not a posting. Listing extraction (`scrapeListings`) runs only after Fetch returned no openings. |

A WhatsApp results list does not use Fetch to check links. Each opening is checked with HEAD, or a short GET when HEAD is missing or the body might be a soft 404 (`src/jobs/open-link.ts`).

## Agent

| | |
| --- | --- |
| Endpoints | `POST https://agent.tinyfish.ai/v1/automation/run-async`, `GET https://agent.tinyfish.ai/v1/runs/{id}`, `POST https://agent.tinyfish.ai/v1/runs/{id}/cancel` |
| Our usage | Submit a form the student already confirmed. Read a posting or its form only after Fetch missed. Extract a board's listings only after Fetch found none. Poll with `screenshots=none&html=none`. The proof screenshot is the latest step that captured one (`screenshots=url`). |
| Why | The page needs clicks: a cookie banner, Apply, a later step. `max_duration_seconds` bounds the run. A COMPLETED run whose result says the site blocked it, or that the posting is closed or missing, is a failure. Cancel stops a run the student no longer wants. |

## Browser

| | |
| --- | --- |
| Endpoint | `POST https://api.browser.tinyfish.ai`, then `DELETE https://api.browser.tinyfish.ai/{session_id}` |
| Our usage | When the agent submit fails or hits its time limit, a browser session fills the same confirmed form (`src/tinyfish/browser.ts`). Playwright connects to `cdp_url`, sends the CV with `setInputFiles`, and screenshots the confirmation page. A slow posting that plain HTTP, Fetch, and the agent all miss is opened the same way. `timeout_seconds` is `APPLY_SESSION_MINUTES` (default 10) for a fill, and 60 seconds for a page read. |
| Why | The bot drives the page itself, so a file field can take the CV bytes and the confirmation picture is ours. The session is deleted when the run ends, when the student cancels, or when the time limit hits. At most five sessions are open. A busy create (429, 409, 503, 504) waits for `Retry-After` or backs off. |

## Steel

| | |
| --- | --- |
| Endpoint | Steel's session API, with `STEEL_API_KEY`. This is not a TinyFish call. |
| Our usage | A login wall only. The student signs in on a live page for about 10 minutes. When they reply done, or the login page is gone, the bot fills that same session and still waits for confirm before submit. |
| Why | The password stays with the student. With no Steel key, a login wall sends the apply link, the saved answers, and the CV instead of opening a browser. That handoff does not use a daily try. |
