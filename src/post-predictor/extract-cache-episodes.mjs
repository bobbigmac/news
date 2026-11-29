#!/usr/bin/env node
//
// Adapted from gud-tools/podcast-skipper/post-predictor/extract-cache-episodes.mjs
// for the news corpus. Same role and output contract: walk the integrator's
// local story cache, emit one JSON file per source ("feed") into
// .working/post-predictor-cache/<source>/<pool>/<id>.json with shape
//   { slug/id, title, sourceUrl, cachePool, cacheFetchedAt, episodeCount,
//     episodes: [{ title, publishedAt }] }
// which predict-from-cache.mjs consumes unchanged.
//
// Upstream reads podcast/vodcast feed caches; here the "feeds" are news
// sources (hosts) and the "episodes" are the stories we ingested from them,
// recovered from cache/stories.json plus the digest's cluster story refs.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { feedInventory } from '../../scripts/fetch-rss.js';
import { basename, dirname, join, relative } from 'path';
import { fileURLToPath } from 'url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const WORKING = process.env.PODCAST_SKIPPER_WORKING || join(REPO_ROOT, '.working');
const OUT_DIR = `${WORKING}/post-predictor-cache`;
const CACHE = join(REPO_ROOT, 'cache');

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatUtc(date) {
  return date.toISOString().replace('.000Z', 'Z');
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

// Collect every story we know about, deduped by story id. The permanent
// publication history (cache/source-history.json, never culled) is the primary
// source; the story store and digest are fallbacks for installations that
// predate it.
function collectStories() {
  const stories = new Map();

  try {
    const history = JSON.parse(readFileSync(join(CACHE, 'source-history.json'), 'utf8'));
    for (const [host, entries] of Object.entries(history)) {
      for (const [id, entry] of Object.entries(entries)) {
        if (stories.has(id)) continue;
        stories.set(id, {
          id,
          title: entry.t || '',
          url: entry.u || `https://${host}/`,
          published: parseDate(entry.p),
        });
      }
    }
  } catch {}


  function add(story) {
    if (!story || !story.id || !story.published) return;
    if (!hostOf(story.url)) return;
    if (stories.has(story.id)) return;
    stories.set(story.id, {
      id: story.id,
      title: String(story.title || '').trim(),
      url: story.url,
      published: parseDate(story.published),
    });
  }

  try {
    const store = JSON.parse(readFileSync(join(CACHE, 'stories.json'), 'utf8'));
    const list = Array.isArray(store.stories) ? store.stories : Object.values(store.stories || {});
    for (const story of list) add(story);
  } catch (error) {
    process.stderr.write(`stories.json unreadable: ${error.message}\n`);
  }

  try {
    const digest = JSON.parse(readFileSync(join(CACHE, 'digest.json'), 'utf8'));
    for (const cluster of digest.clusters || []) {
      for (const story of cluster.stories || []) add(story);
    }
  } catch (error) {
    process.stderr.write(`digest.json unreadable: ${error.message}\n`);
  }

  return stories;
}

function extractNews() {
  const results = [];
  const errors = [];
  const stories = collectStories();

  // Group by source host — the platform-tenant refinement used elsewhere in
  // the pipeline is deliberately not applied here: publication clocks are a
  // property of the host CMS, and tenant attribution would fragment the data.
  const byHost = new Map();
  for (const story of stories.values()) {
    if (!story.published) continue;
    const host = hostOf(story.url);
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push(story);
  }

  for (const [host, hostStories] of byHost) {
    try {
      const episodes = hostStories
        .filter((story) => story.published)
        .map((story) => ({
          title: story.title,
          publishedAt: formatUtc(story.published),
        }))
        .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));

      // Dedupe identical timestamps? No — the engine dedupes exact duplicates
      // itself in normalizeEpisodes, matching upstream behaviour.

      const slug = host.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
      const latest = hostStories.reduce((acc, story) => Math.max(acc, story.published?.getTime() || 0), 0);

      const payload = {
        slug,
        title: host,
        sourceUrl: `https://${host}/`,
        cachePool: 'news',
        cacheFetchedAt: latest ? formatUtc(new Date(latest)) : null,
        episodeCount: episodes.length,
        episodes,
      };

      const outPath = join(OUT_DIR, 'news', 'hosts', `${slug}.json`);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
      results.push({ pool: 'news', slug, episodeCount: episodes.length });
    } catch (error) {
      errors.push({ pool: 'news', slug: host, error: error.message });
    }
  }

  return { results, errors };
}

// Co-cluster affinity: which sources publish stories that end up in the same
// digest clusters. Sources that routinely cluster together cover the same
// events — a strong signal to ingest them at the same time (and conversely,
// sources that never cluster with anyone gain nothing from event-synchronised
// fetching). Derived from the live digest; written outside the walked feed
// tree so predict-from-cache doesn't parse it as a feed.
function extractAffinity() {
  try {
    const digest = JSON.parse(readFileSync(join(CACHE, 'digest.json'), 'utf8'));
    // Two edge types (user direction): big stories genuinely happen — a
    // GTA-scale event synchronises every gaming/tech source, and that's exactly
    // when co-scanning pays. So:
    //   coverage edge — size-weighted shared-cluster mass: a shared 2-3-story
    //     cluster is strong routine-overlap evidence; each pair inside a
    //     200-story mega-cluster is weak evidence (they may be transitively
    //     chained rather than editorially aligned). Weight 1/log2(size+1).
    //   big-event edge — unweighted co-occurrence inside genuinely large
    //     clusters (>= BIG_EVENT_MIN stories): rare but real synchronisation.
    const BIG_EVENT_MIN = 15;
    const coveragePairs = new Map();
    const bigEventPairs = new Map();
    const soloCounts = new Map();
    let multiSourceClusters = 0;
    let bigEventClusters = 0;

    for (const cluster of digest.clusters || []) {
      const hosts = [...new Set((cluster.stories || []).map((s) => hostOf(s.url)).filter(Boolean))].sort();
      if (hosts.length < 2) {
        for (const host of hosts) soloCounts.set(host, (soloCounts.get(host) || 0) + 1);
        continue;
      }
      multiSourceClusters++;
      const size = (cluster.stories || []).length;
      const weight = 1 / Math.log2(size + 1);
      const isBigEvent = size >= BIG_EVENT_MIN;
      if (isBigEvent) bigEventClusters++;
      for (let i = 0; i < hosts.length; i++) {
        for (let j = i + 1; j < hosts.length; j++) {
          const key = `${hosts[i]}|${hosts[j]}`;
          coveragePairs.set(key, (coveragePairs.get(key) || 0) + weight);
          if (isBigEvent) bigEventPairs.set(key, (bigEventPairs.get(key) || 0) + 1);
        }
      }
    }

    const entries = [...coveragePairs.entries()]
      .map(([key, weighted]) => {
        const [a, b] = key.split('|');
        return { a, b, coverageWeight: +weighted.toFixed(2), bigEventCooccurrence: bigEventPairs.get(key) || 0 };
      })
      .sort((x, y) => y.coverageWeight - x.coverageWeight);

    const payload = {
      generatedAt: formatUtc(new Date()),
      multiSourceClusters,
      bigEventClusters,
      bigEventMinStories: BIG_EVENT_MIN,
      pairCount: entries.length,
      pairs: entries,
      soloClusterCounts: Object.fromEntries(soloCounts),
    };
    writeFileSync(join(OUT_DIR, 'news-affinity.json'), `${JSON.stringify(payload)}\n`);
    return { multiSourceClusters, pairCount: entries.length };
  } catch (error) {
    process.stderr.write(`affinity extraction skipped: ${error.message}\n`);
    return null;
  }
}

function main() {
  rmSync(join(OUT_DIR, 'news'), { recursive: true, force: true });

  // Feed inventory — the fetchable pool, single source of truth is fetch-rss.js
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'feed-inventory.json'), JSON.stringify(feedInventory(), null, 1));

  const news = extractNews();
  const affinity = extractAffinity();

  const manifest = {
    generatedAt: formatUtc(new Date()),
    sources: { news: CACHE },
    news: {
      feedCount: news.results.length,
      episodeCount: news.results.reduce((sum, row) => sum + row.episodeCount, 0),
      errors: news.errors,
    },
    affinity,
  };

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
}

main();
