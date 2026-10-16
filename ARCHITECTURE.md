# Architecture

kngfshr is one Node process. WhatsApp messages come in, every student turn goes through one router, and every search goes through one retrieval pipeline.

## A student turn

```
WhatsApp message (src/whatsapp)
  -> KngfshrBot.handle (src/bot.ts)
       document -> CV intake        voice note -> transcribed, then treated as text
       quoted reply of a stored list or preview -> quoteCommand -> apply N / details / confirm
       otherwise -> decideInbound (src/commands/parse.ts) -> Command
  -> rate limit, per-chat lock, group queue
  -> KngfshrBot.run(command)
       !jobs, !apply N, confirm, !profile, !help, ...  -> their handlers
       unknown (free text)                              -> freeText
```

Quoted replies don't have their own handler. `quoteCommand` turns a quote of a results list or an application preview into the same `apply`, `details`, or `confirm` command that typing would produce. Any other quote is read as free text, and the chat model sees the quoted text.

### Free text: one ordered plan

`freeText` collects the facts. `planTurn` (`src/chat/turn.ts`) picks exactly one plan, so the order lives in one place:

```
keep -> application intake answers -> job link / "apply to this" -> forwarded post
     -> blank -> "yes" to a wider search the last miss offered -> greeting
     -> interview or new-job moment -> slot memory
```

Slots come from `extractSlots` (`src/jobs/slots.ts`), a deterministic parser that reads any word order and several languages: role (SWE, SDE, PM, DS, ML and synonyms), location, workplace (remote, onsite, hybrid), stage (internship, full-time, part-time, contract, graduate, apprenticeship, open source), company (a known employer, `@name`, or a name after "at"), and pay in any currency (`src/jobs/pay.ts`). When the parser finds nothing and the text still reads like a search, `modelSlotReader` (`src/jobs/slot-model.ts`) asks the chat model for the same slots as structured JSON, with a 4 second limit. Its answer is validated against the role, place, and employer lists, and the parser wins any conflict.

The slot memory is `advanceSearch` in `src/jobs/search-draft.ts`. It merges the turn into the remembered draft, newer values overriding older ones. A role or company named more than 45 minutes after the last turn starts a fresh draft, so old slots don't leak in. Then it returns one of four answers:

| Answer | Meaning |
| --- | --- |
| `search` | Enough is known, a wildcard was sent, or the question was already asked. |
| `ask` | Nothing usable is known. It asks one question and marks the draft `asked`. |
| `menu` | The student named a company but no role. It shows the function list. |
| `pass` | Not a search turn. |

Rules the slot memory enforces:

- A wildcard ("any role", "all locations") clears only its own slot.
- The clarifying question is asked at most once per draft. A second vague answer searches what is known.
- A role or a company is enough to search. No place, and no country on the profile, means worldwide. A phone or profile country is the first pass, then the search widens when that list is thin.
- Profile fields rank results. They are never hard filters, and this turn's slots override them.
- If the chat model asks for a slot that is already known, or says it is searching without calling the tool, the bot runs the search itself.
- While a search is running, a new message gets "Still on it" instead of a second search.

On `pass`, `planUnderstood` routes the intent. It sends a confident command to `runIntent`, sends open talk to the chat model (`src/chat/converse.ts`), and moves a private action asked in a group to a DM. The chat model's `search_jobs` tool calls the same slot merge and the same search service.

Every turn returns one reply. A reply is written in the student's language (`detectLanguage`), and dates and the daily limit use the student's time zone (`quotaZoneFor`). The owner stays on Lagos time.

## Job retrieval: one pipeline

```
slots (SearchDraft)
  -> runStudentSearch (src/jobs/student-search.ts)
       merge saved filters from this session, save the draft, rate limit
       45 s budget: past it, reply "slow" now and send the list when it lands
  -> findRankedListings (src/jobs/find.ts)
       1. rank the stored catalog
       2. no named place and no named company, with a phone or profile country:
            first pass uses that country; fewer than 5 matches widens to remote and worldwide and says so
       3. fewer than 5 matches -> one fan-out, shared 25 s budget, at most 4 TinyFish searches in flight:
            company careers page first (TinyFish Search with include_domains on the employer's host)
            open ATS boards for that company (Greenhouse, Lever, Ashby, SmartRecruiters)
            LinkedIn public posts
            Indeed, Glassdoor, Wellfound, and a Google Jobs style query
            the plain student query
          a source that misses the deadline is dropped; the rest are merged
          -> hard-filter a named company -> normalize into the catalog -> rank again
       4. RuleRanker.eligible: hard filters for company, location or country, type, level,
          role, 2026 or confirmed open, deadline not passed, and remote only when the posting says remote
       5. dedupeRanked: one row per opening. The same apply URL, the same title at one company,
          or the same title, city, and requisition id. The company's own link wins (employers.ts),
          then ATS, then job boards, then others, then LinkedIn
       6. preferStated: onsite drops remote-only rows, hybrid sorts first, and pay ranks
          rows that state pay. Rows with no stated pay stay unless the student insisted.
       7. newest first
       A cut source with a list already in hand adds "Still checking more sources."
  -> nothing matched -> broaden once (city to country, drop level, workplace, soft pay)
  -> save the list (secrets scrubbed) -> "Looking for: ..." echo line + formatListingMessages
       profile tip appended once ever per student
```

On a miss, the reply is honest. Any wider search it offers is saved on the draft, so a bare "yes" runs that search. A source error is logged and becomes a miss reply, so a turn never ends silent.

TinyFish (`src/tinyfish/client.ts`) follows docs.tinyfish.ai: the `X-API-Key` header everywhere. Search has a 10 s timeout and a local cap of 28 calls a minute (the limit is 30). A posting is read with Fetch before any agent run. Agent runs use `max_duration_seconds` and are polled with `screenshots=none&html=none`. A COMPLETED run whose result says the site blocked it is treated as a failure. [docs/TINYFISH.md](docs/TINYFISH.md) maps each endpoint to the call site.

Before the list is sent, each opening is checked with HEAD or a short GET. A 200, or a redirect that still lands on a posting, is kept. The employer's careers or ATS URL wins over an aggregator or LinkedIn. Tracking parameters are removed. A 404, a 410, a soft 404, or a careers, home, or search index is dropped, and that catalog row is deactivated.

Employer hosts, ATS slugs, and alias names live in one table: `src/jobs/employers.ts`.

## Applying

- `apply N` inspects the form and shows a preview. Nothing is submitted until the student replies confirm.
- Each student gets two confirmed submissions a day, counted in the student's own time zone.
- TinyFish runs the agent submit, the browser filler, page reads, and proof screenshots. See [docs/TINYFISH.md](docs/TINYFISH.md).
- Steel is used only for a live sign-in page and filling on that same session. With no `STEEL_API_KEY`, a login wall gets the guided handoff: the link, the saved answers, and the CV.

## Tests

- `src/conversation.test.ts` replays the Goldman Sachs and Bloomberg transcripts and the multi-turn slot cases. Every turn is checked for one reply, no refusal, no placeholder, and no repeated link.
- `src/replay.test.ts` replays the live WhatsApp transcript with a scripted chat model. It covers multiple questions, the false "Searching now", the hang, lost slots, SWE read as a company, stale profile fields, and isolation between students.
- `src/jobs/slots.test.ts` checks every word order of the KPMG example, plus case and multilingual tables.
- `npm run smoke:search` calls the real TinyFish Search when `TINYFISH_API_KEY` is set, and prints counts, latency, and source hosts. It never prints the key.
- `src/testing/bot-harness.ts` holds the shared fakes. It is excluded from the build.
