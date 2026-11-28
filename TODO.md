# TODO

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

## Future features


- [ ] Source/category roundups: after the normal run has finished batch/solo cluster summaries, consider a second pass that identifies recurring low-value story patterns by source or category (for example, repeated outrage framing) and uses one consolidated OpenRouter call to flag or resummarise those groups. Needs design before implementation.
- [ ] Keep `src/trees/` JSON datasets maintained: add newly-seen hosts/subjects to curated branches and deepen any allocated branch that grows well past its target group size. Revisit `src/trees/profiles/` research notes as sources accumulate.

## Paused: taxonomy research

- [ ] Identify established/mainstream/widely-known reference taxonomies for better grouping support — candidates to evaluate: IPTC NewsCodes/MediaTopics (the news-industry standard subject taxonomy, ~1,400 terms in 17 top-level concepts, used by AP/Reuters/AFP/BBC-class wire orgs), Wikidata entity relations, Schema.org types, GDELT themes, simple.wikipedia categories. Goal: align our `src/trees/story/*.json` branches with a portable external vocabulary so the dataset transfers beyond today's news, rather than being a bespoke list matched to the current digest. Resume after the UI/masonry work (quota pressure — do NOT spend OpenRouter calls on this; use free taxonomy downloads + LLM judgement).
- [ ] Tree-expansion continuation: the escape-driven pass on the ungrouped corpus was mid-flight (was at ~4,762/5,557 grouped, 230 groups; remaining ungrouped included foreign-language items, junk headlines, and several one-offs). Resume with escape analysis after taxonomy alignment.
