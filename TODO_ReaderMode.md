# TODO — Reader Mode / Broadsheet Edition

Status: **planning only — do not build yet**  
Written: 2026-11-29  
Scope: the future `/reader-mode/` peer client in this repo. Possible later use inside gud.tools is a portability constraint only, not part of this implementation plan.

## 1. Product intent

Reader mode is a second client over the same neutral news dataset. It is not a replacement for the existing masonry broadsheet UI.

It should feel like flipping through a paper edition:

- full-viewport pages, not a bottomless feed
- fixed newspaper-style section order
- front-page/section-front composition rather than uniform cards
- headlines plus very short copy on page cards
- a focused story overlay for the full cluster summary, source excerpts, and outbound links
- images where they carry their weight: cover, section fronts, lead stories
- keyboard/swipe/page-button navigation
- zoom/density changes that re-pagination the edition instead of merely shrinking a feed

The catch-up rule is the core feature:

> A story the reader has already read drops out of future editions. A story they merely flipped past does not. An updated story can return because its `contentVersion` has advanced.

This means the edition works for a daily reader and a weekly reader. Daily readers see only what is new; weekly readers still get the full unread backlog inside their chosen age window.

## 2. Non-goals and fixed boundaries

- Do not replace or degrade the existing UI.
- Do not add server-side editorial filtering. The digest remains a neutral dataset.
- Do not reject stories at ingestion. Ingestion remains lossless.
- Do not turn category preferences into server configuration.
- Do not scrape article pages for full text or paywalled content.
- Do not spend extra LLM calls just to assign newspaper sections. Use existing comprehension output and deterministic build-time classification first.
- Do not implement gud.tools integration in this phase. Keep the edition model portable enough that a later gud.tools reader can consume it.
- Do not run the matching taxonomy in the main client's boot path.
- Do not auto-mark stories read merely because a page was flipped past.

## 3. Current-system facts that shape the design

### 3.1 Pipeline shape

The pipeline has three stages:

1. **Ingest** — `scripts/fetch-news.js`, `scripts/fetch-rss.js`
2. **Comprehend** — `scripts/summarise.js`
3. **Publish** — `scripts/build.js`

Useful existing behaviour:

- Stories are clustered locally before the LLM sees them.
- The LLM writes cluster copy; it does not decide clustering.
- The LLM already returns `keywords` intended to be portable across mainstream taxonomies such as IPTC/Guardian/AP/Reuters-style tag systems (`scripts/prompts.js`).
- `scripts/tags.js` combines those LLM keywords with trigger words, NER terms, and TF-IDF-weighted tags.
- `scripts/build.js` recomputes metadata retroactively across the whole digest at publish time. This is the right place for broadsheet section assignment.
- `scripts/story-group-assign.js` already implements a build-time indexed tree matcher and writes `cluster.storyGroup`.

Cost constraints that the plan must preserve:

- Currents API usage is tightly budgeted; metadata preservation and build-time classification add no Currents calls.
- Summarisation is capped (`SUMMARISE_MAX_STORIES`, `SUMMARISE_MAX_LLM_CALLS`) and runs in smaller bites across the day.
- Prompt changes that enlarge responses still cost latency/tokens even when they do not add calls, so deterministic lookup must be measured before prompt expansion.
- RSS metadata extraction is local parsing work and should not add network requests.

### 3.2 Categories are not newspaper sections

Current categories are flat subject labels:

- Gaming
- Sport
- Celebrity
- Entertainment
- Politics
- Crime
- Business
- Personal Finance
- Health
- Science
- Environment
- Technology
- Motoring
- Energy
- Disaster
- Defence
- World
- Local
- Education
- Royal
- Odd News
- Other

They are used by reader preferences, interest signals, filtering, and ordering. Do not replace them.

The broadsheet taxonomy in `docs/broadsheet-structure/` is different in kind:

- `01`–`34` are ordered primary editorial sections
- `00` is a prominence/front-page overlay
- `35` is a distribution-format overlay
- `36` is commercial-status metadata
- `37` is article-form metadata
- geography, prominence, form, and subject are separate dimensions

The taxonomy is large: 366 nodes in three levels, with roughly 1,400 section labels, 1,500 distinctive phrases, 3,000 supporting keywords, and 150 foreign labels before dedupe. That is useful build-time evidence, but it is not a client-boot artifact and it is not safe as a naive substring matcher.

So the correct model is **additive section metadata**, not a bigger replacement category enum.

### 3.3 Existing story groups are a useful precedent, not the target taxonomy

`src/story-tree.js` currently has broad branches such as Technology, Gaming, Sport, Politics, World Conflicts, Science & Health, Crime & Justice, Business & Economy, Royal, Entertainment & Culture, and Education, plus pivoted angles.

In the current 7-day boot digest snapshot:

- 1,717 of 1,943 clusters have a `storyGroup`
- 502 of those are under `Pivoted Angles`
- 226 are unassigned

That structure is useful for dedup/rollup, but pivots are not newspaper sections and should not control reader-mode pagination.

The reusable part is the machinery:

- build-time assignment
- indexed matching
- retroactive recomputation
- tree paths written into the digest
- dynamic branch-depth allocation (`src/group-tree.js`)

### 3.4 Current digest payloads

`dist/digest.json` is intentionally slim and recent-windowed. `dist/digest-archive.json` is lazy-loaded only for readers with a wider age window. `dist/dataset.json` is the full external export.

Important boundary in `scripts/digest-split.js`:

- client digests strip `bodyText`, `wordCount`, and `storyType` from stories
- they retain cluster summary/headline/tags/entities/story metadata
- the main client must not start paying for reader-only text

Useful existing cluster fields:

- `headline`
- `summary`
- sometimes `shortSummary`
- `category`
- `region`
- `impact`
- `active`
- `contentVersion`
- `firstPublished` / `lastPublished`
- `storyCount`
- `tags`, `triggerWords`, `entities`
- `stories[]` with title/url/source/sourceName/published/image/category/plugin

Current snapshot limitations:

- only 70 of 1,943 recent clusters currently have `shortSummary`
- `summary` is the reliable full cluster summary
- `bodyText` is capped at 600 chars and is often only an RSS description or title fallback; it is not consistently full article text
- across the full current export, all `bodyText` together is only about 1 MB raw, but much of it is very short; compact sidecar transport is feasible, while expectations must stay modest

### 3.5 Current read/glimpse state

Existing localStorage keys in `src/state.js`:

- `broadsheet-read`
- `broadsheet-glimpsed`
- `broadsheet-settings`
- `broadsheet-cat-prefs`
- `broadsheet-interest`
- source include/disable keys

Read entries are version-aware:

- read if stored `contentVersion >= cluster.contentVersion`
- updated since read if cluster `contentVersion` is newer

Reader mode should share these semantics. A story read in either client should disappear from future unread editions in both.

Glimpses are different: they mean a card entered the viewport. They must not cause dropout.

### 3.6 Personalisation boundary

The reader edition should respect persistent reader preferences:

- category `hide`
- muted words
- disabled sources
- explicit `not-interested` signals
- strong negative inferred interest, using the same threshold philosophy as the main client

It should probably not inherit transient source/category include filters from the main feed. Those are temporary view filters, not durable evidence of what the reader cares about. This remains an open decision below.

Demoted categories should become smaller/later briefs, not disappear.

### 3.7 Image availability is currently limited

Current ingestion extracts images only from a narrow set of RSS fields:

- `item.media?.thumbnail?.url`
- `item.enclosure?.url`
- Techmeme's HTML-embedded image as a special case
- Currents API `image`

Measured in the current 7-day digest snapshot:

- 1,283 of 4,540 stories have an image — 28.3%
- 538 of 1,943 clusters have any image — 27.7%

Cluster image coverage varies sharply:

- Gaming: 56.6%
- Entertainment: 55.0%
- Technology: 42.1%
- Politics: 31.7%
- Business: 26.4%
- Health: 19.1%
- Sport: 19.2%
- Crime: 14.0%
- Science: 10.5%
- Local: 9.9%
- World: 7.4%

This is enough for cover/section-front/lead treatment, but not enough for uniform image cards. Image use must be selective and typographic fallback must look deliberate.

### 3.8 Ingestion currently loses useful taxonomy evidence

Several evidence types are currently discarded or weakened:

1. **Currents category arrays** survive into `cache/stories.json`, but cluster story data normalises them down into our flat category vocabulary. Values such as `lifestyle`, `food`, `opinion`, `society`, `culture`, `fashion`, `finance`, `academia`, and `research` are exactly the missing broadsheet signals.
2. **RSS item categories** are not captured at all. Many feeds expose publisher section/tag metadata through `item.categories`.
3. **Feed-definition category** is provenance, not subject truth. `category: 'Technology'` on a feed means “arrived through the technology feed”, not necessarily “this story is technology”.
4. **Plugin provenance** is not subject evidence. An Xbox plugin keyword hit can be a false positive; plugin names must never self-certify subject classification.
5. **Image URLs embedded in content HTML** are destroyed when HTML is converted to plain text. Techmeme handles this specially; ordinary feeds do not.
6. **RSS media variants** are under-captured: `media:content`, `media:thumbnail`, image enclosures, `itunes:image`, and image tags inside content should all be considered before plaintext conversion.

These are additive metadata fixes. They do not violate lossless ingestion and do not filter anything.

## 4. Broadsheet taxonomy comparison

Approximate mapping from current flat categories to broadsheet destinations:

| Current category | Broadsheet destination |
|---|---|
| Local | `03 Local & regional news` |
| Crime | `04 Crime, courts & justice` |
| Politics | `01 National & domestic news` for UK/domestic politics; `02.01` for foreign politics |
| World | `02 World & international affairs` |
| Defence | `16 Defence, intelligence & security`; active conflicts sometimes `02.02` |
| Business | split across `06 Business & industry`, `07 Economy & public finance`, `08 Markets, finance & personal money` |
| Personal Finance | `08.04 Personal finance, savings & debt` |
| Science | `11 Science & research` |
| Technology | `12 Technology & digital` |
| Gaming | `12.05 Gaming & interactive entertainment technology` |
| Environment | `13.01/13.02`; animal-centred stories can belong in `30` |
| Energy | `13.03 Energy, oil, gas & renewables` |
| Health | `14 Health, medicine & wellbeing` |
| Education | `15 Education & academia` |
| Sport | `17 Sport` |
| Entertainment | mostly `20`; arts/books need `18/19` |
| Celebrity | `20` or `34.02 Celebrity lives & royal coverage` |
| Motoring | `25 Motors, transport & mobility` |
| Disaster | `31.02/31.03` |
| Royal | usually `34.02`; constitutional stories may be `01.01.04` |
| Odd News | usually `34.01 Human interest` |
| Other | no reliable home without better evidence |

Important missing or poorly represented primary sections:

- `05 Society & social affairs`
- `09 Opinion & debate`
- `10 Analysis, investigations & explainers`
- `18 Arts, culture & heritage`
- `19 Books & literature`
- `21 Lifestyle, fashion & relationships`
- `22 Food & drink`
- `23 Travel & tourism`
- `24 Home, property & design`
- `26 Work, careers & labour`
- `27 Consumer, retail & shopping`
- `28 Agriculture, rural affairs & food systems`
- `29 Religion, belief & ethics`
- `30 Animals, pets & wildlife`
- `32 Obituaries, people & tributes`
- `33 Listings, games & service`

In the current digest, `Other` alone is 190 of 1,943 recent clusters — 9.8%. A quick read shows exactly the expected mixture: food, labour, consumer shopping, homes, travel/transport, animals, arts, opinion, obituaries, human interest, plus ordinary misclassifications.

## 5. Target data model

### 5.1 Preserve existing fields

Do not change the meaning of:

- `cluster.category`
- `story.category`
- `cluster.tags`
- `cluster.triggerWords`
- `story.image`

Existing clients and tests must continue to work.

### 5.2 Story-level taxonomy evidence

Add optional additive fields to stories where available:

```js
story.sourceCategories = ['lifestyle', 'food'];      // exact provider/publisher labels, normalised only for casing/whitespace
story.publisherCategories = ['Food', 'Lifestyle'];   // RSS/Atom item categories when present
story.feedCategory = 'General';                      // our feed definition provenance
story.taxonomyHints = [
  { value: 'food', source: 'currents-category' },
  { value: 'lifestyle', source: 'rss-category' },
];
```

Rules:

- `sourceCategories`/`publisherCategories` are evidence, not truth.
- `feedCategory` is weak evidence and must not outrank content.
- plugin names remain provenance and contribute zero positive subject evidence.
- preserve raw values before normalising them into lookup keys.

### 5.3 Cluster-level broadsheet assignment

Add optional additive metadata:

```js
cluster.broadsheet = {
  version: 'broadsheet-structure@1.0.0/assigner-v1',
  sectionId: '22.01',
  sectionLabel: 'Food, cooking & recipes',
  sectionPath: [
    'Food & drink',
    'Food, cooking & recipes'
  ],
  rootId: '22',
  rootLabel: 'Food & drink',
  confidence: 0.82,
  evidence: [
    { type: 'publisher-category', value: 'food', weight: 6 },
    { type: 'llm-keyword', value: 'recipes', weight: 5 },
    { type: 'phrase', value: 'christmas menu', weight: 3 }
  ]
};
```

Rules:

- one primary section only
- secondary subjects remain tags/hints, never duplicate the story into multiple sections
- low-confidence assignments are better left absent than forced
- `confidence` is for tuning/evaluation, not reader-facing copy
- the assignment must be reproducible from digest inputs; no hidden mutable state

### 5.4 Geography and form stay separate

Do not encode geography or article form into the primary section field.

Use existing and additive fields:

- `cluster.region` already exists
- `story.storyType` already exists in the full dataset but is stripped from client digests
- derive overlays such as analysis/opinion/feature/video where supported
- opinion is a primary section only when the publication clearly presents the item as opinion/debate; otherwise it is a form overlay on the subject section

Possible additive aggregate:

```js
cluster.editorialForm = {
  primary: 'analysis',
  evidence: ['storyType:analysis', 'title:explainer'],
  confidence: 0.64
};
```

This is secondary to section assignment and can wait.

### 5.5 Image candidates

Keep `story.image` unchanged. Add optional candidates where extraction supports them:

```js
story.imageCandidates = [
  {
    url: 'https://…',
    source: 'media:thumbnail',
    width: 1200,
    height: 675,
    score: 0.91
  }
];
```

At publish time, optionally select a cluster-level reader image:

```js
cluster.readerImage = {
  url: 'https://…',
  width: 1200,
  height: 675,
  sourceStoryId: 'rss-…',
  score: 0.91
};
```

Rules:

- no article-page scraping for the first implementation
- no broken-image placeholders in the reader
- no favicon substitutes for editorial images
- hotlink failure is tolerated client-side with typographic fallback
- image scoring should prefer larger media, photos/Thumbnails explicitly marked by feeds, and images from the most representative or newest story

## 6. Taxonomy/ingestion pipeline plan

### Phase 0 — measurement and fixtures, no behaviour change

- [ ] Build a small fixture corpus from real clusters covering the missing sections.
- [ ] Manually label expected broadsheet sections for those fixtures. Use direct reading judgement; do not write a heuristic to avoid the classification work.
- [ ] Include tricky cases:
  - food/menu articles → `22`
  - labour strike/workplace pieces → `26` or `05` depending central lens
  - Black Friday buying guides → `27`
  - museum/gallery coverage → `18` or service listing `33` depending article form
  - opinionated arts pieces → subject `18` plus opinion form, or `09` only when explicitly opinion-led
  - obituary/tribute pieces → `32`
  - home office/property pieces → `24`
  - animal rescue stories → `30` or disaster response `31` depending central event
  - transport disruption → `25` or travel `23` depending traveller vs infrastructure lens
  - SSH/security tutorial → `12` plus service/form overlay
- [ ] Measure how often raw provider/publisher categories are present in `cache/stories.json` for the current corpus.
- [ ] Sample live RSS item category fields for representative feeds before relying on them. Do this as a dev-time inspection, not in the deployed client.

Acceptance: fixture corpus and expected labels exist before classifier tuning starts.

### Phase 1 — preserve metadata at ingestion

- [ ] In `scripts/fetch-rss.js`, inspect and capture RSS/Atom category fields before normalisation.
- [ ] Capture image candidates before HTML-to-plaintext conversion:
  - `media:thumbnail`
  - `media:content` when image-like
  - image enclosures
  - `itunes:image` where present
  - first meaningful `<img>` in content HTML
- [ ] Validate candidates rather than trusting fields blindly: reject `None`/blank values, non-image enclosures, obvious tracking pixels, tiny icons, and duplicate URLs within a cluster.
- [ ] Keep feed definition category as `feedCategory`, separate from item/publisher categories.
- [ ] In `scripts/fetch-news.js`, preserve Currents category arrays exactly enough for downstream evidence.
- [ ] In `scripts/cluster-copy.js`, carry additive taxonomy/image fields through `prepareStoryForLLM` and `makeStoryData`.
- [ ] Do not change the meaning of existing `category` fields.
- [ ] Where old digest stories lack the new fields, optionally backfill at build time by joining story ids against `cache/stories.json`; do not refetch old articles.

Acceptance: new stories retain provenance and image metadata without changing current digest consumers.

### Phase 2 — use existing comprehension output better

First use what is already produced:

- LLM `keywords`
- `triggerWords`
- computed `tags`
- NER `entities`
- headline/summary/bodyText

Only after measuring those should the prompts change.

Possible no-extra-call prompt improvements:

- [ ] Extend singleton clickbait screening to return 3–7 mainstream-taxonomy keywords per singleton in the same response.
- [ ] Extend batch/solo summary responses with optional `section_hints` only if deterministic lookup proves insufficient.
- [ ] Never ask the LLM to choose among all 366 taxonomy nodes directly; that is a poor use of a free model and difficult to validate.

Acceptance: classifier input quality is measured before any prompt expansion is approved.

### Phase 3 — build-time broadsheet section assigner

Add a publish-time module, likely `scripts/broadsheet-sections.js`.

Inputs:

- `docs/broadsheet-structure/international_newspaper_section_tree.json`
- cluster category
- cluster region
- cluster headline/summary
- cluster keywords/tags/triggerWords/entities
- story titles/bodyText
- story publisher/source categories
- feed-category provenance

Implementation direction:

- compile the taxonomy once at build time
- use an inverted index, adapting the approach in `scripts/story-group-assign.js`
- match word sets, not raw substrings
- weight evidence by tier and evidence field
- do not use generic keywords without corroboration
- prefer deepest confident node, but retain root path for pagination
- write `cluster.broadsheet` retroactively across the whole digest in `scripts/build.js`

Scoring pass:

1. Normalise taxonomy labels/phrases/keywords and story evidence into the same token form: lowercase, Unicode-aware punctuation splitting, plural-insensitive matching only where safe.
2. Build a candidate-node index from distinctive tokens in the taxonomy. Generic one-token entries may seed candidates but cannot score alone.
3. Build one evidence bundle per cluster: pre-normalised publisher/provider labels, LLM keywords, trigger words, tags, entities, headline, summary, titles, and limited bodyText.
4. Match multi-token phrases by token coverage/order tolerance, never raw substring inclusion inside larger words.
5. Add weighted evidence to candidate nodes; propagate a reduced share to parents so “Technology” can win even when no leaf is confident.
6. Prefer the deepest node whose score clears its threshold and whose lead over the next competing root is large enough.
7. Record the top evidence terms in `cluster.broadsheet.evidence` so manual review can explain assignments.
8. Leave the field absent when confidence or margin is too low. The reader fallback can use the flat-category crosswalk without pretending the assignment is a taxonomy hit.

The assignment report should expose counts by root, confidence band, unassigned rate, and a deterministic sample for review. A large distribution shift is a signal to inspect the classifier, not automatically a defect.

Initial weighting sketch, to tune against fixtures:

| Evidence | Suggested weight |
|---|---:|
| exact publisher section label | 8 |
| publisher/provider category mapped into taxonomy | 6 |
| LLM keyword exactly matching a distinctive taxonomy phrase | 5 |
| curated tag/trigger-word match | 4 |
| distinctive phrase in headline | 4 |
| distinctive phrase in summary/bodyText | 2–3 |
| existing category crosswalk prior | 2–3 |
| feed-definition category | max 1 |
| plugin provenance | 0 |

Routing rules matter more than raw scores:

- if community/place is the central lens, prefer `03`
- UK domestic government/policy belongs in `01`; foreign government/diplomacy in `02`
- specialist subjects beat geography: a foreign science story is still `11`
- active war/conflict can be `02.02`; military procurement/policy is `16`
- climate policy, ecology, and energy are separate leaves under `13`
- consumer money, corporate finance, and macroeconomy are different branches
- opinion/form must not erase the subject unless the item is explicitly opinion/debate

Acceptance: fixture suite passes and a sampled real-digest assignment looks correct under manual review.

### Phase 4 — reader-specific artifacts without hurting boot performance

Keep `digest.json` slim. Add only tiny additive section metadata to clusters.

For overlay text and article-form metadata, prefer a compact reader sidecar rather than enlarging the main digest:

```text
dist/reader-text.json
dist/reader-text-archive.json
```

Possible shape:

```js
{
  generated: '…',
  stories: {
    [storyId]: [bodyText, wordCount, storyType]
  }
}
```

Why sidecar:

- main-client boot remains unchanged
- reader mode can load recent text after first paint or on first overlay open
- archive text can load only when the reader's age window requires archive clusters

Also consider:

- `cluster.readerImage` in the normal slim digest if small
- verbose `imageCandidates` only in `dataset.json`, not client digests

Acceptance: main digest size growth is trivial; reader mode does not fetch `dataset.json`.

## 7. Reader-mode client architecture

### 7.1 Route and build shape

Add a nested peer page:

```text
src/reader-mode/index.html
```

built to:

```text
dist/reader-mode/index.html
```

Because the site deploys under `/news/`, the public path will be `/news/reader-mode/`. A domain-root `/reader-mode/` is not available without changing deployment ownership/routing.

Update `vite.config.js` inputs alongside `main`, `relationships`, and `measuredSources`.

Likely files:

```text
src/reader-mode/index.html
src/reader-mode/reader.js
src/reader-mode/edition-model.js
src/reader-mode/paginate.js
src/reader-mode/prominence.js
src/reader-mode/cards.js
src/reader-mode/overlay.js
src/reader-mode/navigation.js
src/reader-mode/text-sidecar.js
src/styles/reader-mode.css
```

Keep `edition-model.js`, `paginate.js`, and `prominence.js` pure. They should be testable without DOM or localStorage. That also preserves the later portability option.

### 7.2 Boot path

From the nested route, fetch paths must use the parent directory:

- `../digest.json`
- `../digest-archive.json` when needed
- `../reader-text.json` lazily
- `../reader-text-archive.json` only when archive is needed

Boot sequence:

1. load slim recent digest
2. build the unread edition snapshot synchronously
3. render cover/current page plus neighbours
4. lazy-load text sidecar after first paint or on first overlay open
5. lazy-load archive only when the selected age window exceeds 7 days

Do not render hundreds of pages into the DOM at once. Render current page plus adjacent pages; keep the rest as model state.

### 7.3 Edition model

A pure function should produce the immutable edition snapshot:

```js
buildReaderEdition({
  clusters,
  readState,
  glimpseState,
  settings,
  catPrefs,
  disabledSources,
  interestState,
  signalProfile,
  now,
});
```

High-level filtering/order:

1. remove clusters with no enabled feed source
2. remove muted-word matches
3. remove hidden categories
4. remove/strongly deprioritise negative-interest clusters according to the shared signal rules
5. remove read clusters whose stored version is current
6. retain clusters whose `contentVersion` has advanced since read
7. resolve each cluster's broadsheet section from pre-assigned `cluster.broadsheet` metadata, with the category crosswalk as a fallback only
8. order sections by the broadsheet taxonomy sequence
9. allocate stories to cover, section fronts, standard pages, and briefs

The snapshot should not live-reflow when a story is read. Mark it visually complete in-place; omission happens when the edition is rebuilt/refreshed.

### 7.4 Section composition

Recommended default:

- use taxonomy order `01`–`34`
- hide empty sections
- collapse very low-volume adjacent sections only when pagination demands it
- use level-2 headings inside large sections when useful
- never fabricate sections just because the taxonomy defines them

Front-page choices need a product decision. Recommended initial behaviour:

- the cover claims a small number of lead unread stories
- those stories do not repeat inside their sections
- section index/progress makes clear they were on the front page
- everything else appears in its assigned section

This avoids read-state confusion from duplicate cards.

### 7.5 Page layout and pagination

Pages are viewport-sized units:

- `100vw × 100dvh`
- horizontal paging
- no ordinary vertical scrolling inside a page
- fixed navigation chrome or auto-hiding minimal chrome
- CSS grid layout inside each page

Use card weight classes rather than one fixed card shape:

- lead: large headline, short summary, often image
- standard: headline plus 1–2 sentence very short summary
- brief: headline plus one line
- index/section-front elements as layout units

Pagination inputs:

- viewport dimensions
- density/font-scale setting
- card weight
- image availability
- estimated text height
- section boundaries

Pagination must be deterministic for a given edition + viewport + density. Browser zoom changes effective viewport size and should trigger re-pagination through resize handling.

### 7.6 Page imagery

Images are deliberately selective.

Use images on:

- cover lead stories
- section-front lead stories
- high-prominence cards where a good image exists

Do not use images on:

- every card
- tiny briefs
- clusters with only low-quality/small/uncertain images
- cards where a favicon would be pretending to be editorial imagery

Typographic/no-image cards are the normal case, given current coverage.

Image selection should happen at publish time where possible:

1. choose best candidate per cluster
2. prefer larger landscape images
3. prefer images on representative/newer stories
4. avoid duplicate/useless images where the same image appears across many unrelated items
5. store only the selected `readerImage` in the slim client digest

### 7.7 Card content

Page cards should show:

- section/subsection kicker
- headline
- `shortSummary` when present
- deterministic fallback short text when absent
- relative age
- source count
- updated-since-read marker when relevant
- interest/status controls where they fit without clutter

Fallback short text:

1. `cluster.shortSummary`
2. first sentence of `cluster.summary` if compact
3. deterministic 8–14 word truncation of `cluster.summary`
4. headline-only brief if no summary exists

### 7.8 Story overlay

Opening a card raises a focused overlay/sheet.

Overlay contents in order:

1. headline
2. full cluster `summary`
3. section/category/region/impact/age metadata
4. representative source excerpts from `bodyText`, deduplicated and clearly attributed
5. outbound source links
6. controls: mark read/keep unread, interested/not-interested, close, next unread

Do not pretend RSS excerpts are full articles. Label them as source excerpts/snippets.

For mega-clusters, cap the visible source list. Prefer diversity of sources and recent items; provide outbound expansion rather than rendering hundreds of rows.

### 7.9 Read-state interaction

Recommended initial semantics:

- page flip: no read-state mutation
- card visibility: record glimpse only
- opening overlay: mark cluster read
- explicit keep-unread/undo control in overlay
- interest buttons also mark read, matching existing behaviour
- read cards dim/check in-place for the current edition
- read cards disappear on next edition rebuild

Open question: whether opening an overlay should always mark read or whether a separate explicit button is required. The recommended default is overlay-open marks read because reading the full cluster summary is the central reading act in this mode.

### 7.10 Navigation and zoom

Required interactions:

- left/right arrow keys
- page up/page down
- home/end
- click/tap page edge or buttons
- touch swipe
- section menu/jump list
- progress indicator: overall page and section position
- fullscreen toggle using the Fullscreen API where available

Zoom/density:

- reader-controlled density/type-scale setting
- browser zoom naturally changes CSS viewport dimensions
- recompute pagination after resize/zoom settles
- do not use transforms that make text blurry or break selection/accessibility

### 7.11 Accessibility

- all navigation available by keyboard
- overlay focus trap and escape close
- semantic headings for sections/cards
- sufficient contrast in day/night themes
- respect reduced-motion preference
- do not rely on swipe alone
- images need empty alt when decorative; meaningful alt only if source metadata actually provides it

## 8. Reader settings and shared state

Shared with main client:

- `broadsheet-read`
- `broadsheet-glimpsed`
- `broadsheet-interest`
- `broadsheet-cat-prefs`
- disabled-source state
- muted words inside `broadsheet-settings`

Reader-specific key:

```text
broadsheet-reader-settings
```

Possible reader settings:

- density/type scale
- transition preference
- image preference
- front-page duplication preference, if supported
- age-window override, if independent from main settings
- include-updated-since-read preference

Do not widen the scope of server config. All of this remains reader-local.

## 9. Portability constraint for later gud.tools use

No gud.tools implementation is part of this plan.

The only constraint is architectural: the pure edition model should not depend on DOM, Vite, or browser-only localStorage APIs. If a later GUDgle reader wants the same logic, it should be able to reuse or port:

- `buildReaderEdition`
- pagination math
- section ordering
- read/dropout semantics
- prominence scoring

The gud.tools `/reader` app is currently a chronological text-first RSS reader, not a sectioned broadsheet. That integration is a separate design problem for later.

## 10. Implementation phases

### Phase A — data evidence preservation

- [ ] Capture publisher/RSS categories.
- [ ] Preserve provider category arrays through digest story objects.
- [ ] Capture feed category as explicit provenance.
- [ ] Capture image candidates before plaintext conversion.
- [ ] Backfill what can be backfilled from `cache/stories.json` without network requests.
- [ ] Add unit tests for normalisation and field preservation.

### Phase B — broadsheet assignment

- [ ] Create labelled fixtures.
- [ ] Convert taxonomy watchlists into a build-time indexed representation.
- [ ] Implement weighted evidence scoring.
- [ ] Implement routing rules for geography/form/specialist desks.
- [ ] Write `cluster.broadsheet` at publish time.
- [ ] Add validation report/sample export for manual review.
- [ ] Tune against fixtures before reader UI work depends on it.

### Phase C — reader artifacts

- [ ] Emit compact `reader-text.json` and `reader-text-archive.json` sidecars.
- [ ] Emit `cluster.readerImage` where image selection is confident.
- [ ] Keep main digest growth minimal.
- [ ] Extend build-output tests to cover artifacts and payload boundaries.

### Phase D — reader-mode MVP

- [ ] Add nested Vite page and stylesheet.
- [ ] Implement pure edition builder using category crosswalk initially.
- [ ] Implement fixed section order and page allocation.
- [ ] Implement horizontal viewport page navigation.
- [ ] Implement overlay using cluster summary and source links.
- [ ] Share read/glimpse/interest state.
- [ ] Add main-site entry link without changing main feed behaviour.

### Phase E — reader-mode quality

- [ ] Swap category crosswalk to assigned `cluster.broadsheet` metadata.
- [ ] Add text-sidecar loading and source excerpts.
- [ ] Add image composition for cover/section fronts/leads.
- [ ] Add density/zoom-aware repagination.
- [ ] Add end-of-edition catch-up page.
- [ ] Add reader-specific settings panel.
- [ ] Add performance instrumentation comparable to `state.clientPerf`.

### Phase F — hardening

- [ ] keyboard/focus/reduced-motion audit
- [ ] mobile swipe audit
- [ ] mega-cluster source-list caps
- [ ] empty-edition and archive-loading states
- [ ] localStorage failure tolerance
- [ ] image failure fallback audit
- [ ] bundle/boot performance audit
- [ ] no regression to main digest/client tests

## 11. Test and validation plan

### Unit tests

Add tests for:

- taxonomy evidence normalisation
- publisher/provider category preservation
- image candidate extraction
- category crosswalk
- broadsheet section assignment fixtures
- confidence threshold behaviour
- read-version dropout
- updated-since-read re-entry
- muted-word/category-hide filtering
- deterministic pagination at fixed viewport sizes
- short-summary fallback selection

### Build-output tests

Extend integration tests to assert:

- `dist/reader-mode/index.html` exists
- reader assets are emitted correctly from nested route
- reader fetches parent digest paths, not `reader-mode/digest.json`
- main digest does not include `bodyText`/`wordCount`/`storyType`
- reader sidecars do include them
- `cluster.broadsheet` is small additive metadata
- main bundle does not import the full broadsheet taxonomy

### Manual measurement

Before enabling reader mode as a linked feature:

- inspect at least 100 assigned clusters across sections
- measure unassigned/low-confidence rate
- measure section distribution over several days, not one snapshot
- measure image availability by section
- measure page count at phone/tablet/desktop sizes
- measure first paint and memory use with the 7-day digest

### Verification commands

Use builds/tests, not a dev server:

```bash
npm run test:unit
npm run test:integration
npm run build
```

## 12. Open product decisions

These should be decided before implementation or during the first prototype review:

1. **Overlay-open read semantics** — does opening the overlay mark read by default, with undo? Recommended: yes.
2. **Front-page duplication** — lead stories claimed by the cover versus repeated in sections. Recommended: claim once on cover.
3. **Reader age window** — share the main setting or use a reader-specific catch-up default. Recommended: share initially.
4. **Updated stories** — should updated-since-read always return in reader mode even when main `showUpdated` is off? Recommended: yes, because this mode is explicitly a catch-up edition.
5. **Transient filters** — should source/category include filters apply? Recommended: no; use durable preferences only.
6. **Section collapsing** — exact 34-section skeleton versus adaptive merging of low-volume adjacent sections. Recommended: exact order, dynamic collapse.
7. **Opinion placement** — separate opinion section versus subject section plus form badge. Recommended: follow taxonomy routing; `09` only when explicitly opinion-led.
8. **Image policy** — whether image-poor sections remain mostly typographic or use generated/placeholder visuals. Recommended: typographic only; no fake imagery.
9. **Archive behaviour** — whether reader mode default remains 7 days or asks weekly readers to choose 30 days explicitly. Recommended: retain shared age setting initially.
10. **Edition refresh** — automatic rebuild after reading everything, manual refresh button, or time-based. Recommended: manual plus rebuild on fresh digest load.

## 13. Risks and mitigations

### Taxonomy false positives

Risk: generic words like “market”, “culture”, “state”, or “games” misfile stories.

Mitigation: tiered evidence, corroboration requirements, fixture tests, low-confidence unassigned state.

### Category/publisher metadata noise

Risk: feed category or plugin provenance misrepresents story content.

Mitigation: provenance weights stay low; plugin contributes zero positive evidence; content and publisher labels outrank feed plumbing.

### Body text disappointment

Risk: users expect full articles but RSS often provides only a sentence or title-length snippet.

Mitigation: label as excerpts, lead with the full cluster summary, and use outbound links for the source article.

### Payload regressions

Risk: reader requirements gradually re-inflate the main boot digest.

Mitigation: reader-only sidecars, payload tests, no full taxonomy in client bundle.

### Pagination instability

Risk: cards move while reading, destroying spatial memory.

Mitigation: immutable edition snapshot; read cards dim in-place; repagination only on explicit refresh or viewport/density change.

### Image scarcity

Risk: image-led design looks empty because only ~28% of clusters currently have any image.

Mitigation: typography-first design; images only where they add value; improve extraction at ingestion.

### Huge clusters

Risk: major events can have hundreds of source stories and overwhelm overlay rendering.

Mitigation: representative-source selection, caps, lazy expansion, and cluster summary as primary content.

## 14. Initial implementation recommendation

When implementation starts, do not begin with the visual shell.

Start with the evidence pipeline and fixtures:

1. preserve raw taxonomy/image metadata
2. label real fixtures
3. build and measure the broadsheet assigner
4. only then implement the reader UI against a stable data contract

A visual prototype built on today's flat categories would be useful for layout experiments, but it would not validate the core product claim. The core claim depends on disciplined section assignment, read-state dropout, and page composition working together.
