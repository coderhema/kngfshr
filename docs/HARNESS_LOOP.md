# Nightly search harness

The harness proposes a small search patch, checks it on a tuning set, and keeps it only when a held-out set does not get worse. It never submits an application and it never reads or writes a secret.

## Query sets

`data/eval/tuning-queries.json` and `data/eval/heldout-queries.json` are disjoint.

Tuning: Bloomberg jobs, Bloomberg London internships, Meta software engineer, Stripe software engineer, Shell engineer, Flutterwave, software engineer internship.

Held-out: Google software engineer, Deloitte consultant, JPMorgan data science internship, YC startup software engineer, NVIDIA internships, Spotify engineer, Airbnb software engineer, KPMG consultant.

## What a proposal may change

NVIDIA NIM (`NVIDIA_API_KEY`, `HARNESS_MODEL` or `NVIDIA_MODEL`, otherwise `nvidia/nemotron-3.5-super-vl-120b-a12b`) returns one JSON object. Zod checks it. A patch may only write:

- `data/board-rows.json` — employer board rows
- `data/employer-names.json` — extra employer names
- `data/include-domains.json` — extra `include_domains` hosts
- `data/search-sources.json` — extra source hosts
- `data/search-thresholds.json` — `recencyDays` (7–60), `relevanceCutoff` (2 or 3), `fanoutLimit` (1–80)
- `data/eval/query-templates.json` — search phrase templates

`recencyDays` cannot go above 60 and `relevanceCutoff` cannot go below 2, so the patch cannot loosen recency or title match. Named-company and location checks stay in code. A `files` entry outside that list, or any other JSON key, is rejected before the gate looks at scores.

Search reads those data files when they exist. `HARNESS_DATA_DIR` points a re-run at the temp copy.

## Nightly steps

`npm run harness:nightly` runs `npm run eval:search -- --set=tuning --json-out=...` and the same for `heldout`. A failure is `kept=0`, `%relevant` under 70, or at least 5 company or link drops. The model proposes a patch. The patch is applied on a temp copy and both sets run again.

Accept only when the held-out aggregate does not drop and the tuning aggregate improves. The aggregate is the share of queries with `kept>0`, the mean `%recent`, and the mean `%valid`. Tuning improves when at least one of those three rises and none fall.

Accepted runs record branch `harness/nightly-YYYYMMDD` and a before/after markdown table. Set `HARNESS_OPEN_PR=1` to create that branch and commit the data files. Rejected runs write `artifacts/eval/rejected-YYYYMMDD.md` with the reason.

## Offline check

`npm run harness:nightly -- --dry-run` uses `src/harness/fixtures/dry-run` and does not call NVIDIA NIM or git.

## Render

`render.yaml` has a cron named `kngfshr-harness-nightly` whose start command is `npm run harness:nightly`. It is not a second web process and it does not log into WhatsApp.
