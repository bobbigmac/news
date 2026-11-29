#!/usr/bin/env node
/**
 * schedule-fetch-pool.mjs — per-slot feed selection under a daily budget.
 *
 * The scheduler core is exported pure (selectFeedsForSlot) so the simulation
 * harness qualifies the EXACT production logic against historical data before
 * anything goes live.
 *
 * Selection model per slot:
 *   - expected yield per feed: integrate the source host's hourly publication
 *     rates over the window since the feed was last fetched, scaled by volume.
 *     Flat/unknown sources get uniform rates — elapsed time still accrues
 *     yield linearly, so nothing starves.
 *   - affinity co-scan bonus: feeds whose strong coverage partners are due in
 *     the same window get a bonus — scanning them together raises joint
 *     capture of cross-source events.
 *   - big-event bonus: while a source is inside an active multi-source event
 *     (recent yield spike), its big-event partners get a larger bonus —
 *     breaking news is exactly when synchronised scanning pays.
 *   - hard floor: any feed approaching 24h unfetched is force-selected.
 *
 * Usage (plan generation): node src/post-predictor/schedule-fetch-pool.mjs [--config path] [--date 2026-11-29]
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const CACHE = join(REPO_ROOT, 'cache');
const HOUR = 3600000;
const DAY = 24 * HOUR;

// Feed hosts differ from publish hosts (feeds.bbci.co.uk serves bbc.co.uk
// stories) — same aliasing as feed-health.mjs, duplicated small to keep the
// scheduler dependency-light for the simulator.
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

function slotTimeUtc(dateStr, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return Date.parse(`${dateStr}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
}

// Expected new items a fetch of this feed at `nowMs` would capture, given it
// was last fetched at lastFetchMs. Integrates the host's hourly publication
// rates over the elapsed window × volume/day. Weekday gating applies the
// source's day-of-week activity share.
export function expectedYield(profile, lastFetchMs, nowMs) {
  if (!profile) return 0;
  const volumePerHour = (profile.storiesPerDay || 0) / 24 * 24; // rates are normalised to sum 1/day
  const rates = profile.hourlyRates || new Array(24).fill(1 / 24);
  let expected = 0;
  const stepMs = HOUR;
  for (let t = lastFetchMs; t < nowMs; t += stepMs) {
    const stepEnd = Math.min(t + stepMs, nowMs);
    const frac = (stepEnd - t) / stepMs;
    const d = new Date(t);
    const hourRate = rates[d.getUTCHours()] ?? 1 / 24;
    const dowShare = profile.dowShares?.[d.getUTCDay()] ?? 1 / 7;
    // scale day activity relative to uniform expectation (1/7)
    const dowFactor = dowShare * 7;
    expected += hourRate * frac * volumePerHour * dowFactor;
  }
  return expected;
}

// Build per-feed clock lookup: a feed's yield profile is its own host's
// profile when one exists (direct feeds — the common case). Aggregator feeds
// redistribute original-publisher URLs, so no host profile exists for them;
// they fall back to flat default rates at a moderate volume, clearly marked.
export function feedProfile(feedUrl, feedHostProfiles) {
  const host = hostOf(feedUrl);
  const profile = feedHostProfiles[host];
  if (profile) return { profile, direct: true };
  return { profile: null, direct: false };
}

/**
 * selectFeedsForSlot — the pure scheduling policy.
 *
 * @param feeds      [{url, group}] the full fetchable pool
 * @param state      { lastFetch: {feedUrl: ms}, recentYield: {host: {ts, count}[]} }
 * @param clocks     source-clocks.json sources map
 * @param affinity   news-affinity pairs array
 * @param config     schedule-config
 * @param nowMs      slot time
 * @param budget     max feeds this slot
 * @returns { selected: [{url, score, reason}], deferred: [...] }
 */
export function selectFeedsForSlot(feeds, state, clocks, affinity, config, nowMs, budget, feedHealth = {}) {
  const lastFetch = state.lastFetch || {};
  const neverMs = nowMs - 30 * DAY; // never-fetched feeds look maximally stale

  // affinity index: host -> top partners by coverage weight + big events
  const partners = new Map();
  for (const pair of affinity || []) {
    for (const [a, b] of [[pair.a, pair.b], [pair.b, pair.a]]) {
      if (!partners.has(a)) partners.set(a, []);
      partners.get(a).push({ host: b, coverage: pair.coverageWeight, bigEvents: pair.bigEventCooccurrence });
    }
  }
  for (const list of partners.values()) {
    list.sort((x, y) => y.coverage - x.coverage);
    list.splice(config.affinityTopPartners || 5);
  }

  // hosts currently inside an active big event: recent yield spike vs baseline
  const bigEventActiveHosts = new Set();
  for (const [host, yields] of Object.entries(state.recentYield || {})) {
    const cutoff = nowMs - (config.bigEventActiveLookbackHours || 36) * HOUR;
    const recentCount = yields.filter((y) => y.ts >= cutoff).reduce((a, y) => a + y.count, 0);
    const profile = clocks[host];
    const baseline = (profile?.storiesPerDay || 0) * ((config.bigEventActiveLookbackHours || 36) / 24);
    if (profile && baseline > 0 && recentCount > Math.max(baseline * 2.5, baseline + 8)) {
      bigEventActiveHosts.add(host);
    }
  }

  const scored = feeds.map((feed) => {
    const last = lastFetch[feed.url] ?? neverMs;
    const elapsedMs = nowMs - last;
    const { profile, direct } = feedProfile(feed.url, clocks);

    let expected;
    if (profile) {
      expected = expectedYield(profile, last, nowMs);
    } else if (feedHealth[feed.url]?.class === 'unmatched') {
      // suspect feed: no corpus evidence it produces anything — floor-rate
      // checks only until investigated, never priority (user direction)
      expected = (elapsedMs / DAY) * 0.5;
    } else {
      // aggregator/unknown: flat default, moderate assumed volume
      expected = (elapsedMs / DAY) * 8;
    }

    let score = expected;
    const reasons = [`expected ${expected.toFixed(1)} items over ${(elapsedMs / HOUR).toFixed(0)}h`];

    // affinity co-scan bonus: coverage partners also accumulating yield
    const host = hostOf(feed.url);
    const partnerList = partners.get(host) || [];
    let coScan = 0;
    for (const partner of partnerList) {
      const partnerFeed = feeds.find((f) => hostOf(f.url) === partner.host);
      if (!partnerFeed) continue;
      const partnerProfile = clocks[partner.host];
      if (!partnerProfile) continue;
      const partnerExpected = expectedYield(partnerProfile, lastFetch[partnerFeed.url] ?? neverMs, nowMs);
      if (partnerExpected > 0.5) coScan += partner.coverage * 0.02 * Math.min(partnerExpected, 5);
    }
    if (coScan > 0) {
      score += coScan * (config.coScanBonus || 0.35);
      reasons.push(`co-scan +${(coScan * (config.coScanBonus || 0.35)).toFixed(1)}`);
    }

    // big-event bonus: partners of hosts inside active events
    if (bigEventActiveHosts.size) {
      let boost = 0;
      for (const partner of partnerList) {
        if (bigEventActiveHosts.has(partner.host) && partner.bigEvents > 0) {
          boost += partner.bigEvents;
        }
      }
      if (boost) {
        score += boost * (config.bigEventBonus || 0.8);
        reasons.push(`big-event boost +${(boost * (config.bigEventBonus || 0.8)).toFixed(1)}`);
      }
    }

    // hard floor: force-select anything approaching 24h unfetched
    const floorDue = elapsedMs >= DAY * 0.9;
    if (!direct) reasons.push('aggregator/unknown-host: flat rates');

    return { feed, score, expected, elapsedMs, floorDue, reason: reasons.join('; ') };
  });

  // Floor-due feeds get priority but never override the budget — anything
  // floor-due that doesn't fit rolls to the next slot (still floor-due, so it
  // stays at the front until selected). With sensible budgets the floor
  // distributes across the day rather than stampeding slot one.
  const forced = scored.filter((s) => s.floorDue).sort((a, b) => b.score - a.score);
  const rest = scored.filter((s) => !s.floorDue).sort((a, b) => b.score - a.score);
  const selected = [];
  for (const s of [...forced, ...rest]) {
    if (selected.length >= budget) break;
    const prefix = s.floorDue ? `floor: unfetched ${(s.elapsedMs / HOUR).toFixed(0)}h; ` : '';
    selected.push({ url: s.feed.url, score: +s.score.toFixed(2), reason: prefix + s.reason });
  }

  const selectedUrls = new Set(selected.map((s) => s.url));
  const deferred = scored
    .filter((s) => !selectedUrls.has(s.feed.url))
    .map((s) => ({ url: s.feed.url, score: +s.score.toFixed(2), reason: `deferred — ${s.reason}` }));

  return { selected, deferred };
}

function main() {
  const args = process.argv.slice(2);
  const configPath = args.includes('--config') ? args[args.indexOf('--config') + 1] : join(HERE, 'schedule-config.json');
  const dateStr = args.includes('--date') ? args[args.indexOf('--date') + 1] : new Date().toISOString().slice(0, 10);
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const clocks = existsSync(join(CACHE, 'source-clocks.json'))
    ? JSON.parse(readFileSync(join(CACHE, 'source-clocks.json'), 'utf8')).sources
    : {};
  const affinityPath = join(REPO_ROOT, '.working/post-predictor-cache/news-affinity.json');
  const affinity = existsSync(affinityPath)
    ? JSON.parse(readFileSync(affinityPath, 'utf8')).pairs
    : [];
  const healthPath = join(REPO_ROOT, '.working/post-predictor-cache/feed-health.json');
  const feedHealth = {};
  if (existsSync(healthPath)) {
    for (const row of JSON.parse(readFileSync(healthPath, 'utf8')).feeds) feedHealth[row.feed] = row;
  }
  const statePath = join(CACHE, 'fetch-scheduler-state.json');
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { lastFetch: {}, recentYield: {} };

  // feed inventory from the pipeline's single source of truth
  const inventoryPath = join(REPO_ROOT, '.working/post-predictor-cache/feed-inventory.json');
  const inventory = existsSync(inventoryPath) ? JSON.parse(readFileSync(inventoryPath, 'utf8')) : null;
  if (!inventory) {
    console.error('feed inventory missing — run extract-feed-inventory first (see extract-cache-episodes.mjs)');
    process.exit(1);
  }

  const perSlotBudget = Math.max(1, Math.floor(config.fetchBudgetPerDay / config.slots.length));
  const plan = { generated: new Date().toISOString(), date: dateStr, config, slots: [] };

  // simulate the day forward, updating virtual lastFetch as slots assign feeds
  const virtualState = JSON.parse(JSON.stringify(state));
  for (const slot of config.slots) {
    const nowMs = slotTimeUtc(dateStr, slot);
    const { selected, deferred } = selectFeedsForSlot(inventory, virtualState, clocks, affinity, config, nowMs, perSlotBudget, feedHealth);
    for (const s of selected) virtualState.lastFetch[s.url] = nowMs;
    plan.slots.push({ slot, utc: new Date(nowMs).toISOString(), budget: perSlotBudget, selectedCount: selected.length, selected, deferredCount: deferred.length });
  }

  mkdirSync(CACHE, { recursive: true });
  writeFileSync(join(CACHE, 'fetch-schedule.json'), JSON.stringify(plan, null, 1));
  console.log(`plan for ${dateStr}: ${config.slots.length} slots × budget ${perSlotBudget}`);
  for (const s of plan.slots) {
    console.log(`  ${s.slot}: ${s.selectedCount} feeds selected, ${s.deferredCount} deferred`);
  }
  console.log('wrote cache/fetch-schedule.json');
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) main();
