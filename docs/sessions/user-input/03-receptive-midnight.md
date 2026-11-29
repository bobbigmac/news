---
devin-sessionlog: user-input
session_id: receptive-midnight
session_title: "receptive-midnight"
created: 2026-11-29 05:32:26 UTC
last_activity: 2026-11-29 06:00:05 UTC
entries: 4
---

# receptive-midnight

**Only the user's verbatim input.** Machine messages live in the peer transcript file.

*Edits stick: dedupe keys on the `<!-- r:N m:ID -->` marker lines, not the text. To remove an entry permanently, delete its body and change its marker to `<!-- devin-sessionlog:removed m:ID -->` — deleting the marker outright lets backfill re-add it.*

---

<!-- r:0 m:hook:ef0854bd-a637-42db-a25f-0ef1c0c28549 h:8853b426 -->
### 2026-11-29 05:32:26 UTC

<project_context name="Dense headline digest by source and relation groups in a ZIP file">
The following are summaries of other sessions in this project. Each <session> block has a "title" attribute (the session's name) and contains a <summary> of the work done in that session. Use this as background context — it is not necessarily related to your current task.

<session title="Dense headline digest by source and relation groups in a ZIP file">
<summary>
## Overview
The main task was to make ingestion faster and more resilient by splitting work across six daily scheduled runs, while retaining rollover-safe processing and validating the new path against CI. The changes were committed and pushed; the next scheduled run was expected to provide the first production test of the updated ingestion flow.

## Key Details & Breadcrumbs
- **Commit and push:** Commit `26f9c13` (`smaller bites, more often: 6 fast capped runs/day`) was pushed to `origin/main`. A prior `docs` commit was also pushed during the work. The working tree was clean before the final implementation commit.
- **Six scheduled runs:** `.github/workflows/deploy.yml` now schedules runs at `05:47`, `08:53`, `11:37`, `14:41`, `17:53`, and `21:29 UTC`. `RUNS_PER_DAY` is set to 6, `FETCH_SCHEDULE=1` enables the post-predictor schedule, and `src/post-predictor/schedule-config.json` uses the same slots.
- **Rollover-safe summarisation:** `scripts/summarise.js` now scans the persistent story store for unsummarised stories, rather than relying only on `raw-new.json`, which is overwritten each fetch. It processes newest-first with a default cap of 120 stories per run; deferred stories remain eligible for later runs.
- **LLM throughput controls:** Added a 30-call per-run backstop, with singleton screening squeezed before core copy work; bounded worker-pool concurrency defaults to 3; prompts are capped at 1,000 characters per story while stored article text remains intact. A no-op update path avoids LLM calls when a cluster receives zero new stories.
- **Miscluster correction:** Batch and solo copy prompts can return advisory `misclustered` story indices. Parseable ejections are removed from the cluster and left unsummarised so they can be reclustered later. The verification run ejected six stories; examples appeared to be genuine separations such as M62/M1 closures from an M8 closure cluster.
- **Timing instrumentation:** Run logs now include embedding, clustering, LLM, and total durations, plus deferred-story and miscluster-ejection counts.
- **Post-predictor foundations:** The vendored post-predictor was adapted to news clocks and feed scheduling. `cache/source-history.json` stores durable publication history; `cache/feed-yield-log.json` and `cache/fetch-scheduler-state.json` record delivery/yield evidence. The scheduler uses clock profiles, affinity, and a daily fetch floor; `FETCH_SCHEDULE=1` gates its use.
- **Cache/feed health:** Embeddings were sharded into 16 files and rounded to four decimals; dead embeddings are pruned after summarisation. Machine-state JSON writes are compact. Added `scripts/cache-audit.js` and `npm run audit`. CNN feeds, ESPN and Positive News were disabled after audit; Quanta’s feed URL was corrected. Fetch calls now have hard timeouts and phase logging after a scheduled fetch stalled.
- **Editorial preferences:** Ingestion is lossless. The digest has no injected editorial filter; category hiding and muted words are personal client-side settings. GitHub and local `REJECT_*` settings were removed. The muted-words setting sits beside Watch Words.
- **Other recent work:** Corrected dead or invalid tree keys, expanded the favicon sprite, built the measured-source page and numerical analyses, and added the new-source expansion pool. The user requested these as part of the broader work, but the current immediate verification is the scheduled ingestion flow.
- **Verification before the final push:** The suite reported **133/133 tests passing**. A live local verification run processed 60 stories and recorded about 35 solo LLM calls in 170 seconds, with the overall run around seven minutes. It also exposed and fixed the zero-new-story LLM waste case.
- **Immediate monitoring expectation:** The final response noted that the next scheduled slot was expected in about 19 minutes at `05:47 UTC`. Its actual outcome was not yet shown in the trace. Watch for run duration, cron delay, deferred-count drainage, miscluster ejections, and new sports stories entering the digest.

## Current State
- The requested changes have been committed and pushed to `main`; no further actions were shown after the push.
- The next step is to inspect the scheduled GitHub Actions run and confirm that fetch, summarisation, cache-save, and deployment complete under the new six-slot flow.
- If the run fails or is delayed, inspect its per-phase timing logs; do not infer that feed fetching itself is stalled without checking the new phase instrumentation.
</summary>
</session>
</project_context>

take a look at docs/broadsheet-structure and compare its suggested structure to our categories. I'm thinking about adding a "reader-mode" that literally treats it like a real broadsheet but that drops-out stories you already read, so it doesnt matter if you read it daily or weekly, all the news you care about is there, but you can just flip through sections on a single fullscreen/full-viewport readermode. This shouldn't replace our existing ui, but will be at /reader-mode/ as a peer client

---

<!-- r:0 m:hook:670fe58a-ac8b-4318-b431-d3271d835473 h:6c6c90dd -->
### 2026-11-29 05:33:43 UTC

take a look at docs/broadsheet-structure and compare its suggested structure to our categories. I'm thinking about adding a "reader-mode" that literally treats it like a real broadsheet but that drops-out stories you already read, so it doesnt matter if you read it daily or weekly, all the news you care about is there, but you can just flip through sections on a single fullscreen/full-viewport readermode. This shouldn't replace our existing ui, but will be at /reader-mode/ as a peer client that shares the same dataset, but reimplements some features as needed to better support a more page-by-page-like experience, that also translates well to zooming to read (more like a comic reader that shows headlines with very short text, and pulls up story full summary (since we don't have full text in most cases, but the underlying rss does soemtimes provide one).

---

<!-- r:0 m:hook:8e079224-0d72-4a70-9792-93562cc8a6cf h:68a08bf9 -->
### 2026-11-29 05:54:59 UTC

write up thorughly as projects/news/TODO_ReaderMode.md we can tweak our categorisation/ingestion pipeline to target these closer (cos we already ask for tags that fit various mainstream taxonomies and connect those dots via index/lookups anyway, with story content as good auto-hints to support it when needed). I don't want to build it yet, but do want a thorough implementation plan that understands our systems as the TODO_ReaderMode.md file. It will also get images on key pages, for example, because it will be more useful in gud.tools/reader than it is under the bobdavies in-dev project

---

<!-- r:0 m:hook:560f46d6-9f9e-495a-840a-06d56a7bc057 h:00904428 -->
### 2026-11-29 06:00:05 UTC

you don't need to hyperforcus on gud-tools, focus on needs of the news/reader-mode, I'll think about better integration later

---

<!-- devin-sessionlog:end -->
