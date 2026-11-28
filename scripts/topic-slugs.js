import { TOPIC_SYSTEM_PROMPT, buildTopicPrompt } from './topic-prompt.js';
import { callLLM, stripMarkdownFences, INTER_CALL_DELAY_MS } from './llm-client.js';
import { loadJson, saveJson } from './cache-io.js';

const SLUG_CACHE_FILE = 'cache/topic-slugs.json';

// Merge embedding clusters that share a topic slug. Stories with the same
// slug are about the same topic (per the LLM), so their clusters should be
// merged even if embedding similarity was below the clustering threshold.
// Also stores the slug on each story for future reference.
export function mergeGroupsBySlug(groups, topicSlugs) {
  if (!topicSlugs || Object.keys(topicSlugs).length === 0) return groups;

  // Tag each story with its slug
  for (const group of groups) {
    for (const story of group) {
      story._topicSlug = topicSlugs[story.id] || null;
    }
  }

  // Group clusters by shared slug
  const bySlug = new Map(); // slug -> array of group indices
  const noSlug = []; // groups with no slug (keep as-is)

  groups.forEach((group, i) => {
    const slugsInGroup = new Set(
      group.map(s => s._topicSlug).filter(Boolean)
    );
    if (slugsInGroup.size === 0) {
      noSlug.push(i);
      return;
    }
    // If a group has multiple slugs (shouldn't happen often), use the first
    const slug = [...slugsInGroup][0];
    if (!bySlug.has(slug)) bySlug.set(slug, []);
    bySlug.get(slug).push(i);
  });

  // Merge groups that share a slug
  const merged = [];
  const used = new Set();

  for (const [slug, indices] of bySlug) {
    if (indices.length <= 1) {
      // Only one group has this slug — keep as-is
      for (const i of indices) {
        if (!used.has(i)) { used.add(i); merged.push(groups[i]); }
      }
      continue;
    }
    // Merge all groups with this slug
    const combined = [];
    const seen = new Set();
    for (const i of indices) {
      used.add(i);
      for (const s of groups[i]) {
        if (!seen.has(s.id)) { seen.add(s.id); combined.push(s); }
      }
    }
    console.log(`  Topic merge: "${slug}" merged ${indices.length} groups -> ${combined.length} stories`);
    merged.push(combined);
  }

  // Add groups with no slug
  for (const i of noSlug) {
    if (!used.has(i)) { used.add(i); merged.push(groups[i]); }
  }

  return merged;
}

// --- Topic slug assignment (preflight categorisation) ---
// One LLM call per run: takes all new story headlines and assigns each a
// topic slug (e.g. "gta-6", "phillies"). Stories with the same slug are
// forced into the same embedding cluster, catching same-topic-different-angle
// stories that embedding similarity alone would miss. Falls back gracefully
// (no slugs = embedding-only clustering, same as before).
export async function assignTopicSlugs(stories) {
  if (stories.length < 2) return {};

  // Cache by story id — slugs are a stable per-story judgement, so repeat runs
  // never re-ask for stories already slugged. Saved after every chunk so a
  // crash mid-run loses at most one chunk.
  const cache = loadJson(SLUG_CACHE_FILE, {});
  const result = {};
  const fresh = [];
  for (const s of stories) {
    if (cache[s.id]) result[s.id] = cache[s.id];
    else fresh.push(s);
  }
  if (Object.keys(result).length > 0) {
    console.log(`Topic slugs: ${Object.keys(result).length} cached, ${fresh.length} to assign`);
  }

  // Chunked: one giant call is beyond free-model context and routinely died
  // or returned nonsense. Later chunks receive the slugs already in use as a
  // vocabulary so the same topic keeps the same slug across chunk boundaries.
  const SLUG_CHUNK = 350;
  let failed = 0;
  for (let i = 0; i < fresh.length; i += SLUG_CHUNK) {
    const chunk = fresh.slice(i, i + SLUG_CHUNK);
    // Vocabulary: multi-story slugs first (they matter most for merging),
    // capped so the prompt stays compact.
    const counts = {};
    for (const slug of Object.values(result)) counts[slug] = (counts[slug] || 0) + 1;
    const vocab = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 150)
      .map(([slug]) => slug);
    try {
      const compact = chunk.map(s => ({ id: s.id, title: s.title || s.originalTitle || '' }));
      const prompt = buildTopicPrompt(compact, vocab);
      const responseText = await callLLM(prompt, { systemPrompt: TOPIC_SYSTEM_PROMPT, temperature: 0.2 });
      const cleaned = stripMarkdownFences(responseText).trim();
      const parsed = JSON.parse(cleaned);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        let assigned = 0;
        for (const [id, slug] of Object.entries(parsed)) {
          if (typeof slug === 'string' && slug.length > 0) {
            result[id] = slug;
            cache[id] = slug;
            assigned++;
          }
        }
        console.log(`  Slug chunk ${Math.floor(i / SLUG_CHUNK) + 1}/${Math.ceil(fresh.length / SLUG_CHUNK)}: ${assigned}/${chunk.length} assigned`);
        saveJson(SLUG_CACHE_FILE, cache);
      }
    } catch (e) {
      failed += chunk.length;
      console.log(`  Slug chunk ${Math.floor(i / SLUG_CHUNK) + 1} failed (${e.message?.slice(0, 80)}) — those stories fall back to embedding-only clustering`);
    }
    if (i + SLUG_CHUNK < fresh.length) await new Promise(r => setTimeout(r, INTER_CALL_DELAY_MS));
  }

  const slugCounts = {};
  for (const slug of Object.values(result)) slugCounts[slug] = (slugCounts[slug] || 0) + 1;
  const multiSlugCount = Object.values(slugCounts).filter(c => c > 1).length;
  console.log(`Topic slugs: ${Object.keys(slugCounts).length} unique slugs, ${multiSlugCount} multi-story groups${failed ? `, ${failed} unassigned` : ''}`);
  return result;
}
