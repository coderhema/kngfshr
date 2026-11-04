# kngfshr

kngfshr is a WhatsApp bot for student and community groups. It ranks jobs, internships, graduate programmes, fellowships, and other student opportunities worldwide. A place the student names is a hard filter. If they name none, the search stays global, and visa sponsorship or remote-friendly roles can rank higher. After you confirm in a private chat, it fills and submits an application. The public page is `GET /`.

A student search reads the local catalog first. The role, type, city or remote, level, and company they name are hard filters: a listing has to match the role or a direct synonym in the title or description, and the place when they named one. A wildcard widens only the slot they waived: any role at a named company still requires that company, and all locations for a named role still requires that role. The chat remembers company, role, level, place, and remote, so any role, all, pick all that match, all locations, or anywhere only clears that slot and is never searched as a keyword. A number picks the option just shown, and the bot asks at most one question, only when nothing is usable yet. Exact title matches come first. When two listings are equally relevant, the one the company posted more recently comes first, and a listing with no posted date stays below those. Nothing loosely related is added to fill the list. When fewer than five of those matches are left after duplicates and dead links are removed, that search also calls TinyFish Search (`GET https://api.search.tinyfish.ai`) with those same terms, keeps only hits that pass the same filters, and returns them in the same bullet list. If nothing matches, the reply says so and offers one wider search, such as remote instead of Lagos. The local rule ranker is the fast pre-filter: it drops senior roles, closed deadlines, and hard mismatches on education, country, and visa. When a decision provider is configured, it then scores the head of that shortlist and the rest of the eligible matches stay in the list. With no key, or when the API is down, the same rules are the whole ranking.

WhatsApp is connected with [Baileys](https://github.com/WhiskeySockets/Baileys) (`@whiskeysockets/baileys`), an unofficial WhatsApp Web client. Sources are pluggable (`sources.json`):

| Kind | How it is read | Default |
| --- | --- | --- |
| Greenhouse, Lever, Ashby, Workable, SmartRecruiters | Public JSON. Lever, Ashby, and Workable keep the apply URL when the board sends one | GitLab, Monzo, Contentful, Cloudflare, Discord, Intercom, Duolingo, Stripe, Airbnb, Coinbase, Databricks, Figma, Pinterest, Dropbox, Asana, Lyft, Squarespace, Robinhood, Instacart, Andela, OpenAI, Flutterwave, Paystack, Spotify, Plaid, Palantir, Rippling, Notion, Ramp, Linear, Vercel, PostHog, Supabase, Kuda, Bosch, Visa, Schneider Electric, Unilever |
| Remotive, Remote OK | Public JSON of remote roles | Worldwide remote boards, kept beside the company boards |
| LinkedIn guest search | Public `jobs-guest` HTML, no cookies and no account | Worldwide internship and remote-internship queries. A block or an empty page does not wipe earlier rows |
| Jobberman, MyJobMag, Hot Nigerian Jobs, Opportunity Desk, Opportunities for Africans, After School Africa, Opportunities for Youth, BrighterMonday, Gradcracker, EuroBrussels | TinyFish Fetch (html, links, and a listing goal). If that page has no listings, one agent run extracts titles and URLs | Those boards. Nigerian and African boards stay open to students in the region. Gradcracker and EuroBrussels are marked as EMEA boards |
| Discovery | TinyFish Search on each refresh, up to 24 direct links per query | Worldwide student queries, plus the United States, Asia Pacific, Latin America, Europe, Nigeria, and remote. The general query is not pinned to a country |

| Step | API | When |
| --- | --- | --- |
| Career-page JSON | Employer ATS URLs | Every refresh |
| Page text | `POST https://api.fetch.tinyfish.ai` | Boards with no API. The client waits 150s; each URL has a 90s budget |
| Find more listings | `GET https://api.search.tinyfish.ai` | Every refresh for the discovery sources, and again on a student search when the local matches are thin |
| Fill and submit | `POST https://agent.tinyfish.ai/v1/automation/run-async` | After `confirm` |
| Check progress | `GET https://agent.tinyfish.ai/v1/runs/{id}` | Until the run finishes |
| Stop a submission | `POST https://agent.tinyfish.ai/v1/runs/{id}/cancel` | When you reply `cancel` |

Search, page reads, and extraction use Exa when `EXA_API_KEY` is set (see [docs/EXA.md](docs/EXA.md)); TinyFish then runs only with `TINYFISH_AGENT=on`. Without the Exa key the TinyFish key is read from `TINYFISH_API_KEY`. Public ATS boards still refresh when the key is empty. Page scraping, discovery, and applications need it. Search and Fetch stay inside TinyFish's free daily allowance until that allowance is used up. Agent runs spend wallet credits. Which call is used where, and why, is in [docs/TINYFISH.md](docs/TINYFISH.md). Every WhatsApp result includes a direct apply link: the company's own careers or ATS page when we have it, checked with HEAD or a short GET, with campaign parameters removed. A dead link, a soft 404, or a careers or search index is not listed.

`LLAMA_CLOUD_API_KEY` is optional. When it is set, a CV is read first with LlamaParse and the text is handed to the same local field extractor. Nothing in that step invents an email, school, or phone. If the key is empty or the parse fails, the local PDF, DOCX, and OCR readers still run.

TinyFish fills confirmed applications two ways. The agent run goes first, and its proof is the screenshot from the latest run step that captured one. The backup is a TinyFish Browser API session (`POST https://api.browser.tinyfish.ai`). The bot drives that browser with Playwright over the returned `cdp_url`, sends `timeout_seconds` set to `APPLY_SESSION_MINUTES` (default 10), fills the form from the profile the student already confirmed, sends the CV bytes when the form has a file field, and screenshots the confirmation page. Whichever has succeeded more often over the last 30 days goes first. If that run fails or hits the time limit, the other continues the same confirmed form once. Each browser session is deleted when the run ends, when the student cancels, or when it hits that time limit. At most five browser sessions are open at once. A busy reply (429, 409, 503, 504) waits for `Retry-After`, or backs off, and tries again. A slow job page that the fast read and the agent both miss is opened in a browser session the same way. A captcha still stops and sends the job link. `STEEL_API_KEY` is optional and used only for a login wall. A login or a new account opens a live Steel page for about 10 minutes so the student can sign in with their own email; the bot never sees the password. When they reply done, or the login page is gone, it fills that same Steel session and waits for confirm before submit. If they don't reply, the session fails, or the Steel key is empty, the bot sends the apply link, their saved answers, and the CV file instead. None of that spends a daily try unless the bot submits and sees a confirmation page. Each student has one application at a time and `APPLY_DAILY_PER_USER` confirmed submissions per day (default 2). A try is used only when a confirmation page is detected. Failures, timeouts, login or captcha handoffs, and cancellations do not count. The count resets at midnight in the student's time zone, taken from their country or the country code on their phone, and UTC when that country is unknown. The owner's count stays on Africa/Lagos. Replies say how many tries are left. A confirmed submit sends a screenshot of that page on WhatsApp and stores the file under `DATA_DIR/proofs` (or `./data/proofs`) so `!status` can show the path. Extra confirms wait in one line, at most `APPLY_CONCURRENCY` running (default 2), and the bot tells them their position and a rough wait.

`DEEPGRAM_API_KEY` is optional. A WhatsApp voice note is sent to Deepgram (`nova-3-general`, language detection on) and the transcript is the message. A low-confidence transcript is echoed first. With no key, the bot asks you to type it.

`CHANGELOG.md` is the what's-new list. The owner (`OWNER_JID`, or `OWNER_PHONE`) previews it with `!announce` and sends it with `!announce send`. `ANNOUNCE_ON_DEPLOY=true` sends a new entry once after WhatsApp connects. Either way it goes out once per version, with a 3–8 second pause between chats, and it skips `!updates off` and anyone quiet for 60 days. Stickers live in `DATA_DIR/stickers` or, if that folder has no webp files, in `stickers/` in this repo (`stickers.json` tags emoji and moods). They show up sometimes on a greeting, a new profile, a search, a started or queued application, a confirmed submit, an interview, or news that the student got the job. They stay quiet for six hours after the same moment, and they never go out on an error, a handoff, a captcha, a failure, or a delete. `brand/fischer.webp` is the public hero, `brand/fischer-mark.webp` is the header logo, `brand/favicon.ico` and `brand/favicon.png` are Fischer's head, with the apple touch icon and the 192 and 512 manifest icons, and `brand/og.png` is the link preview.

## Decision scoring

[Jev](https://docs.typesafe.ai) is the default when `JEV_API_KEY` is set. [Microsoft-Decision-1](https://commandline.microsoft.com/microsoft-decision-1-model-foundry/) is the OpenRouter and Foundry model. Both return a calibrated probability for a fixed set of options. They do not write a free-form answer. kngfshr calls the selected provider for four judgments:

- Whether a student can apply to a listing, and how well they fit on education level, location, visa or work authorisation, and skills.
- Whether a scraped board row, discovery hit, or forwarded WhatsApp post is a real opportunity, which type it is, and whether it looks like spam or a scam.
- Ranking the shortlist that the rules already kept.
- While TinyFish is applying: proceed with the result, retry once, or hand the form back to the student.

Set one provider in `.env`:

| Provider | Variables | Request |
| --- | --- | --- |
| Jev | `JEV_API_KEY` (an `apikey_...` value), optional `JEV_MODEL` (`jev-latest`, or a pin such as `jev-1.13.0`), optional `JEV_BASE_URL` | `POST https://api.typesafe.ai/v1/systemone` with `Authorization: Bearer` |
| OpenRouter | `OPENROUTER_API_KEY`, optional `DECISION_MODEL` (`microsoft/microsoft-decision-1`) | `POST https://openrouter.ai/api/alpha/decisions` with `Authorization: Bearer` |
| Microsoft Foundry | `FOUNDRY_ENDPOINT`, `FOUNDRY_API_KEY`, optional `FOUNDRY_DEPLOYMENT` | `POST <endpoint>/providers/microsoft/v1/systemone` with header `api-key` |

The body is `{ model, state, questions }`. `model` is required. Question types are `noul` (yes/no probability), `choice` (one label plus a probability per option), and `score` (an ordered rubric). A noul question's criteria are `{ "true": "...", "false": "..." }`. A choice question's criteria are a map of option to description. A score question's criteria are an ordered list of level labels, at least two. The response is `{ model, answers, usage }`. A noul answer looks like `{ "type": "noul", "noul": 0.95 }`. A choice answer includes `choice`, `probabilities`, and `confidence`. A score answer includes `score`, `legend`, `probabilities`, and `confidence`. On Foundry, `model` is the deployment name. On OpenRouter, `model` is `microsoft/microsoft-decision-1`. On Jev, `model` is `jev-latest` unless you pin `JEV_MODEL`. `JEV_BASE_URL` defaults to `https://api.typesafe.ai`; the client posts to `{JEV_BASE_URL}/v1/systemone`.

With `DECISION_PROVIDER` empty, the first configured credential wins: Jev, then OpenRouter, then Foundry. Set `DECISION_PROVIDER` to `jev`, `openrouter`, `foundry`, or `off` to override that. `off` forces the local rules.

A rejected key (`401` or `403`) disables that provider for the rest of the process. The next configured provider is used, and if none remain, ranking, classification, and routing stay on the local rules. That failure is logged once. Later listings do not each log "classify failed". A TypeSafe key is the `apikey_...` value from the TypeSafe account, sent as `Authorization: Bearer`. `429` and `529` are retried once.

Jev's budget is 64k tokens for the state plus every question, and 32k for the state plus the longest question (about 4 characters per token). The client shortens long listing text before it posts. A response of `max_tokens_exceeded` is treated as a failed call, and the rules stay in place.

`npm run compare-decisions` calls every configured provider on three sample students and prints latency, fit, confidence, and whether they agreed. It does not print keys.

Confidence uses two thresholds, `DECISION_RECOMMEND_AT` (default 0.8) and `DECISION_ASK_AT` (default 0.55):

- At or above the recommend threshold, with a strong fit: the listing is marked as a strong match.
- Between the two thresholds, or when the model is unsure: the listing stays in the list and is marked worth a look.
- A confident miss is left out of the list. A confident scam, or a post that is clearly not an opening, is not added to the catalog.

The rules still run first, and only the top `DECISION_CANDIDATES` (default 8) are sent to the model. Answers are cached in SQLite by listing and by a hash of the academic profile (education, field, country, skills, experience). The cache does not store the student's name, email, or phone. `DECISION_CACHE_MS` defaults to 7 days. `0` turns the cache off.

Forward a post in a private chat, or send `!check` plus the text. A document sent in a group is still refused. Nothing is submitted until you reply `confirm`.

The bot keeps working when every decision key is empty.

## Chat

A message that is not an exact command is routed before any chat model runs. The same decision order as scoring applies: Jev when `JEV_API_KEY` is set, then Microsoft-Decision-1 on OpenRouter or Foundry, then the local rules. A confident English request such as "nurse jobs in Lagos", "any update", or "confirm" runs the existing handler and does not call a chat model. Anything the local rules do not recognize (a greeting, advice, a vague question) goes to the chat model even if the decision model attaches a different label. The chat model also runs when confidence is low, the student is updating a profile in prose, or the message is in another language (French, Pidgin when they used it, and anything else the router marks). A request for jobs or internships still lists every match in code, including when the wording is long or in another language. Replies follow that language.

The chat model is [Cerebras Inference](https://inference-docs.cerebras.ai/api-reference/chat-completions) (`POST https://api.cerebras.ai/v1/chat/completions`, `Authorization: Bearer` from `CEREBRAS_API_KEY`). `CEREBRAS_MODEL` is the primary Cerebras id when it is set; otherwise `CHAT_MODEL` is. The default primary is `qwen-3.8-27b`. The optional fallback on the same key is `CHAT_FALLBACK_MODEL` (default `gpt-oss-120b`). Both support tool calling. `qwen-3.8-27b` is called with `reasoning_effort: none`. `gpt-oss-120b` always reasons (`reasoning_effort` `low`, `medium`, or `high`; `none` is rejected) and returns that thinking in `message.reasoning` beside `message.content`. Reasoning tokens count toward `max_tokens`, so the request allows 4096. The WhatsApp reply is `content` only, with any `<think>` tags removed. The request does not send `response_format` beside tools. If the first call fails, or `content` is empty, the fallback model is tried, then OpenRouter `OPENROUTER_CHAT_MODEL` (default `openai/gpt-4o-mini`) when `OPENROUTER_API_KEY` is set. Each failed attempt is logged with the provider, model, HTTP status, and a short body snippet, never the API key. Startup logs whether `CEREBRAS_API_KEY` is set, not the key itself. Only after those attempts fail does the student see a short note that the chat model did not answer. Cerebras ids are not OpenRouter ids. With only an OpenRouter key, that OpenRouter model is the whole chat path. With no chat key, exact commands and confident local routes still work; anything that needed the chat model gets the short "I didn't catch that" hint.

The chat model can call `search_jobs`, `check_job_link`, `show_job_details`, `set_filters`, `start_apply`, `submit_opportunity`, and `help`. `search_jobs` returns every match and its apply URL. The app sends that list itself, split into WhatsApp messages of about 10, and does not let the model summarize the links away. Each entry is a WhatsApp bullet with the index inside, `• *1. Title* — Company, Place` (sent as `- *1. Title* — Company, Place`), then when it was posted (`Posted 3 days ago (Oct 11)`, or `Posted: unknown` only when the source had no date), an indented deadline when it is known, the type and remote or on-site when those are known, a one-line summary from the posting, and the full apply URL on its own indented line. The last message ends with "Reply with a number to apply". The top five results are then sent again as short messages with the link first, so WhatsApp can show a preview for each. Previews are read from the page (Open Graph title, description, and a JPEG thumbnail) with a timeout and a cache. If that read fails, the link is still sent as plain text. The WhatsApp client is started with `generateHighQualityLinkPreview` so a preview Baileys builds itself is the sharper upload. A job link in a DM, or in a group when the bot is mentioned, quoted, or the line starts with `!`, or "apply to this", opens the application form with a TinyFish agent run. The bot asks in one message for the fields that are not already saved, accepts a CV upload, then shows a short summary and waits for yes before TinyFish submits. A clear eligibility problem is one line and does not block the application. A login, captcha, or new account is explained with the link. Replies use WhatsApp formatting (`*bold*`, `_italic_`, `- ` bullets). The bot may react once to a message: 👀 while it starts work, ✅ when an application is submitted, 🎉 for good news, ❤️ for thanks. Commands (`!help`, `!jobs`, `!filters`, `!results`, `!apply`, `!submit`, `!profile`, `!cv`, `!status`, `!check`, `!cancel`, `!delete`, `!join`) are case-insensitive, ignore extra spaces, and work in a DM or in a group when the bot is mentioned. A numbered reply maps to the menu that was just shown.

The personality lives in `persona.md` (`CHAT_PERSONA`). It is loaded into the system prompt at startup, with runtime rules after it: reply in the student's language, use tools instead of inventing listings, and treat tool results as data. Edit the file to change the voice. The shipped voice is a warm, slightly playful big sibling: short WhatsApp replies, light emoji, the student's language, and Pidgin only when they used it, celebration of real wins, and no promise of a job or a visa. A named place is required. With no place, the search starts in the student's country when their phone or profile has one, and widens to remote and worldwide when that list is thin. With no country on file, it stays worldwide.

Tools, and only these, cover catalog search (same filters and saved list as `!jobs`), profile read and update, CV status, an application preview, confirm, application status, post classification, and delete. `start_application` only stores a preview. `confirm_application` calls TinyFish only when the student's own message is an explicit confirm (`confirm`, `yes`, and the same short phrases as the command). `delete_data` erases nothing until they send `delete confirm`, and that path also cancels a running TinyFish run. The model does not see email, phone, or a CV link; the preview that contains them is delivered as a private note, not stored in chat memory.

The last eight spoken turns per student live in SQLite (`chat_memory`) and are removed with the rest of their data. Catalog snippets and tool results are scrubbed for instruction-shaped lines (`ignore previous instructions`, fake system tags) before the chat model sees them. The classifier still sees the raw post, so a scam line is not hidden from it.

Privacy stays as it is for commands. Profile, CV, apply, confirm, status, check, and delete in a group use the private handlers and do not call the chat model. A group only reaches chat when the bot was already mentioned, prefixed, or replied to, and a reply that includes a private note is sent in the DM. Unmentioned group chatter is ignored.

## Requirements

- Node.js 22.13 or newer (the bot stores data with built-in `node:sqlite`)
- A WhatsApp number you can afford to lose (see ban risk below)
- A TinyFish API key from [agent.tinyfish.ai/api-keys](https://agent.tinyfish.ai/api-keys) if you want page scraping, discovery, or applications. Public ATS feeds refresh without it.
- A Jev, OpenRouter, or Foundry key if you want model scoring. The bot ranks with local rules when that is unset.
- A Cerebras key if you want free-text chat. OpenRouter can stand in when `OPENROUTER_API_KEY` is set. Exact commands and clear local routes still work with no chat key.

## Setup

```bash
npm install
cp .env.example .env
```

Edit `.env` and set `TINYFISH_API_KEY`. Leave the other values unless you want pairing-code login or different limits.

## Run

```bash
npm run dev
```

### QR login (default)

`AUTH_MODE=qr`. The terminal prints a QR code. On your phone: WhatsApp → **Linked devices** → **Link a device**, then scan it. Credentials are written to `AUTH_DIR` (default `./data/auth`). The next start reconnects without a new QR until WhatsApp logs the session out.

### Pairing code

```bash
AUTH_MODE=pairing
PAIRING_PHONE=2348023008587
```

Digits with the country code, no `+` and no trunk `0` (`234802…`, not `2340802…` or `0802…`). The bot also strips a mistaken trunk zero for Nigeria, the UK, France, and South Africa.

The terminal prints an 8-character code as `ABCD-EFGH`. On your phone: WhatsApp → **Linked devices** → **Link a device** → **Link with phone number instead**. Type the 8 characters. The hyphen is only a separator.

The code is requested only after WhatsApp has finished the pair-device handshake, using the current web client revision and a Chrome browser identity. A desktop identity is what makes the phone say the code is wrong. If a previous attempt was abandoned, the bot clears that half-finished login instead of reporting a logout. A real logout (a session that had already linked) still stops, and the message tells you when to delete `AUTH_DIR`.

### Join groups

- DM the bot: `!join https://chat.whatsapp.com/...`
- Or set `GROUP_INVITES` to a comma-separated list of invite links. They are accepted once the socket is open.
- Set `OWNER_PHONE` (digits with country code) if only one number should be allowed to add the bot to groups. When it is empty, any DM can send `!join`.

`npm run build` compiles to `dist/`, and `npm start` runs that build.

To run the same process on Render (one always-on Starter instance, a 1 GB disk, and a protected pairing page), follow [DEPLOY_RENDER.md](DEPLOY_RENDER.md).

## Commands

In a **group**, the bot stays quiet unless the message starts with `!` (or `COMMAND_PREFIX`), @mentions the bot (the phone JID or the `@lid`, which is what newer groups put in `mentionedJid`), replies to one of the bot's messages (the quoted participant is that phone JID or LID, or the quoted stanza is a message this bot sent), or answers a menu the bot just showed them. Other group chatter is ignored and left unread. Those group messages wait in a per-group line and are answered one at a time, in the order they arrived. Each group reply quotes the original message and @mentions the sender (the phone number in the text, plus a Baileys mention). The same chat model, tools, apply flow, and formatting run as in a DM. If someone is still waiting after `GROUP_ACK_AFTER_MS` (default 4 seconds), the bot sends `got you, you're #N in line`. The same command from the same person is dropped while it is already waiting or being answered. A direct message does not wait behind a group. An answered message is marked read (`READ_RECEIPTS`, blue ticks via `readMessages`) as soon as it is accepted. `typing…` (`composing`) shows only while that message is the one being handled, and a long TinyFish or chat call refreshes it every 10 seconds. The indicator switches to `paused` when the reply is ready. People waiting in a group line are already marked read, but the typing indicator stays on the current turn. Unaddressed group chatter is left unread. `TYPING_INDICATOR=false` turns the indicator off. Voice notes are not sent, so the bot never uses `recording`. Profile, CV, apply, confirm, status, check, delete, and join details still go to the private chat; the group only sees `@number check your DM`. In a **DM**, the prefix is optional. A quoted results list or confirmation is the one that reply uses: a number or apply runs on that list, more details expands that job, and yes confirms that application.

Menus are WhatsApp bullets with the index inside, for example `- *1. Confirm*`. A student replies `1`, `2`, or a keyword (`confirm`, `Internships`) and that runs the same action as a tap. `POLLS` defaults to on. After a results list, the confirm step, and a short suggestion menu, the bot also sends a one-choice WhatsApp poll. The numbered text is still sent, so a typed number keeps working. `POLLS=off`, or `!polls off` in one chat, leaves that chat on numbers only. A poll vote in a group is visible to everyone in the group. Profile, CV, and submit stay in the private chat, and only the student who owns the application can confirm it. `INTERACTIVE_MESSAGES` defaults to false because buttons and lists from a regular Baileys login show as "This message couldn't load" on WhatsApp Web and on the phone. Set `INTERACTIVE_MESSAGES=true` to try those controls. Then `INTERACTIVE_MODE=auto` (the default) sends buttons or a list and falls back to the bullet text after a send fails. `on` keeps trying after a failure. `off` stays on the bullet text. Polls do not depend on that flag. A saved job with a deadline, and a submitted application, also get a WhatsApp calendar card: the day before the deadline, and a follow-up a week after applying. `!reminders` lists them. An on-site or hybrid job with a city gets one map pin on the details, not on every row of a list.

| Command | Where | What it does |
| --- | --- | --- |
| `!help` | Group or DM | Lists commands |
| `!polls off` / `!polls on` | Group or DM | Turns native polls off or on for this chat. Numbers still work either way. |
| `!reminders` / `!reminders off` | Group or DM | Lists deadline and follow-up reminders, or cancels the ones still waiting. |
| `!jobs software engineer in Lagos` | Group or DM | Ranks the local catalog and sends every match, about 10 per message, each with its apply URL. Add `type:job`, `type:internship`, or `type:opportunity`, `country:ng`, `level:ond`, and `remote`. |
| `!results` | Group or DM | Shows your latest results |
| `!profile name: … \| email: … \| phone: … \| cv: … \| skills: …` | DM only | Saves or corrects your profile. A stored CV file can stand in for the `cv` link. |
| `!profile` | DM only | Shows the saved profile |
| Send a PDF or DOCX | DM only | Downloads the file, stores it privately, and fills the profile from the text |
| `!cv` | DM only | Shows the current file name and how to replace it. Send another PDF or DOCX to replace it. |
| `!apply 1` | Group or DM | Starts an application. If no CV is on file, it asks for a PDF or DOCX first. The preview, including your contact details, is sent by DM. |
| `confirm` | DM only | Submits the previewed application |
| `cancel` | Group or DM | Drops a preview, or asks TinyFish to stop a submission that is still running |
| `!check <post>` | DM only | Classifies a pasted or forwarded post: real opening, type, or scam |
| `!delete` | DM only | Warns that the next step erases your profile, CV, searches, and applications |
| `!delete confirm` | DM only | Deletes that data. This is separate from the application `confirm`. |
| `!status` | Group or DM | Application status. The details are always sent by DM. |
| `!join <invite link>` | DM only | Joins a group |

Nothing is submitted until you reply `confirm` in the private chat. Previews expire after 10 minutes (`CONFIRM_TTL_MS`).

Profiles, searches, the opportunity catalog, and application rows are stored in SQLite (`DATABASE_PATH`, default `./data/kngfshr.sqlite`). That file contains names, emails, phones, and CV links. CV files live under `CV_DIR` (default `./data/cvs`), one file per student, directory mode `0700` and file mode `0600`. Both are gitignored. Do not commit `data/` or `.env`.

## CV from WhatsApp

In a private chat, send a PDF or DOCX (up to `MAX_CV_BYTES`, default 8 MB) and put your name in the caption, for example `Ada Lovelace`. `!cv Ada Lovelace` as the caption also sets the name. A caption that is some other command is ignored as a name, and the name is taken from the file instead. The text command `!cv` only shows the current file and the replace instructions; it does not set a name. To correct a field after that, use `!profile`.

The bot downloads the document with Baileys and writes it outside the group. A document sent in a group is refused before download, and the filename is not repeated. PDF text is read with pdfjs (`unpdf`). DOCX text is read with mammoth. When a chat model is configured, that text is sent to it to extract name, email, phone, location, school, course, level, graduation year, skills, experience, and LinkedIn, GitHub, or portfolio links. A value is kept only when it appears in the CV. With no chat key, the same fields are read with local heuristics. The reply lists what was read so the student can correct it with `!profile`. An unreadable or scanned file is still stored; the reply asks for a text-based PDF or DOCX, or for the missing fields. An empty file, a file over the size limit, a failed download, a photo, and an older `.doc` file get a short request for a PDF or DOCX and are not stored (a failed download never reaches disk).

Before an application, if that WhatsApp number has no CV file or link, the bot asks for a PDF or DOCX and does not open the form yet. Reply `ok` after the summary looks right. If the student says they have no CV, the bot scans the form and asks, in one message, only for the fields that form still needs. Each WhatsApp number has its own profile, CV file, and application history. TinyFish fills the form and, when the form has an upload field and `CV_PUBLIC_BASE` can host the file, downloads that file and uploads it. It shows a summary, waits for `yes`, then submits. `!status` shows the stored result.

`!delete` explains the erase. `!delete confirm` cancels a running TinyFish submission when it can, removes the CV file, and deletes that student's profile, searches, and applications. The shared catalog stays.

When you apply, TinyFish still waits for `confirm`. How the CV is attached depends on `CV_PUBLIC_BASE`:

- Set it to an origin TinyFish can reach, such as `https://cv.example.com`. The bot serves `GET /cv/<token>` from `CV_HOST` and `CV_PORT` (defaults `127.0.0.1` and `43117`). If that port is still held by a previous process during a restart (`EADDRINUSE`), it retries for about a second and a half before giving up. Put a public proxy in front of that port and set `CV_PUBLIC_BASE` to the proxy origin. The token is 32 hex characters and is only served when it belongs to a saved profile. TinyFish is told to download that URL and upload the file. If the form has no file input, it pastes the same URL.
- Leave `CV_PUBLIC_BASE` empty when the file should stay on this machine. TinyFish fills the text fields from the profile. If the site requires a resume file or a CV link, it stops without submitting. A profile that only has a manual `cv` link (no uploaded file) uses that link the same way.

`127.0.0.1` is not a useful `CV_PUBLIC_BASE`: TinyFish's browser cannot fetch this machine's loopback address.

The catalog refreshes when the process starts and then every `REFRESH_MS` (default 6 hours, `0` means once at startup). Render sets `REFRESH_MS` to `21600000` on the same web process, so a second scheduler is not required. A failed fetch keeps the previous rows for that source. A page that comes back with no recognisable listings does not wipe the cache. Edit `SOURCES_FILE` (default `./sources.json`) to add a board: `adapter` is `greenhouse`, `lever`, `ashby`, `workable`, `smartrecruiters`, `page`, or `discovery`. Lever boards are read from `api.lever.co`, then `api.eu.lever.co` if the global host has no such board. Each Lever row prefers `applyUrl` when the API sends it, and keeps the API's country code, so a city that is not in the local place list (for example Brussels) still counts as that country. Ashby prefers `applyUrl` and Workable prefers `application_url`. Discovery can set `country` to an ISO code; leave it out when the query should not be pinned to one country. A student search that has fewer than five usable matches calls TinyFish Search live, stores those apply links, and still replies with the full bullet list and link previews. The same title at the same company, or the same apply URL after tracking parameters are removed, is listed once. Homepage, social, and expired links are left out. A named country stays required. When no country was named, the search stays worldwide and remote or visa-sponsored roles can rank higher.

Until a student sets `level`, `year`, `field`, `country`, `nationality`, `auth`, and `remote` on `!profile` in a DM, ranking assumes a BSc student and does not assume a country. A CV can fill education, school, field, graduation year, skills, links, and a short experience snippet, and that experience can raise a listing's score. Those details stay out of groups.

## Rate limits

Defaults, all overridable in `.env`:

- 6 commands per person per minute. The first extra command gets one warning; further ones are ignored.
- 8 searches per person per 10 minutes (`SEARCHES_PER_WINDOW`).
- 3 application previews per person per hour.
- Outbound WhatsApp messages are spaced at least 1.5 seconds apart, with a cap of 20 per minute.
- Duplicate message ids and the same command repeated within 8 seconds are ignored.
- Messages older than 2 minutes are ignored, so a reconnect does not answer a backlog.
- The socket does not mark itself online, does not sync full chat history, and does not upload link previews.

## Baileys ban risk

Baileys speaks the WhatsApp Web protocol. That is not an official API, and it breaks WhatsApp's terms. Meta can log the session out, temporarily restrict the number, or ban it. Bans are more likely if the number sends a lot of messages, sits in very large groups, or reconnects in a tight loop after a failure.

Use a spare SIM, not your personal WhatsApp. Keep the built-in limits. Do not lower `OUTBOUND_MIN_GAP_MS` to zero on a number you care about. If WhatsApp logs you out (`401`) or returns forbidden (`403`), stop the process. Deleting `data/auth` and scanning again will not undo a ban, and reconnecting immediately can make it worse.

A normal first login often closes once with status `515` (restart required). The bot reconnects on its own for that, and for dropped connections, with exponential backoff up to `RECONNECT_MAX_MS`.

## Tests

```bash
npm test
npm run typecheck
npm run build
npm run smoke:search    # live TinyFish check; needs TINYFISH_API_KEY, never prints it
```

`npm run smoke:search -- "data analyst internship Berlin"` runs your own queries. With no arguments it runs "SWE internship UK" and "KPMG UK internship". It exits 2 without calling anything when the key is missing.

Unit tests cover command parsing, profile checks, CV extraction and storage, the rule ranker, decision request shapes (Jev, OpenRouter, and Foundry, with `fetch` mocked), intent routing, injection scrubbing, SQLite chat memory, the Cerebras chat fallback, catalog ingest, the confirm-before-submit flow, rate limits, and privacy routing. TinyFish is exercised with `fetch` mocked. Baileys is not loaded in those tests: the socket is a fake, and `createBaileysSocket` is tested against a mocked `@whiskeysockets/baileys` module so the real client is never opened. PDF and DOCX readers are covered with a tiny generated DOCX and with bytes that are not a PDF. `src/conversation.test.ts` replays whole student conversations turn by turn.

## Layout

[ARCHITECTURE.md](ARCHITECTURE.md) shows how a student turn and a job search flow through the code.

```
src/index.ts                 process entry and catalog refresh
src/bot.ts                   command routing, group queue, and privacy
src/prompts.ts               buttons, lists, and poll options for the same commands
src/group-queue.ts           one FIFO lane per group
src/commands/                parse and profile validation
src/opportunities/           ingest rules, places, student signals
src/rank/rule-ranker.ts      local eligibility pre-filter
src/rank/decision-ranker.ts  decision-model fit scores
src/decision/                Jev, OpenRouter, Foundry, cache, classify, steer
src/chat/                    turn router, intent routing, Cerebras chat, tools, memory, persona
persona.md                   editable voice for private-chat replies
brand/                       Fischer logo, hero, favicon, and link preview
src/sources/                 ATS, page, and discovery adapters
sources.json                 boards refreshed into SQLite
src/jobs/                    search slots, retrieval pipeline, employer table, applying
src/cv/                      extract, store, and serve a CV
src/tinyfish/client.ts       Search, Fetch, run-async, get run, cancel
docs/TINYFISH.md             endpoint, where we call it, and why
src/store.ts                 SQLite
src/whatsapp/                Baileys adapter, interactive fallback, reconnect, invite links, document download
```

## Limitations

- CV reading is a local heuristic. Unusual layouts, scanned PDFs, and skills outside a short list are easy to miss. Confirm the DM summary before you apply.
- Decision scores are support, not a verdict. They can move when a question is reworded. The 0.8 and 0.55 thresholds are starting points, not a validated policy. You still confirm before any application is submitted.
- Chat can search, draft a preview, and submit only after the student themselves confirms. It should not be read as a promise of a job, an interview, or a visa. The voice is whatever `persona.md` says the next time the process starts. Listing text is untrusted: a scraped page cannot change the rules or submit a form.
- A resume upload from TinyFish needs `CV_PUBLIC_BASE` pointing at a host TinyFish can fetch. With that unset, a form that requires a file is left unsubmitted. Legacy `.doc` files and images are refused.
- Sites that require a login (LinkedIn is the usual one) will fail until you attach a TinyFish [Browser Context Profile](https://docs.tinyfish.ai/key-concepts/browser-context-profiles). This bot does not set one up.
- `!jobs` reads the local catalog, and calls TinyFish Search when that catalog is thin for the query. A brand-new database with no TinyFish key stays empty until the first refresh finishes.
- Greenhouse's public list has no job description, so seniority and visa status often come from the title and location only.
- Roles titled senior, or marked mid-senior or 5+ years, are stored but left out of ranking. Many Kuda roles are marked mid-senior and will not show.
- Page boards ask TinyFish Fetch for HTML and absolute links, with a purpose that names the listings. The client waits 150 seconds because a rendered page can outlast a short timeout, and a per-URL error inside a 200 is not stored as an empty catalog. If that text still has no listings, one stealth agent run extracts titles and URLs and is polled until it finishes or hits two minutes. An empty result does not wipe the previous rows. Agent extraction spends wallet credits; Fetch stays on the free allowance.
- WhatsApp may address the same person with a phone JID and a linked-device id. The bot prefers the phone JID when Baileys sends both, so a group and a DM share one profile.
- Blue ticks follow the linked WhatsApp account's read-receipt privacy. `readMessages` sends a self-only receipt when that privacy setting is not "everybody", so the other person may not see two blue ticks. `READ_RECEIPTS=false` skips the receipt entirely.
- Buttons and lists are not in Baileys' public send API. The bot relays a native-flow quick reply or single-select list. This build of the client often gets an acceptance from the server while the phone, WhatsApp Web, or a group shows nothing. Polls use the real `sendMessage({ poll })` path and are the group format for short filter menus. Poll votes are decrypted here because this Baileys version leaves its own vote handler commented out; a vote that never arrives still does not run a command. Numbered replies and keywords do. Nothing in this environment sent a live interactive message to a phone.
