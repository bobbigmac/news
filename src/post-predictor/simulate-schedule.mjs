#!/usr/bin/env node
/**
 * simulate-schedule.mjs — backtesting harness for fetch scheduling policies.
 *
 * Replays cache/source-history.json timestamps as ground truth: we know when
 * every captured story was actually published, so we can simulate any fetch
 * policy over that window as if live and measure what it would have caught,
 * how fast, and at what cost. This is the qualification tool for schedule
 * changes — re-run it after any reclustering, remeasurement, or config change.
 *
 * Model simplifications (shared by all compared policies, so comparisons are fair):
 *   - Capture is host-level: a story is discovered at the first fetch of ANY
 *     feed mapped to its host after publication. Per-feed topic decomposition
 *     (e.g. which of the 9 BBC feeds carries a story) is not modelled.
 *   - Cost is feed-level: fetching 9 BBC feeds costs 9 fetches even when they
 *     capture overlapping stories — exactly as in production.
 *   - Aggregator feeds (no host profile of their own) are modelled as capturing
 *     nothing in ground truth — their stories are attributed to original
 *     publishers. They appear in cost but their real yield isn't representable
 *     from history alone; flagged in output. (The feed-yield-log makes them
 *     measurable going forward.)
 *
 * Policies:
 *   baseline  — every feed, every slot (current production behaviour)
 *   scheduled — the real scheduler policy (selectFeedsForSlot)
 *
 * Usage: node src/post-predictor/simulate-schedule.mjs [--days 14] [--config path]
 */

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { selectFeedsForSlot } from './schedule-fetch-pool.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const CACHE = join(REPO_ROOT, 'cache');
const HOUR = 3600000;
const DAY = 24 * HOUR;

const HOST_ALIASES = {
  'bbci.co.uk': 'bbc.co.uk',
  'skynews.com': 'news.sky.com',
};
function hostOf(url) {
  try {
    const raw = new URL(url).hostname.replace(/^www\./, '');
    const stripped = raw.replace(/^(feeds|feed|rss|api)\./, '');
    return HOST_ALIASES[stripped] || stripped;
  } catch { return null; }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] * (hi - idx) + sorted[hi] * (idx - lo);
}

function slotMs(dateMs, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(dateMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m, 0);
}

function simulate(policyName, feeds, groundTruth, clocks, affinity, config, windowStartMs, windowEndMs, simFeedHealth = {}) {
  // host -> sorted publish times; host -> feed urls that capture it
  const hostStories = new Map();
  for (const [host, entries] of Object.entries(groundTruth)) {
    const times = Object.values(entries)
      .map((e) => Date.parse(e.p))
      .filter((t) => Number.isFinite(t) && t >= windowStartMs && t < windowEndMs)
      .sort((a, b) => a - b);
    if (times.length) hostStories.set(host, times);
  }
  const hostFeeds = new Map();
  for (const feed of feeds) {
    const host = hostOf(feed.url);
    if (!hostFeeds.has(host)) hostFeeds.set(host, []);
    hostFeeds.get(host).push(feed.url);
  }
  // Coverage is only meaningful over capturable stories: hosts we actually
  // have a feed for. Most corpus stories arrive via Currents/aggregators from
  // hosts no direct feed exists for — they are out of scope for this metric.
  let capturableStories = 0;
  for (const [host, times] of hostStories) {
    if (hostFeeds.has(host)) capturableStories += times.length;
  }

  // virtual scheduler state — warm-started: in reality every feed has been
  // fetched within the last day for weeks, so nothing begins 30-days stale
  const state = { lastFetch: {}, recentYield: {} };
  for (const feed of feeds) state.lastFetch[feed.url] = windowStartMs;
  const slotsPerDay = config.slots.length;
  const perSlotBudget = Math.max(1, Math.floor(config.fetchBudgetPerDay / slotsPerDay));

  // discovery latency per story
  const discovered = new Map(); // key host|t -> latency ms
  let totalFetches = 0;
  let zeroYieldFetches = 0;
  let redundantFetches = 0;
  let aggregatorFetches = 0;

  const dayMs = DAY;
  for (let dayStart = windowStartMs; dayStart < windowEndMs; dayStart += dayMs) {
    for (const slot of config.slots) {
      const nowMs = slotMs(dayStart, slot);
      if (nowMs < windowStartMs || nowMs >= windowEndMs) continue;

      let urls;
      if (policyName === 'baseline') {
        urls = feeds.map((f) => f.url);
      } else {
        const { selected } = selectFeedsForSlot(feeds, state, clocks, affinity, config, nowMs, perSlotBudget, simFeedHealth);
        urls = selected.map((s) => s.url);
      }

      // execute fetches: capture host stories published since that feed host's last fetch
      const fetchedHosts = new Map(); // host -> earliest fetch time this slot (same slot, same time)
      for (const url of urls) {
        totalFetches++;
        const host = hostOf(url);
        if (!hostStories.has(host)) aggregatorFetches++; // no ground-truth stream — aggregator or dead feed
        fetchedHosts.set(host, nowMs);
      }

      // zero-yield stats: a host-fetch is zero-yield if the host produced
      // nothing since last capture. Redundant multi-feed-per-host cost is
      // counted separately — it's real cost with zero marginal capture.
      const seenHostsThisSlot = new Set();
      for (const url of urls) {
        const host = hostOf(url);
        if (seenHostsThisSlot.has(host)) { redundantFetches++; continue; }
        seenHostsThisSlot.add(host);
        const times = hostStories.get(host) || [];
        const lastCapture = state.lastFetch[`host:${host}`] ?? windowStartMs;
        const newStories = times.filter((t) => t >= lastCapture && t <= nowMs);
        if (!newStories.length) zeroYieldFetches++;
      }

      // discovery: any story published before nowMs and not yet discovered,
      // whose host is captured this slot, is discovered with latency nowMs - t
      for (const [host] of fetchedHosts) {
        const times = hostStories.get(host) || [];
        for (const t of times) {
          if (t > nowMs) break;
          const key = `${host}|${t}`;
          if (!discovered.has(key)) discovered.set(key, nowMs - t);
        }
        state.lastFetch[`host:${host}`] = nowMs;
      }

      // update scheduler-visible state
      for (const url of urls) state.lastFetch[url] = nowMs;
    }
  }

  // metrics — coverage is measured over capturable stories only
  const totalStories = capturableStories;
  const latencies = [...discovered.entries()]
    .filter(([key]) => hostFeeds.has(key.split('|')[0]))
    .map(([, v]) => v)
    .sort((a, b) => a - b);
  const coverage = latencies.length / Math.max(totalStories, 1);
  const within1h = latencies.filter((l) => l <= HOUR).length / Math.max(totalStories, 1);
  const within6h = latencies.filter((l) => l <= 6 * HOUR).length / Math.max(totalStories, 1);
  const within24h = latencies.filter((l) => l <= DAY).length / Math.max(totalStories, 1);
  const days = (windowEndMs - windowStartMs) / DAY;

  return {
    policy: policyName,
    windowDays: +days.toFixed(1),
    totalStories,
    capturedStories: latencies.length,
    coverage: +coverage.toFixed(3),
    latencyP50h: +(percentile(latencies, 50) / HOUR).toFixed(2),
    latencyP90h: +(percentile(latencies, 90) / HOUR).toFixed(2),
    latencyMean: +(latencies.reduce((a, b) => a + b, 0) / Math.max(latencies.length, 1) / HOUR).toFixed(2),
    within1h: +within1h.toFixed(3),
    within6h: +within6h.toFixed(3),
    within24h: +within24h.toFixed(3),
    totalFetches,
    fetchesPerDay: +(totalFetches / days).toFixed(1),
    zeroYieldFetchRate: +(zeroYieldFetches / Math.max(totalFetches, 1)).toFixed(3),
    storiesPerFetch: +(latencies.length / Math.max(totalFetches, 1)).toFixed(2),
    aggregatorOrUnmatchedFetchShare: +(aggregatorFetches / Math.max(totalFetches, 1)).toFixed(3),
    redundantMultiFeedShare: +(redundantFetches / Math.max(totalFetches, 1)).toFixed(3),
  };
}

function main() {
  const args = process.argv.slice(2);
  const configPath = args.includes('--config') ? args[args.indexOf('--config') + 1] : join(HERE, 'schedule-config.json');
  const days = args.includes('--days') ? parseInt(args[args.indexOf('--days') + 1], 10) : 14;
  const config = JSON.parse(readFileSync(configPath, 'utf8'));

  const history = JSON.parse(readFileSync(join(CACHE, 'source-history.json'), 'utf8'));
  const clocks = existsSync(join(CACHE, 'source-clocks.json'))
    ? JSON.parse(readFileSync(join(CACHE, 'source-clocks.json'), 'utf8')).sources
    : {};
  const affinityPath = join(REPO_ROOT, '.working/post-predictor-cache/news-affinity.json');
  const affinity = existsSync(affinityPath) ? JSON.parse(readFileSync(affinityPath, 'utf8')).pairs : [];
  const inventory = JSON.parse(readFileSync(join(REPO_ROOT, '.working/post-predictor-cache/feed-inventory.json'), 'utf8'));
  const healthPath = join(REPO_ROOT, '.working/post-predictor-cache/feed-health.json');
  const feedHealth = {};
  if (existsSync(healthPath)) {
    for (const row of JSON.parse(readFileSync(healthPath, 'utf8')).feeds) feedHealth[row.feed] = row;
  }

  // window: the most recent N full days in the ground truth
  let latest = 0;
  for (const entries of Object.values(history)) {
    for (const e of Object.values(entries)) {
      const t = Date.parse(e.p);
      if (Number.isFinite(t) && t > latest) latest = t;
    }
  }
  const windowEndMs = latest;
  const windowStartMs = latest - days * DAY;

  // baseline uses its own config: current production 3-slot grid, unlimited budget
  const baselineConfig = {
    ...config,
    slots: ['07:23', '13:23', '19:23'],
    fetchBudgetPerDay: 99999,
  };

  console.log(`simulating ${days}-day window ${new Date(windowStartMs).toISOString().slice(0, 10)} → ${new Date(windowEndMs).toISOString().slice(0, 10)} over ${inventory.length} feeds\n`);

  const baseline = simulate('baseline', inventory, history, clocks, affinity, baselineConfig, windowStartMs, windowEndMs, feedHealth);

  // Budget sweep — the decision-relevant output is the latency/cost frontier,
  // not a single point. Each budget is a candidate mass-update-calls-per-day.
  const sweepBudgets = [50, 100, 150, 200];
  const sweep = sweepBudgets.map((budget) => {
    const sweepConfig = { ...config, fetchBudgetPerDay: budget };
    return { budget, result: simulate('scheduled', inventory, history, clocks, affinity, sweepConfig, windowStartMs, windowEndMs, feedHealth) };
  });

  const keys = ['capturedStories', 'coverage', 'latencyP50h', 'latencyP90h', 'within6h', 'within24h', 'fetchesPerDay', 'zeroYieldFetchRate', 'storiesPerFetch', 'redundantMultiFeedShare'];
  console.log('metric'.padEnd(24) + 'base-3slot'.padStart(12) + sweepBudgets.map((b) => `sched-${b}/day`.padStart(14)).join(''));
  for (const k of keys) {
    console.log(k.padEnd(24) + String(baseline[k]).padStart(12) + sweep.map((s) => String(s.result[k]).padStart(14)).join(''));
  }
  console.log(`\n(coverage is over capturable stories only — hosts with feeds: ${baseline.totalStories} stories in window)`);

  const out = { generated: new Date().toISOString(), window: { start: new Date(windowStartMs).toISOString(), end: new Date(windowEndMs).toISOString() }, baseline, sweep: sweep.map((s) => ({ budget: s.budget, ...s.result })), config, baselineConfig };
  const outDir = join(REPO_ROOT, '.working/post-predictor-output');
  writeFileSync(join(outDir, 'simulation-baseline-vs-scheduled.json'), JSON.stringify(out, null, 1));
  console.log('\nwrote .working/post-predictor-output/simulation-baseline-vs-scheduled.json');
}

main();
