#!/usr/bin/env node
/**
 * feed-health.mjs — classify which feeds actually DELIVER stories to us.
 *
 * Feed health is a question about feeds, not URL hosts. Aggregators rewrite
 * story URLs to original publishers (urgent.news, Techmeme), so host-matching
 * systematically disconnects stories from the feed that delivered them — the
 * wrong instrument for this question. The correct evidence, in order:
 *
 *   1. `feed` field on stories — exact feed URL persisted at ingest (added
 *      2026-11-29; historical stories predate it, accumulates forward)
 *   2. `feed-yield-log.json` — exact per-feed delivery counts per fetch
 *      (same vintage, accumulates forward)
 *   3. `plugin` group attribution on stories — group-level only (can't
 *      distinguish desks within a group), but covers history
 *
 * Host-matching against source-history is retained as a SEPARATE informational
 * field (publisher evidence — the host publishes into our corpus somehow),
 * never as feed evidence.
 *
 * Classes:
 *   delivering   — exact per-feed evidence (feed field or yield log entries)
 *   group-active — no exact evidence yet, but the feed's plugin group has
 *                  corpus stories (historical attribution, group granularity)
 *   unmatched    — no evidence of any kind: suspect feed. Investigation
 *                  needed: dead RSS, wrong/legacy URL, bot-blocked.
 *
 * Output: .working/post-predictor-cache/feed-health.json + console summary
 */

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const CACHE = join(REPO_ROOT, 'cache');
const OUT = join(REPO_ROOT, '.working/post-predictor-cache');

const AGGREGATOR_HOSTS = new Set(['urgent.news', 'techmeme.com']);

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
}

// Feed hosts often differ from publish hosts: feeds.bbci.co.uk serves stories
// linking bbc.co.uk, feeds.skynews.com serves news.sky.com. Strip common feed
// subdomain machinery, then apply explicit aliases for the irregular cases.
const HOST_ALIASES = {
  'bbci.co.uk': 'bbc.co.uk',
  'skynews.com': 'news.sky.com',
};
export function publishHostOf(feedUrl) {
  const host = hostOf(feedUrl);
  if (!host) return null;
  const stripped = host.replace(/^(feeds|feed|rss|api)\./, '');
  return HOST_ALIASES[stripped] || stripped;
}

function main() {
  const inventory = JSON.parse(readFileSync(join(OUT, 'feed-inventory.json'), 'utf8'));
  const history = JSON.parse(readFileSync(join(CACHE, 'source-history.json'), 'utf8'));
  const store = existsSync(join(CACHE, 'stories.json'))
    ? JSON.parse(readFileSync(join(CACHE, 'stories.json'), 'utf8')).stories || {}
    : {};
  const yieldLog = existsSync(join(CACHE, 'feed-yield-log.json'))
    ? JSON.parse(readFileSync(join(CACHE, 'feed-yield-log.json'), 'utf8'))
    : [];

  // Exact per-feed evidence: yield log
  const yieldByFeed = new Map();
  for (const row of yieldLog) {
    if (!yieldByFeed.has(row.feed)) yieldByFeed.set(row.feed, { fetches: 0, items: 0, newItems: 0 });
    const acc = yieldByFeed.get(row.feed);
    acc.fetches++;
    acc.items += row.items;
    acc.newItems += row.newItems;
  }

  // Story-level evidence: exact `feed` field per feed, `plugin` per group
  const feedStories = new Map();
  const feedLastSeen = new Map();
  const groupStories = new Map();
  const groupLastSeen = new Map();
  for (const story of Object.values(store)) {
    const seen = Date.parse(story.firstSeen || story.published || 0) || 0;
    if (story.feed) {
      feedStories.set(story.feed, (feedStories.get(story.feed) || 0) + 1);
      feedLastSeen.set(story.feed, Math.max(feedLastSeen.get(story.feed) || 0, seen));
    }
    if (story.plugin) {
      groupStories.set(story.plugin, (groupStories.get(story.plugin) || 0) + 1);
      groupLastSeen.set(story.plugin, Math.max(groupLastSeen.get(story.plugin) || 0, seen));
    }
  }

  const report = [];
  for (const feed of inventory) {
    const host = publishHostOf(feed.url);
    // publisher evidence (informational only — says nothing about THIS feed)
    const publisherStories = history[host] ? Object.keys(history[host]).length : 0;
    // feed evidence, exact then group-level
    const exactStories = feedStories.get(feed.url) || 0;
    const yld = yieldByFeed.get(feed.url) || null;
    const grp = feed.pluginName || feed.group;
    const grpStories = groupStories.get(grp) || 0;
    const grpLast = groupLastSeen.get(grp) || 0;

    let cls;
    if (exactStories > 0 || (yld && yld.newItems > 0)) cls = 'delivering';
    else if (grpStories > 0) cls = 'group-active';
    else cls = 'unmatched';

    report.push({
      feed: feed.url,
      group: feed.group,
      host,
      class: cls,
      exactStories,
      exactLastSeen: feedLastSeen.get(feed.url) ? new Date(feedLastSeen.get(feed.url)).toISOString() : null,
      groupStories: grpStories,
      groupLastSeen: grpLast ? new Date(grpLast).toISOString() : null,
      publisherStories,
      yieldLog: yld,
    });
  }

  const counts = {};
  for (const row of report) counts[row.class] = (counts[row.class] || 0) + 1;

  const payload = {
    generatedAt: new Date().toISOString(),
    classCounts: counts,
    feeds: report,
    unmatchedFeeds: report.filter((r) => r.class === 'unmatched').map((r) => ({ feed: r.feed, group: r.group, host: r.host })),
  };
  writeFileSync(join(OUT, 'feed-health.json'), JSON.stringify(payload, null, 1));

  console.log('feed health classes:', JSON.stringify(counts));
  const unmatched = payload.unmatchedFeeds;
  if (unmatched.length) {
    console.log(`\nWARNING — ${unmatched.length} unmatched feeds (no delivery evidence of any kind; suspect dead/legacy/wrong RSS). Investigate before trusting:`);
    for (const row of unmatched) console.log(`  [${row.group}] ${row.feed}`);
  }
  console.log('\nwrote .working/post-predictor-cache/feed-health.json');
}

main();
