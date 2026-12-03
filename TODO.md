# TODO

## Backlog: compact measured-card property names

- [ ] Rename or compact the measured-card data properties in a future export update. Names such as `data-axis-time-place-anchor-adjusted-points` repeat across every card and inflate the static HTML; any shorter encoding needs the renderer, enhancement script, and tests updated together.

## Backlog: expansion-pool sources with no usable feed (2026-11-28)

Revisit these from `.working/source-expansion-pool-2026-11-28.md` in future passes:

- [ ] AppleInsider — `/feed/` 403s curl but exists; needs browser-verified fetch or acceptance of the bot-filter (do not work around it in prod).
- [ ] Mayo Clinic News Network — `/feed/` 403 to curl.
- [ ] Greek Reporter — `/feed/` 403 to curl.
- [ ] Denver Post — 403 sitewide.
- [ ] LancasterOnline — feed rate-limits (429).
- [ ] AuntMinnie — rss.aspx 403.
- [ ] 247Sports, Warhammer Community, PhoneArena, Times Higher Education, united24media.com, PistonHeads — no public feed found at all.
- [ ] Forbes — killed public RSS; monitor whether it returns.
- [ ] US local TV tail (wral, kob, koat, wlwt, ktvn, local12, cnycentral, channel3000, ksl) — network affiliates with inconsistent/absent feeds; revisit individually if wanted.
- [ ] SB Nation pattern (`host/rss/index.xml`, verified on two sites) — covers ~30 team-community sports sites if sports depth is ever wanted. NOTE: `REJECT_CATEGORIES=Sports` currently discards all sports stories at ingestion — the wired sports feeds (SI, Bleacher Report, ESPN, MLB Trade Rumors, the-race, crash.net, actionnetwork) are being filtered out by design. Decide: drop the sports feeds, or narrow the reject filter.

## Backlog: reoptimise pipeline throughput for the expanded source set

The ingestion surface roughly doubled on 2026-11-28 (uklocal/sports/digital groups,
~69 feeds, ~2,600 items per fetch). OpenRouter call volume per run now scales with
a much larger backlog, and we will hit limits: slug preflight chunks, singleton
screening batches and cluster copy all compete for the same slow free-tier budget.
Ideas to evaluate together, not piecemeal:

- [~] **Move to ~6 runs/day with better segmentation** — IMPLEMENTED 2026-11-29
  (6 off-beat crons, capped store-scan input with rollover, parallel LLM pool,
  prompt truncation, advisory miscluster ejection — see AGENTS.md "smaller bites").
  Remaining open design problems from the original analysis:

  - **Cluster reintegration across run boundaries.** More, smaller runs mean the
    same event routinely arrives split across 2-3 runs: run N's singleton must
    merge into run N-1's cluster. Current reintegration is centroid-similarity
    matching (>= 0.62) plus slug matching — but centroid matching is the diagnosed
    snowballing defect (mega-clusters absorbing unrelated stories). Segmentation
    done properly probably requires the clustering redesign first: replace centroid
    matching with strong pairwise linkage to recent member stories (e.g. max
    pairwise >= 0.75 within a short time window) and let slug matching (precise,
    explicit) do more of the cross-run merging work. The pass-1 slug cache already
    makes slugs cheap and stable per-story.
  - **Batching efficiency loss.** Screening batches 50 singletons/call and cluster
    copy batches 5 clusters/call — small increments mean underfilled batches, i.e.
    MORE calls per story, not fewer. Options: deferral windows (hold singleton
    screening/copy until a batch fills or max N hours old — cheap stories wait,
    important ones shouldn't), tiered urgency (multi-source events get copy now,
    singletons queue), or accept the cost inside the headroom.
  - ~~**Scheduler realities.**~~ DONE: 6 slots at odd minutes (05:47/08:53/11:37/
    14:41/17:53/21:29 UTC), aligned to publish peaks. Measure cron lag again after
    a week — lighter runs should be deprioritised less.
  - **cancel-in-progress collisions.** More runs = more windows in which a code
    push kills an ingestion mid-flight. Consider splitting concurrency groups
    (ingestion vs deploy) or making push-runs not cancel scheduled ones.
  - **Cache save races.** Orphan force-push per run is fine while the concurrency
    group serializes runs, but revisit if that ever changes.

- **Per-source publication clocks + affinity-aware fetch scheduling** (user
    direction 2026-11-29): the post-predictor port (src/post-predictor/) now runs
    verbatim on the corpus — but its civil cadence projection (daily/weekly/
    monthly) is the wrong frame for news: sources publishing many times daily
    autocorrelate at every multiple-of-days lag, producing artifact 'weekly'
    projections (BBC: cadence 7 minutes, yet projected 'Friday 16:00'). The
    valid machinery underneath: circular release-time statistics, cycle-phase
    clustering, queue/tier infrastructure. Adaptation direction:
    - Drive hour-of-day profiling directly (fold at DAY/WEEK cycles), discard
      civil cadence projection for sub-daily sources.
    - Precision-artifact detection first: date-only midnight stamping means no
      time information exists at all; CMS hour-rounding smears shapes. Per-source
      trust gating before any targeting conclusions.
    - cache/source-history.json now records datetime+url+headline-stub for every
      ingested story, NEVER culled (wired in fetch-news.js, backfilled 12,010
      entries) — the long-horizon dataset clocks are learned from. Web-scraped
      sources in future convert to the same standard shape at ingest.
    - Co-cluster affinity extracted (.working/post-predictor-cache/news-affinity.json):
      664 multi-source clusters, 7,044 source pairs. BBC×Guardian 109 shared
      clusters, eurogamer×kotaku 78 — real structure to exploit.
    - Scheduling design targets (user): tunable windowing balanced against CI run
      frequency; per-source deferral (weekend-only, obits-only, never-clusters);
      co-scanning groups — sources that regularly cluster together should be
      ingested at the same time, especially when a common story is detected;
      "how much do we care if each source is up to date" as an explicit per-source
      weight. More days of accumulated source-history will sharpen all of this.

  - **Cluster-graph as the baseline model** (user direction 2026-11-28): model
    clustering as a graph — stories as nodes, typed weighted edges — rather than
    embedding blobs + centroid reintegration. Design notes:
    - Edges are heterogeneous: embedding similarity is one signal among several.
      Cheap local pre-signals can seed membership before/regardless of embeddings:
      shared topic slug, shared entities (compromise NER already extracted),
      keyword/tags overlap, same-series URL paths, text-metrics similarity, time
      proximity (embeddings are time-blind; news events are not).
    - Membership attaches by strong linkage to individual members, never to a
      fuzzy centroid — kills the snowballing feedback loop structurally.
    - Multi-pass strays: first pass forms confident clusters, later passes relax
      thresholds to sweep orphans — either attaching them or forming small clean
      clusters. Orphans are cheap (singletons render fine); false merges are
      expensive (poisoned copy, snowball absorption).
    - LLM self-correction: batch/solo copy prompts already read every member
      story, so a small addition — "also return ids of stories that don't belong
      in this cluster" — costs almost nothing and produces a misclustered-ejection
      feed. Ejected stories re-enter the stray pool for the next pass.
    - Accepted tradeoff: more orphans than today. But today already has the worst
      of both — very few very large clusters absorbing the most-connected stories
      while similar stories stay separated anyway. Graph linkage inverts that:
      clean singles plus correct merges.
    - The existing oversized digest clusters (229-story GTA blob etc.) become
      re-splittable under the same model: re-cluster their members pairwise rather
      than trusting the inherited blob.

- [ ] Offload pipeline parts to local LLM-agent work instead of OpenRouter, the way
  gud-tools/podcasts handles checks: dev-run passes that write keyed cache artifacts
  (the slug cache + singleton-screening merge paths already support this — pass-1
  proved the shape with 1,982 stories screened externally).
- [ ] Post-predictor-style prioritisation (cf. podcasts repo) — but note the pressure
  shapes differ: a podcast publishes a few times a week so prediction primarily saves
  wasted polls, while news sources publish many times a day, so here the win would be
  predicting *which* items become multi-source events worth cluster copy versus
  staying singletons — deciding where scarce LLM copy budget goes, not when to fetch.
- [ ] Decide the role of `scripts/text-metrics.js` per-article decoration in this:
  cheap local scores (curiosity/evidence/event) could pre-rank stories so LLM copy
  budget goes to high-value clusters first and low-value singletons never consume calls.

## Future features


- [ ] Source/category roundups: after the normal run has finished batch/solo cluster summaries, consider a second pass that identifies recurring low-value story patterns by source or category (for example, repeated outrage framing) and uses one consolidated OpenRouter call to flag or resummarise those groups. Needs design before implementation.
- [ ] Keep `src/trees/` JSON datasets maintained: add newly-seen hosts/subjects to curated branches and deepen any allocated branch that grows well past its target group size. Revisit `src/trees/profiles/` research notes as sources accumulate.

## Paused: taxonomy research

- [ ] Identify established/mainstream/widely-known reference taxonomies for better grouping support — candidates to evaluate: IPTC NewsCodes/MediaTopics (the news-industry standard subject taxonomy, ~1,400 terms in 17 top-level concepts, used by AP/Reuters/AFP/BBC-class wire orgs), Wikidata entity relations, Schema.org types, GDELT themes, simple.wikipedia categories. Goal: align our `src/trees/story/*.json` branches with a portable external vocabulary so the dataset transfers beyond today's news, rather than being a bespoke list matched to the current digest. Resume after the UI/masonry work (quota pressure — do NOT spend OpenRouter calls on this; use free taxonomy downloads + LLM judgement).
- [ ] Tree-expansion continuation: the escape-driven pass on the ungrouped corpus was mid-flight (was at ~4,762/5,557 grouped, 230 groups; remaining ungrouped included foreign-language items, junk headlines, and several one-offs). Resume with escape analysis after taxonomy alignment.
