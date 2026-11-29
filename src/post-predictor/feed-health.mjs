#!/usr/bin/env node
/**
 * feed-health.mjs — cross-reference the feed inventory against the corpus to
 * classify which feeds actually produce stories we see, and which are suspect.
 *
 * A feed with zero corpus attribution is NOT necessarily dead — many feeds in
 * the Google News expansion were assumed/legacy URLs, and some publishers
 * genuinely publish but their RSS is broken/bot-blocked while the site is
 * fine. This tool doesn't adjudicate causes (the live probe in cache-audit
 * does that); it raises the shared warning list for investigation and gives
 * the scheduler a per-feed evidence class so suspect feeds aren't prioritised
 * on empty assumptions.
 *
 * Classes:
 *   productive        — feed's host appears in source-history (stories flow)
 *   quiet-matched     — host appears but below profiling threshold (low volume)
 *   unmatched         — host has NO corpus stories at all: suspect feed.
 *                       investigation needed: dead RSS, wrong/legacy URL,
 *                       bot-blocked, or the publisher's stories only reach us
 *                       via aggregators (url attribution masks the feed's value)
 *
 * Note the aggregator caveat: a feed can be working fine yet unmatched when
 * its stories reach us re-hosted — Techmeme/urgent rewrite URLs to original
 * publishers, so their own hosts never appear in history. Those feeds are
 * classed aggregator-stream instead, measured by the yield log going forward.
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
  const yieldLog = existsSync(join(CACHE, 'feed-yield-log.json'))
    ? JSON.parse(readFileSync(join(CACHE, 'feed-yield-log.json'), 'utf8'))
    : [];

  // yield-log evidence per feed (accumulates from now forward)
  const yieldByFeed = new Map();
  for (const row of yieldLog) {
    if (!yieldByFeed.has(row.feed)) yieldByFeed.set(row.feed, { fetches: 0, items: 0, newItems: 0 });
    const acc = yieldByFeed.get(row.feed);
    acc.fetches++;
    acc.items += row.items;
    acc.newItems += row.newItems;
  }

  const report = [];
  for (const feed of inventory) {
    const host = publishHostOf(feed.url);
    const historyEntries = history[host] ? Object.keys(history[host]).length : 0;
    const yld = yieldByFeed.get(feed.url) || null;

    let cls;
    if (AGGREGATOR_HOSTS.has(host)) cls = 'aggregator-stream';
    else if (historyEntries >= 8) cls = 'productive';
    else if (historyEntries > 0) cls = 'quiet-matched';
    else cls = 'unmatched';

    report.push({
      feed: feed.url,
      group: feed.group,
      host,
      class: cls,
      corpusStories: historyEntries,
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
    console.log(`\nWARNING — ${unmatched.length} unmatched feeds (zero corpus stories; suspect dead/legacy/wrong RSS or attribution-masked). Investigate before trusting:`);
    for (const row of unmatched) console.log(`  [${row.group}] ${row.feed}`);
  }
  console.log('\nwrote .working/post-predictor-cache/feed-health.json');
}

main();
