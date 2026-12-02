// Summarise pipeline orchestration.
//
// Grouping is local (embeddings + DBSCAN + topic-slug merge); the LLM only
// writes editorial copy for already-formed clusters. Helpers live in focused
// modules: cache-io, llm-client, topic-slugs, and cluster-copy.

import { buildSummaryPrompt, buildBatchPrompt, buildClickbaitPrompt } from './prompts.js';
import { embedStories, pruneEmbeddings } from './embeddings.js';
import { dedupStories, clusterEvents, matchToExisting } from './cluster.js';
import { annotateClusters, buildEntityIndex } from './entities.js';
import { computeClusterTags } from './tags.js';
import {
  DIGEST_FILE,
  loadJson,
  RAW_FILE,
  RUN_LOG_FILE,
  saveJson,
  STORY_STORE_FILE,
  SUMMARISED_IDS_FILE,
} from './cache-io.js';
import {
  callLLM,
  INTER_CALL_DELAY_MS,
  MODEL,
  parseSummaryResponse,
  PROVIDER,
  stripMarkdownFences,
} from './llm-client.js';
import { assignTopicSlugs, mergeGroupsBySlug } from './topic-slugs.js';
import { runPool } from './async-pool.js';
import {
  annotateLifecycle,
  fallbackClusterCopy,
  loadExistingDigest,
  makeStoryData,
  mergeIntoCluster,
  normaliseCategory,
  prepareStoryForLLM,
  resolveMisclusteredIds,
} from './cluster-copy.js';

// --- LLM call consolidation ---
// Free LLM calls are not unlimited. OpenRouter :free models have rate limits
// (typically 20 requests/minute, 1000/day). With 336+ stories per run, we
// could easily have 50-100 clusters needing summarisation. These settings
// reduce the number of LLM calls per run:
const SKIP_MINOR_UPDATE_THRESHOLD = 3;  // Don't re-summarise existing clusters with >= this many stories
                                        // if only 1 new story is added (the existing copy is still good)
const BATCH_NEW_CLUSTERS = true;        // Batch small new clusters into one LLM call
const BATCH_SIZE = 5;                   // Max clusters per batch LLM call
const BATCH_MAX_STORIES = 2;            // Only batch clusters with <= this many stories

// --- Smaller bites, more often ---
// Runs are capped and fast by design: 6 slots/day, each doing bounded work.
// Anything deferred rolls forward to the next run because the input scan reads
// the persistent store, not raw-new.json (which is overwritten every fetch).
const MAX_STORIES_PER_RUN = parseInt(process.env.SUMMARISE_MAX_STORIES || '120', 10);
const MAX_LLM_CALLS = parseInt(process.env.SUMMARISE_MAX_LLM_CALLS || '30', 10);
const LLM_CONCURRENCY = parseInt(process.env.LLM_CONCURRENCY || '3', 10);
const INPUT_MAX_AGE_DAYS = 10;          // ancient never-summarised stragglers aren't worth budget



async function main() {
  console.log('=== Summarise News (reworked) ===');
  console.log(`Provider: ${PROVIDER.name} | Model: ${MODEL}`);

  const rawStories = loadJson(RAW_FILE, []);
  const digest = loadExistingDigest();
  const summarisedIds = new Set(loadJson(SUMMARISED_IDS_FILE, []));
  const storyStore = loadJson(STORY_STORE_FILE, { stories: {} });

  // Input: scan the STORE for unsummarised stories, newest-first — not just
  // raw-new.json. raw-new is overwritten on every fetch, so anything the cap
  // defers would be stranded forever if it were the only input. The store
  // persists ~30 days, so deferred work rolls forward to the next run.
  const byId = new Map();
  for (const s of Object.values(storyStore.stories || {})) {
    if (s && s.id && !summarisedIds.has(s.id)) byId.set(s.id, s);
  }
  for (const s of rawStories) {
    if (s && s.id && !summarisedIds.has(s.id) && !byId.has(s.id)) byId.set(s.id, s);
  }
  const inputAgeCutoff = Date.now() - INPUT_MAX_AGE_DAYS * 86400000;
  const candidates = [...byId.values()]
    .filter(s => {
      const t = Date.parse(s.published || s.firstSeen || 0);
      return !t || t >= inputAgeCutoff;
    })
    .sort((a, b) => (Date.parse(b.published || 0) || 0) - (Date.parse(a.published || 0) || 0));

  if (!candidates.length) {
    console.log('No new stories to summarise. Refreshing metadata only.');
    computeClusterTags(digest);
    annotateClusters(digest);
    annotateLifecycle(digest);
    digest.date = new Date().toISOString().split('T')[0];
    digest.generated = new Date().toISOString();
    digest.entityIndex = buildEntityIndex(digest).entities;
    saveJson(DIGEST_FILE, digest);
    writeRunLog(digest, 0, 0, 0, 0, 0, 0, true);
    return;
  }

  // Cap the run's work, newest-first. Deferred stories stay unsummarised and
  // roll forward — they are not discarded, just postponed a few hours.
  const storiesToProcess = candidates.slice(0, MAX_STORIES_PER_RUN);
  const storiesDeferred = candidates.length - storiesToProcess.length;
  console.log(`Stories to process: ${storiesToProcess.length} of ${candidates.length} unsummarised candidates` +
    (storiesDeferred ? ` — ${storiesDeferred} deferred to later runs (cap ${MAX_STORIES_PER_RUN})` : ''));

  // --- Embed ---
  // We need embeddings for: new stories, AND any existing-cluster stories not
  // yet in the embedding cache (so we can compute existing cluster centroids).
  const existingClusterStoryIds = new Set();
  for (const c of digest.clusters) for (const s of (c.stories || [])) existingClusterStoryIds.add(s.id);
  const store = storyStore.stories || {};
  const existingStoriesToEmbed = [...existingClusterStoryIds]
    .map(id => store[id] || rawStories.find(r => r.id === id))
    .filter(Boolean);
  // embedStories uses the on-disk cache, so already-embedded ids are skipped.
  const runStart = Date.now();
  const embedStart = Date.now();
  const embeddings = await embedStories([...storiesToProcess, ...existingStoriesToEmbed]);
  const embedMs = Date.now() - embedStart;
  const clusterStart = Date.now();

  // --- Dedup + cluster new stories ---
  const dedupGroups = dedupStories(storiesToProcess, embeddings);
  const dedupedReps = dedupGroups.map(g => g[0]);
  const eventGroups = clusterEvents(dedupedReps, embeddings);
  // Expand each event group back to include all dedup members.
  const expandedGroups = eventGroups.map(group => {
    const all = [];
    const seen = new Set();
    for (const rep of group) {
      const dg = dedupGroups.find(dg => dg[0].id === rep.id) || [rep];
      for (const s of dg) if (!seen.has(s.id)) { seen.add(s.id); all.push(s); }
    }
    return all;
  });

  // --- Topic slug merge (LLM preflight) ---
  // Assign topic slugs to all new stories, then merge embedding clusters
  // that share a slug. This catches same-topic-different-angle stories
  // (e.g. GTA 6 frame rate + GTA 6 first person + GTA 6 console comparison)
  // that embedding similarity alone would leave as separate clusters.
  // Dump mode skips the slug preflight: without slug merging the singleton
  // set is a superset of the real run's, which is safe for external screening
  // (extra entries are ignored, covered ones are keyed by stable story id).
  const topicSlugs = process.env.DUMP_SINGLETONS ? {} : await assignTopicSlugs(storiesToProcess);
  const mergedGroups = mergeGroupsBySlug(expandedGroups, topicSlugs);

  // --- Match to existing clusters ---
  const assignments = matchToExisting(mergedGroups, digest.clusters, embeddings);
  const clusterMs = Date.now() - clusterStart;

  // --- Summarise clusters (consolidated LLM calls) ---
  // Four tiers to minimise LLM calls:
  //   1. SKIP: existing cluster with >= SKIP_MINOR_UPDATE_THRESHOLD stories
  //      getting only 1 new story — don't re-summarise, just add the story.
  //   2. SINGLETON: new clusters with only 1 story — no cluster was learned,
  //      so we don't need an LLM to write a headline. Use the source headline
  //      as-is, but screen all singletons in ONE LLM call for clickbait/
  //      sensationalism and get clean replacements where needed.
  //   3. BATCH: small new clusters (2-BATCH_MAX_STORIES stories) are grouped
  //      into batches of BATCH_SIZE, one LLM call per batch.
  //   4. SOLO: everything else (large new clusters, existing clusters with
  //      significant new content) gets a dedicated LLM call.
  let totalAdded = 0;
  let totalUpdated = 0;
  let clustersCreated = 0;
  let llmCalls = 0;
  let llmFailed = 0;
  let skippedMinor = 0;
  let singletonCount = 0;

  // First pass: merge stories into clusters, classify into tiers
  const singletonTier = []; // new 1-story clusters — clickbait screen only
  const batchTier = [];     // small new clusters (2+ stories) — batched LLM call
  const soloTier = [];      // everything else — dedicated LLM call

  for (let i = 0; i < assignments.length; i++) {
    const { stories, existingCluster } = assignments[i];
    const prepared = stories.map(prepareStoryForLLM);

    if (existingCluster) {
      const added = mergeIntoCluster(existingCluster, prepared);
      totalAdded += added;
      totalUpdated++;
      const newSlug = stories.find(s => s._topicSlug)?._topicSlug;
      if (newSlug && !existingCluster.topicSlug) existingCluster.topicSlug = newSlug;

      // Tier 0: nothing actually added (already-merged backlog inconsistencies
      // resurfacing via the store scan) — no new information, no copy rewrite.
      // Marking summarised heals the inconsistency so this doesn't recur.
      if (added === 0) {
        skippedMinor++;
        console.log(`\n[${i + 1}/${assignments.length}] skip no-op: ${existingCluster.headline?.slice(0, 60)} (stories already in cluster)`);
        existingCluster.updated = new Date().toISOString();
        for (const s of prepared) summarisedIds.add(s.id);
        continue;
      }
      // Tier 1: skip if existing cluster is well-established and only 1 new story
      const existingStoryCount = (existingCluster.stories || []).length - added;
      if (added === 1 && existingStoryCount >= SKIP_MINOR_UPDATE_THRESHOLD) {
        skippedMinor++;
        console.log(`\n[${i + 1}/${assignments.length}] skip minor: ${existingCluster.headline?.slice(0, 60)} (+${added} new, ${existingStoryCount} existing)`);
        existingCluster.updated = new Date().toISOString();
        for (const s of prepared) summarisedIds.add(s.id);
        continue;
      }
      console.log(`\n[${i + 1}/${assignments.length}] update: ${existingCluster.headline?.slice(0, 60)} (+${added} new)`);
      soloTier.push({ prepared, existingCluster, cluster: existingCluster });
    } else {
      const newSlug = stories.find(s => s._topicSlug)?._topicSlug;
      const newCluster = {
        id: `cluster-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
        headline: prepared[0].originalTitle || 'Untitled',
        summary: '',
        category: normaliseCategory(prepared[0].category),
        stories: prepared.map(makeStoryData),
        triggerWords: [],
        impact: 'medium',
        topicSlug: newSlug || null,
        created: new Date().toISOString(),
        updated: new Date().toISOString(),
        contentVersion: 1,
      };
      digest.clusters.push(newCluster);
      totalAdded += prepared.length;
      clustersCreated++;
      console.log(`\n[${i + 1}/${assignments.length}] new cluster (${prepared.length} stories): ${prepared[0].originalTitle?.slice(0, 60)}`);

      if (prepared.length === 1) {
        // Tier 2: singleton — no LLM summarisation, just clickbait screening
        singletonTier.push({ prepared, cluster: newCluster });
      } else if (BATCH_NEW_CLUSTERS && prepared.length <= BATCH_MAX_STORIES) {
        // Tier 3: batch small new clusters (2+ stories)
        batchTier.push({ prepared, cluster: newCluster });
      } else {
        // Tier 4: solo for larger new clusters
        soloTier.push({ prepared, existingCluster: null, cluster: newCluster });
      }
    }
  }

  // Helper: apply parsed LLM response to a cluster
  function applySummaryToCluster(cluster, parsed) {
    if (parsed && parsed.headline) {
      const parsedShortSummary = String(parsed.short_summary || parsed.shortSummary || '').replace(/\s+/g, ' ').trim();
      const summaryChanged = parsed.summary && parsed.summary !== cluster.summary;
      cluster.headline = parsed.headline;
      cluster.summary = parsed.summary || cluster.summary;
      if (parsedShortSummary) cluster.shortSummary = parsedShortSummary;
      else if (summaryChanged) delete cluster.shortSummary;
      if (parsed.category) cluster.category = normaliseCategory(parsed.category);
      if (parsed.trigger_words && Array.isArray(parsed.trigger_words)) cluster.triggerWords = parsed.trigger_words;
      if (parsed.keywords && Array.isArray(parsed.keywords)) {
        cluster.keywords = parsed.keywords
          .map(k => String(k || '').trim().toLowerCase())
          .filter(k => k.length >= 2 && k.length <= 60)
          .slice(0, 12);
      }
      if (parsed.region) cluster.region = parsed.region;
      if (parsed.impact && ['low', 'medium', 'high'].includes(parsed.impact.toLowerCase())) cluster.impact = parsed.impact.toLowerCase();
      cluster.contentVersion = (cluster.contentVersion || 0) + 1;
      console.log(`  LLM ok: "${parsed.headline?.slice(0, 60)}"`);
      return true;
    }
    return false;
  }

  // Helper: apply fallback copy to a new cluster
  function applyFallbackToCluster(cluster, prepared, cleanHeadline) {
    const fb = fallbackClusterCopy(prepared, cleanHeadline);
    cluster.headline = fb.headline;
    cluster.summary = fb.summary;
    cluster.triggerWords = fb.triggerWords;
    cluster.impact = fb.impact;
  }

  // Advisory miscluster ejection. Copy prompts invite the LLM to flag stories
  // that plainly don't belong in the cluster it just read. Ejected stories are
  // removed from the cluster and un-marked so they re-cluster next run. The
  // prompt numbers stories sorted by published desc (see storyLines) — mirror
  // that ordering here. Never empties a cluster; tolerant of garbage input.
  let misclusterEjections = 0;
  function applyMisclusterEjections(cluster, prepared, parsed) {
    const candidates = resolveMisclusteredIds(prepared, parsed, (cluster.stories || []).length);
    const ejectedIds = new Set();
    for (const id of candidates) {
      const before = (cluster.stories || []).length;
      cluster.stories = (cluster.stories || []).filter((s) => s.id !== id);
      if ((cluster.stories || []).length < before) {
        ejectedIds.add(id); // never marked summarised — re-clusters next run
        misclusterEjections++;
        const story = prepared.find((s) => s.id === id);
        console.log(`  Miscluster ejection: "${(story?.originalTitle || '').slice(0, 55)}" — re-clusters next run`);
      }
    }
    return ejectedIds;
  }

  // Throttled progress saves — parallel units complete faster than 15MB
  // digest writes deserve; 5s granularity keeps failure resilience.
  let lastProgressSave = 0;
  function saveProgress(force = false) {
    const now = Date.now();
    if (!force && now - lastProgressSave < 5000) return;
    lastProgressSave = now;
    saveJson(SUMMARISED_IDS_FILE, [...summarisedIds]);
    saveJson(DIGEST_FILE, digest);
  }

  // --- Parallel tier execution ---
  // Priority order: solo (existing-cluster updates + large new clusters) first,
  // then batch (small new clusters), then singleton screening — screening only
  // upgrades copy, so it is the lowest priority and the first thing the LLM
  // call cap squeezes. Core copy work always runs; the cap is a backstop that
  // at steady state (input-capped) should almost never bind.
  const cleanHeadlines = new Map(); // cluster.id -> clean headline
  const llmCategories = new Map();  // cluster.id -> editorial category
  const screeningTasks = [];

  if (singletonTier.length > 0) {
    singletonCount = singletonTier.length;

    // Build the headlines list for the clickbait prompt. storyId is the stable
    // key — cluster ids are random per run, story ids are not.
    const headlines = singletonTier.map(s => ({
      id: s.cluster.id,
      storyId: s.prepared[0].id,
      headline: s.prepared[0].originalTitle || s.prepared[0].title || 'Untitled',
      source: s.prepared[0].sourceName || 'Unknown',
      description: (s.prepared[0].description || '').slice(0, 300),
    }));

    // Dev-tool escape hatch: dump the singleton list and exit before any LLM
    // use or disk writes, so the screening can be done externally (e.g. by an
    // LLM agent reading the file directly) and supplied back via
    // cache/singleton-screening.json keyed by story id.
    if (process.env.DUMP_SINGLETONS) {
      const { writeFileSync } = await import('fs');
      writeFileSync(process.env.DUMP_SINGLETONS, JSON.stringify(headlines, null, 1));
      console.log(`Dumped ${headlines.length} singletons to ${process.env.DUMP_SINGLETONS} — exiting before LLM work`);
      process.exit(0);
    }

    // External screening results keyed by story id: { category, cleanHeadline? }.
    const externalScreening = loadJson('cache/singleton-screening.json', {});
    const externalByCluster = new Map();
    const uncovered = [];
    for (const h of headlines) {
      const ext = externalScreening[h.storyId];
      if (ext && ext.category) externalByCluster.set(h.id, ext);
      else uncovered.push(h);
    }
    if (externalByCluster.size > 0) {
      console.log(`  External screening covers ${externalByCluster.size}/${headlines.length} singletons — LLM screens ${uncovered.length}`);
    }
    for (const [clusterId, ext] of externalByCluster) {
      llmCategories.set(clusterId, ext.category);
      if (ext.cleanHeadline) cleanHeadlines.set(clusterId, ext.cleanHeadline);
    }

    const CLICKBAIT_BATCH = 50;
    const chunks = [];
    for (let bi = 0; bi < uncovered.length; bi += CLICKBAIT_BATCH) {
      chunks.push(uncovered.slice(bi, bi + CLICKBAIT_BATCH));
    }
    for (const chunk of chunks) {
      screeningTasks.push(async () => {
        llmCalls++;
        await new Promise(r => setTimeout(r, INTER_CALL_DELAY_MS));
        try {
          const prompt = buildClickbaitPrompt(chunk);
          const responseText = await callLLM(prompt);
          const cleaned = stripMarkdownFences(responseText).trim();
          const parsed = JSON.parse(cleaned);
          const flagged = Array.isArray(parsed) ? parsed : (parsed.flagged || parsed.results || parsed.data || []);
          if (Array.isArray(flagged)) {
            for (const r of flagged) {
              if (r.id && r.headline) {
                cleanHeadlines.set(r.id, r.headline);
                const original = headlines.find(h => h.id === r.id)?.headline;
                console.log(`  Clickbait: "${original?.slice(0, 50)}" -> "${r.headline?.slice(0, 50)}"`);
              }
            }
          }
          const categories = parsed.categories || [];
          if (Array.isArray(categories)) {
            for (const r of categories) {
              if (r.id && r.category) llmCategories.set(r.id, r.category);
            }
          }
        } catch (err) {
          console.error(`  Clickbait screening failed: ${err.message}. Using source headlines as-is.`);
          llmFailed++;
        }
      });
    }
  }

  // Batch tasks — one per BATCH_SIZE group of small new clusters
  const batchTasks = [];
  for (let i = 0; i < batchTier.length; i += BATCH_SIZE) {
    const batch = batchTier.slice(i, i + BATCH_SIZE);
    batchTasks.push(async () => {
      llmCalls++;
      await new Promise(r => setTimeout(r, INTER_CALL_DELAY_MS));
      const batchClusters = batch.map(b => ({ id: b.cluster.id, stories: b.prepared }));
      try {
        const prompt = buildBatchPrompt(batchClusters);
        const responseText = await callLLM(prompt);
        const cleaned = stripMarkdownFences(responseText).trim();
        const parsed = JSON.parse(cleaned);
        const results = Array.isArray(parsed) ? parsed : (parsed.clusters || parsed.data || parsed.results || []);
        if (Array.isArray(results) && results.length > 0) {
          const byId = new Map(results.map(p => [p.id, p]));
          for (const b of batch) {
            const result = byId.get(b.cluster.id);
            if (!applySummaryToCluster(b.cluster, result)) {
              console.log(`  Batch: unparseable result for ${b.cluster.id} — using fallback`);
              llmFailed++;
              applyFallbackToCluster(b.cluster, b.prepared);
            } else {
              b.ejected = applyMisclusterEjections(b.cluster, b.prepared, result);
            }
          }
        } else {
          console.log(`  Batch: response had no cluster array — using fallback for all`);
          llmFailed++;
          for (const b of batch) applyFallbackToCluster(b.cluster, b.prepared);
        }
      } catch (err) {
        console.error(`  Batch LLM failed: ${err.message}. Using fallback for all.`);
        llmFailed++;
        for (const b of batch) applyFallbackToCluster(b.cluster, b.prepared);
      }
      for (const b of batch) {
        b.cluster.updated = new Date().toISOString();
        for (const s of b.prepared) if (!b.ejected?.has(s.id)) summarisedIds.add(s.id);
      }
      saveProgress();
    });
  }

  // Solo tasks — existing-cluster updates and large new clusters
  const soloTasks = soloTier.map(({ prepared, existingCluster, cluster }) => async () => {
    llmCalls++;
    await new Promise(r => setTimeout(r, INTER_CALL_DELAY_MS));
    let ejected = new Set();
    try {
      const prompt = buildSummaryPrompt(prepared, existingCluster);
      const responseText = await callLLM(prompt);
      const parsed = parseSummaryResponse(responseText);
      if (!applySummaryToCluster(cluster, parsed)) {
        console.log(`  LLM returned unparseable JSON — using fallback copy`);
        llmFailed++;
        if (!existingCluster) applyFallbackToCluster(cluster, prepared);
      } else {
        ejected = applyMisclusterEjections(cluster, prepared, parsed);
      }
    } catch (err) {
      console.error(`  LLM failed: ${err.message}. Using fallback copy.`);
      llmFailed++;
      if (!existingCluster) applyFallbackToCluster(cluster, prepared);
    }
    cluster.updated = new Date().toISOString();
    for (const s of prepared) if (!ejected.has(s.id)) summarisedIds.add(s.id);
    saveProgress();
  });

  // Apply the LLM call budget: core copy always runs, screening fills the rest.
  const coreCalls = soloTasks.length + batchTasks.length;
  const screeningBudget = Math.max(0, MAX_LLM_CALLS - coreCalls);
  const runScreening = screeningTasks.slice(0, screeningBudget);
  if (screeningTasks.length > runScreening.length) {
    console.log(`LLM call cap ${MAX_LLM_CALLS}: ${screeningTasks.length - runScreening.length} screening chunk(s) dropped — singletons keep source headlines this run`);
  }

  console.log(`\n=== LLM execution: ${soloTasks.length} solo + ${batchTasks.length} batch + ${runScreening.length} screening chunks, concurrency ${LLM_CONCURRENCY} ===`);
  const llmStart = Date.now();
  await runPool([...soloTasks, ...batchTasks, ...runScreening], LLM_CONCURRENCY);
  const llmMs = Date.now() - llmStart;
  saveProgress(true);

  // Apply fallback copy to all singletons, using clean headline where available.
  // The screening call's editorial category replaces the ingest-time
  // publisher/API metadata — it is the only comprehended judgement a
  // singleton ever gets.
  if (singletonTier.length > 0) {
    for (const s of singletonTier) {
      const cleanHeadline = cleanHeadlines.get(s.cluster.id);
      const editorialCategory = llmCategories.get(s.cluster.id);
      if (editorialCategory) s.cluster.category = normaliseCategory(editorialCategory);
      applyFallbackToCluster(s.cluster, s.prepared, cleanHeadline);
      s.cluster.updated = new Date().toISOString();
      for (const story of s.prepared) summarisedIds.add(story.id);
    }
    saveProgress(true);
    console.log(`  Singletons: ${cleanHeadlines.size} clean headlines, ${llmCategories.size} editorial categories, ${singletonTier.length - cleanHeadlines.size} source headlines as-is`);
  }

  if (skippedMinor > 0) console.log(`\nSkipped ${skippedMinor} minor updates (existing cluster + 1 new story, no re-summarisation needed)`);
  if (singletonCount > 0) console.log(`Screened ${singletonCount} singletons (source headline + clickbait check, no per-story LLM call)`);

  // --- Annotate: entities, tags, lifecycle, entity index ---
  annotateClusters(digest);
  computeClusterTags(digest);
  annotateLifecycle(digest);
  digest.entityIndex = buildEntityIndex(digest).entities;

  digest.date = new Date().toISOString().split('T')[0];
  digest.generated = new Date().toISOString();
  saveJson(DIGEST_FILE, digest);

  // Prune embeddings for expired stories — the cache is append-only otherwise
  // and grows past GitHub's 100MB push ceiling (live ids = digest + raw backlog).
  const liveIds = [];
  for (const c of digest.clusters || []) for (const s of c.stories || []) if (s.id) liveIds.push(s.id);
  for (const s of [...(rawStories || []), ...(storiesToProcess || [])]) if (s && s.id) liveIds.push(s.id);
  try {
    const store = loadJson(STORY_STORE_FILE, { stories: {} });
    const backlog = Array.isArray(store.stories) ? store.stories : Object.values(store.stories || {});
    for (const s of backlog) if (s && s.id) liveIds.push(s.id);
  } catch {}
  const { kept, dropped } = pruneEmbeddings(liveIds);
  if (dropped > 0) console.log(`Embeddings: pruned ${dropped} dead entries (${kept} live kept)`);

  writeRunLog(digest, storiesToProcess.length, totalAdded, clustersCreated, totalUpdated, llmCalls, llmFailed, false, skippedMinor, {
    storiesDeferred,
    misclusterEjections,
    embedMs,
    clusterMs,
    llmMs: llmMs || 0,
    totalMs: Date.now() - runStart,
  });

  const wouldHaveCalled = assignments.length;
  const saved = wouldHaveCalled - llmCalls;
  console.log(`\nSummarisation complete: ${totalAdded} stories added, ${clustersCreated} new clusters, ${totalUpdated} clusters updated.`);
  console.log(`LLM: ${llmCalls} calls (would have been ${wouldHaveCalled} without consolidation — saved ${saved}), ${llmFailed} fell back to heuristic.`);
  console.log(`Skipped ${skippedMinor} minor updates, ${singletonCount} singletons screened. Digest: ${digest.clusters.length} clusters.`);
  console.log(`Timing: embed ${(embedMs/1000).toFixed(1)}s, cluster ${(clusterMs/1000).toFixed(1)}s, llm ${((llmMs||0)/1000).toFixed(1)}s, total ${((Date.now()-runStart)/1000).toFixed(1)}s` +
    (storiesDeferred ? ` — ${storiesDeferred} stories deferred` : '') +
    (misclusterEjections ? ` — ${misclusterEjections} miscluster ejections` : ''));
}

function writeRunLog(digest, processed, added, created, updated, llmCalls, llmFailed, skipped, skippedMinor = 0, extras = {}) {
  const runLog = loadJson(RUN_LOG_FILE, []);
  runLog.unshift({
    timestamp: new Date().toISOString(),
    provider: PROVIDER.name,
    model: MODEL,
    storiesProcessed: processed,
    storiesAdded: added,
    clustersCreated: created,
    clustersUpdated: updated,
    totalClusters: digest.clusters.length,
    llmCalls,
    llmFailed,
    skippedMinor,
    chunks: llmCalls, // retained for frontend compatibility
    chunksFailed: llmFailed, // retained for frontend compatibility
    skipped,
    ...extras,
  });
  saveJson(RUN_LOG_FILE, runLog.slice(0, 10));
}

// Same force-exit rationale as fetch-news.js — LLM/embedding HTTP connections
// can linger as open handles and hang the CI step for hours after completion.
main()
  .then(() => process.exit(0))
  .catch(err => { console.error(err); process.exit(1); });
