// LLM prompts for the news digest.
//
// The LLM's ONLY job now is summarisation: given a cluster of stories that
// local embedding-based clustering has already grouped as one event, write a
// single headline + summary + impact + trigger words. Grouping is done
// locally (see cluster.js), so the LLM never decides which stories belong
// together — it just writes the editorial copy for an already-formed cluster.
// This is a far simpler, more reliable prompt and degrades gracefully: a
// single failed call only affects one cluster's text.

export const SYSTEM_PROMPT = `You are a news editor writing concise summaries for a broadsheet digest. Your task is summarisation: distil a group of stories about one event into a single headline, summary, and very short summary.

Write in a plain, authoritative broadsheet voice — third person, active voice, British English spelling. State facts directly. Get to the point without front-loading context.

Editorial style:
- Name specifics. If a source says "Manchester", write "Manchester" — not "a major city". If it says "weedkiller", write "weedkiller" — not "an effective liquid". Include proper nouns from the headline.
- Be information-dense. Every sentence contains a concrete fact. Replace vague nouns with the actual name from the source.
- Answer questions the original headline poses. The reader should not need to click through for facts available in the source.
- Do not invent details the source does not contain.
- Don't be vague or provocative. Avoid clickbaity semantics or framings.

Output:
1. "headline" — 8 words max, factual, no question marks.
2. "summary" — 30-60 words, block text, key facts only. Do not repeat the headline.
3. "short_summary" — VERY short form of story summary AFTER the current summary: 8-14 words, one sentence, key facts only.
4. "category" — one of: Politics, Business, Technology, Science, Health, World, Sport, Gaming, Entertainment, Celebrity, Environment, Energy, Disaster, Defence, Crime, Local, Education, Motoring, Personal Finance, Royal, Other.
   - Gaming: video games, consoles, game releases, esports, game industry
   - Technology: hardware, software, AI, processors, tech industry — NOT gaming
   - Celebrity: gossip about famous people, influencers, reality TV stars — NOT film/TV/music reviews
   - Entertainment: film, TV, music, books, festivals, arts — the work itself, not gossip
   - Sport: all sports — football, cricket, rugby, tennis, cycling, etc.
   - Crime: crime, courts, policing, justice — NOT government policy
   - Politics: government, elections, parliament, policy — NOT court rulings
   - Business: companies, finance, markets, trade, deals — NOT personal money advice
   - Personal Finance: mortgages, savings, pensions, consumer money — NOT corporate finance
   - Energy: power generation, oil, gas, renewables, energy policy
   - Disaster: floods, earthquakes, accidents, emergencies — NOT climate policy
   - Defence: military, armed forces, security — NOT politics
   - Local: hyperlocal community news, council, planning, schools — NOT national politics
   - Education: schools, universities, curriculum, students — NOT school policy debates
   - Motoring: cars, EVs, transport, vehicle reviews
   - Royal: monarchy, royal family, aristocracy
   - Environment: climate, wildlife, pollution, natural world — NOT disasters
5. "region" — the geographic scope of the story. Use a place name if the story is tied to a specific location (e.g. "Manchester", "London", "Bangkok", "Gaza"). Use "UK" for national British stories with no specific locality. Use "International" for cross-border or non-UK stories. Use "Global" for worldwide-scope stories (climate, pandemics).
6. "trigger_words" — 1-5 SPECIFIC words that uniquely identify this topic. Use proper nouns, specific places, named entities, or distinctive terms (e.g. "Kabul", "Widdecombe", "GTA 6", "Ofsted"). Do NOT use generic words like "house", "buy", "ready", "game", "team", "said" — these match millions of stories and are useless for identification.
7. "keywords" — 7-12 topical keywords or short tags describing what the story is about (subjects, themes, people, organisations, places). Prefer tags/keywords in mainstream taxonomies, like IPTC NewsCodes, Guardian/AssociatedPress/Reuters News/API Tags, common semantic APIs or Wiki word-sets, for portability
8. "impact" — "low" (local/minor), "medium" (sector/group level), or "high" (broad societal/national consequence).

Respond with JSON:
{
  "headline": "Short factual headline",
  "summary": "30-60 words of block text facts.",
  "short_summary": "8-14 words with the key facts, no filler, bare grammar.",
  "category": "Politics",
  "region": "Manchester",
  "impact": "high",
  "trigger_words": ["Kabul", "Widdecombe"],
  "keywords": ["war", "defence", "evacuation", "Afghanistan", "foreign policy"]
}`;

function relativeAge(published) {
  if (!published) return '';
  const ts = new Date(published).getTime();
  if (isNaN(ts)) return '';
  const diff = Date.now() - ts;
  const hours = Math.floor(diff / 3600000);
  if (hours < 1) return 'just now';
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return '1 day ago';
  if (days < 7) return `${days} days ago`;
  if (days < 14) return '1 week ago';
  return `${Math.floor(days / 7)} weeks ago`;
}

function storyLines(stories) {
  const sorted = [...stories].sort((a, b) => (b.published || '').localeCompare(a.published || ''));
  return sorted.map((s, i) => {
    const age = relativeAge(s.published);
    const ageTag = age ? ` (${age})` : '';
    return `[${i + 1}]${ageTag} Source headline (may be clickbait — do not emulate its style): ${s.originalTitle}\n    Byline: ${s.source}\n    Content: ${s.text}`;
  }).join('\n\n');
}

// Build a freshness-aware instruction based on the age spread of stories.
// If all stories are similarly recent, no special instruction — just summarise.
// If there's a clear split between old context and new developments, tell the
// LLM to lead with what's new and treat older stories as background.
function freshnessGuidance(stories) {
  const now = Date.now();
  const ages = stories
    .map(s => s.published ? new Date(s.published).getTime() : null)
    .filter(Boolean);
  if (ages.length < 2) return '';

  // Timestamps: larger = newer (closer to now). Math.max = newest, Math.min = oldest.
  const newest = Math.max(...ages);
  const oldest = Math.min(...ages);
  const spreadHours = (newest - oldest) / 3600000;
  const newestAgeHours = (now - newest) / 3600000;

  // All stories within 48h of each other — no special guidance needed.
  if (spreadHours < 48) return '';

  // There's a meaningful age gap. Distinguish "new developments" from "context".
  // "New" = published within 48h of the newest story. Everything else is context.
  const newThreshold = newestAgeHours + 48;
  const newCount = ages.filter(a => (now - a) / 3600000 < newThreshold).length;
  const oldCount = ages.length - newCount;

  if (newCount >= 1 && oldCount >= 1) {
    return `\nNote: The most recent ${newCount === 1 ? 'story is' : `${newCount} stories are`} new development${newCount === 1 ? '' : 's'}; the older ${oldCount} ${oldCount === 1 ? 'story provides' : 'stories provide'} background context. The reader may already know the background. Lead with what is new — the latest development should be the focus of the headline and the first sentence of the summary. Use older stories only to add essential context, not to retell the original event.\n`;
  }
  return '';
}

// Summary-only prompt for one already-clustered group of stories.
// `existing` is the existing cluster being updated (or null for a new cluster),
// used to carry forward context so the rewritten summary reflects the latest
// state of an ongoing story rather than just the latest batch.
export function buildSummaryPrompt(stories, existing) {
  const lines = storyLines(stories);
  const freshness = freshnessGuidance(stories);
  const ctx = existing
    ? `\n--- EXISTING CLUSTER BEING UPDATED ---\nCurrent headline: ${existing.headline}\nCurrent summary: ${(existing.summary || '(none)').slice(0, 300)}\n--- END EXISTING CLUSTER ---\n\nThese stories are developments of an existing news cluster. Write an updated headline and summary that reflects the CURRENT state of the story incorporating all developments shown below. The reader sees only the latest version.\n`
    : '';

  return `${ctx}These ${stories.length} stor${stories.length === 1 ? 'y' : 'ies'} ${stories.length === 1 ? 'is' : 'are'} about a single news event. Write one headline, one summary, and one very short summary that captures the story across all the sources below.\n${freshness}\n${lines}\n\nRespond ONLY with valid JSON in this exact format:\n{\n  "headline": "Short factual headline (max 8 words)",\n  "summary": "30-60 words of block text facts",\n  "short_summary": "VERY short form of story summary AFTER the current summary (8-14 words)",\n  "category": "Politics|Business|Technology|Science|Health|World|Sport|Gaming|Entertainment|Celebrity|Environment|Energy|Disaster|Defence|Crime|Local|Education|Motoring|Personal Finance|Royal|Other",\n  "region": "Manchester|London|UK|International|Global",\n  "impact": "low|medium|high",\n  "trigger_words": ["specific", "unique", "proper nouns"],\n  "keywords": ["7-12 topical keywords — prefer tags/keywords in mainstream taxonomies, like IPTC NewsCodes, Guardian/AssociatedPress/Reuters News/API Tags, common semantic APIs or Wiki word-sets, for portability"],\n  "misclustered": []\n}\n\nThe "misclustered" field is advisory quality control: if any numbered story clearly does NOT belong to this event (different incident, different topic — not merely a different angle on the same event), list its bracket numbers there, e.g. [2, 5]. Most clusters have none — return [] unless a story is plainly unrelated. Never list every story; when in doubt, leave it in.`;
}

// Batch prompt for multiple small new clusters in a single LLM call.
// Each cluster gets its own entry in the response. This saves LLM calls
// when there are many 1-2 story clusters that would otherwise each need
// a separate call.
//
// `clusters` is an array of { id, stories } where stories is the prepared
// story array for that cluster.
export function buildBatchPrompt(clusters) {
  const entries = clusters.map((c, i) => {
    const lines = storyLines(c.stories);
    const freshness = freshnessGuidance(c.stories);
    return `=== CLUSTER ${i + 1} (id: ${c.id}) ===\n${freshness}\n${lines}`;
  }).join('\n\n');

  const exampleIds = clusters.map(c => `"${c.id}"`).join(', ');

  return `You are summarising ${clusters.length} separate news clusters. Each cluster below is a distinct news event — do NOT merge them. For EACH cluster, write one headline, one summary, and one very short summary.\n\n${entries}\n\nRespond ONLY with valid JSON in this exact format (a JSON object with a "clusters" array, one entry per cluster, in the same order as above):\n{\n  "clusters": [\n    {\n      "id": "${clusters[0]?.id}",\n      "headline": "Short factual headline (max 8 words)",\n      "summary": "30-60 words of block text facts",\n      "short_summary": "VERY short form of story summary AFTER the current summary (8-14 words)",\n      "category": "Politics|Business|Technology|Science|Health|World|Sport|Gaming|Entertainment|Celebrity|Environment|Energy|Disaster|Defence|Crime|Local|Education|Motoring|Personal Finance|Royal|Other",\n      "region": "Manchester|London|UK|International|Global",\n      "impact": "low|medium|high",\n      "trigger_words": ["specific", "unique", "proper nouns"],\n      "keywords": ["7-12 topical keywords — prefer tags/keywords in mainstream taxonomies, like IPTC NewsCodes, Guardian/AssociatedPress/Reuters News/API Tags, common semantic APIs or Wiki word-sets, for portability"],\n      "misclustered": []\n    }\n  ]\n}\n\nThe "id" field must match the cluster id given above. Write exactly ${clusters.length} entries in the clusters array, one per cluster, in order. Expected ids: ${exampleIds}. The per-cluster "misclustered" field is advisory quality control: if a numbered story clearly does NOT belong to that event (different incident or topic — not merely a different angle), list its bracket numbers there. Most clusters have none — use [] unless a story is plainly unrelated. Never list every story in a cluster; when in doubt, leave it in.`;
}

// Clickbait screening prompt for singleton clusters.
// Instead of summarising each singleton with its own LLM call, we send all
// singleton headlines in ONE call and ask the LLM to flag only the ones with
// quality problems and suggest clean factual replacements. Headlines that
// aren't flagged just use their source headline as-is.
//
// `headlines` is an array of { id, headline, source, description }
//
// The same single call also categorises every headline: singletons never
// receive editorial judgement anywhere else in the pipeline (no cluster copy
// is written for them), and their ingest-time category is publisher/API
// metadata — arbitrary at best. Heuristic keyword graphs cannot categorise
// ("cabinet" matches film titles, "therapy" matches spiritual quackery), so
// this is the one place a singleton gets read by something that comprehends.
const SINGLETON_CATEGORIES = [
  'Politics', 'Business', 'Personal Finance', 'Technology', 'Gaming', 'Science',
  'Health', 'Sport', 'Celebrity', 'Entertainment', 'World', 'Local', 'Crime',
  'Environment', 'Energy', 'Motoring', 'Defence', 'Education', 'Royal',
  'Disaster', 'Odd News', 'Other',
];

export function buildClickbaitPrompt(headlines) {
  const lines = headlines.map((h, i) =>
    `[${i + 1}] id: ${h.id}\n    headline: ${h.headline}\n    source: ${h.source}${h.description ? `\n    description: ${h.description}` : ''}`
  ).join('\n\n');

  return `You are a news editor reviewing ${headlines.length} headlines. Two tasks per headline: categorise it, and flag it if clickbait.

TASK 1 — CATEGORISE every headline into exactly one of: ${SINGLETON_CATEGORIES.join(', ')}.

Categorise by what the story is actually about, not by the publication or section it came from. A spiritual healing story is Health or Odd News, never Gaming — even if the search term that found it was a video game. A film-list article is Entertainment. Use Gaming only for video games, the games industry, and gaming hardware. When nothing fits, use Other.

TASK 2 — FLAG only headlines that genuinely mislead or sensationalise (curiosity gaps, ALL CAPS, listicle numbering, trailing questions, exaggerated claims, emotional manipulation). A punchy or engaging headline is not automatically clickbait. Opinion pieces and reviews are fine.

Headlines:

${lines}

Respond ONLY with valid JSON in exactly this shape:

{
  "categories": [
    { "id": "the cluster id", "category": "one of the categories listed" }
  ],
  "flagged": [
    {
      "id": "the cluster id",
      "headline": "a clean factual replacement headline (max 8 words, no question marks, no exclamation marks, no ALL CAPS)"
    }
  ]
}

The "categories" array must include EVERY headline exactly once. The "flagged" array includes ONLY clickbait headlines — omit clean ones entirely.`;
}
