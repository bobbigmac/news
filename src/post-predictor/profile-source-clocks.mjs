#!/usr/bin/env node
/**
 * profile-source-clocks.mjs — per-source publication-clock profiles.
 *
 * News adaptation layer over the vendored post-predictor engine. The engine's
 * civil cadence projection (daily/weekly/monthly kinds) assumes day-plus gaps
 * between episodes; news sources publish many times per day, so we drive the
 * engine's phase machinery directly instead: folding timestamps at the DAY
 * cycle yields hour-of-day slots (with multi-slot detection — a source that
 * publishes mornings AND evenings gets both), folding at WEEK yields
 * day-of-week structure. Circular statistics throughout, from the engine.
 *
 * Precision gating comes first: date-only midnight-stamped timestamps carry no
 * time information at all, and CMS hour-rounding smears any shape. A source's
 * precision class gates how much its clock profile can be trusted downstream.
 *
 * Input:  cache/source-history.json  (permanent publication record, never culled)
 * Output: cache/source-clocks.json   (consumed by the scheduler + simulator)
 *
 * Usage: node src/post-predictor/profile-source-clocks.mjs [--min 8]
 */

import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import {
  cyclePhaseClusters,
  releaseTimeDistribution,
  normalizeEpisodes,
} from './feed-check-priority.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const CACHE = join(REPO_ROOT, 'cache');
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;

const args = process.argv.slice(2);
const MIN_STORIES = args.includes('--min') ? parseInt(args[args.indexOf('--min') + 1], 10) : 8;

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function classifyPrecision(dates) {
  let midnight = 0;
  let roundHour = 0;
  for (const d of dates) {
    const minuteOfHour = d.getUTCMinutes() + d.getUTCSeconds() / 60;
    if (d.getUTCHours() === 0 && minuteOfHour === 0) midnight++;
    if (minuteOfHour === 0) roundHour++;
  }
  const midnightShare = midnight / dates.length;
  const roundHourShare = roundHour / dates.length;
  if (midnightShare > 0.5) return { precision: 'date-only', midnightShare, roundHourShare };
  if (midnightShare > 0.15) return { precision: 'mixed-some-date-only', midnightShare, roundHourShare };
  if (roundHourShare > 0.5) return { precision: 'hour-rounded-cms', midnightShare, roundHourShare };
  return { precision: 'minute-precision', midnightShare, roundHourShare };
}

function profileHost(host, entries) {
  const dates = entries
    .map((entry) => new Date(entry.p))
    .filter((d) => !Number.isNaN(d.getTime()))
    .sort((a, b) => a - b);
  if (dates.length < MIN_STORIES) return null;

  const n = dates.length;
  const firstMs = dates[0].getTime();
  const lastMs = dates[n - 1].getTime();
  const spanDays = Math.max((lastMs - firstMs) / DAY, 0.5);

  // --- precision gate ---
  const { precision, midnightShare, roundHourShare } = classifyPrecision(dates);

  // --- engine-driven phase analysis ---
  const items = normalizeEpisodes(dates.map((d) => ({ publishedAt: d })));
  const anchorMs = items[0].date.getTime();
  const asOfMs = Date.now();

  const dayFold = cyclePhaseClusters(items, DAY, anchorMs, asOfMs);
  const weekFold = cyclePhaseClusters(items, WEEK, anchorMs, asOfMs);
  const release = releaseTimeDistribution(items, DAY);

  // Hour-of-day slots: phase clusters over the day cycle. support = fraction
  // of observed days the slot fired; spreadHours = concentration width.
  const hourSlots = dayFold.clusters
    .filter((c) => c.support >= 0.25)
    .map((c) => ({
      hourUTC: round(c.centerMs / 3600000, 1),
      spreadHours: round(c.spreadMs / 3600000, 1),
      support: round(c.support, 2),
    }))
    .sort((a, b) => b.support - a.support)
    .slice(0, 6);

  // Shape classification: how much of the day's mass concentrates in strong slots
  const totalRows = dayFold.clusters.reduce((a, c) => a + c.rows, 0) || 1;
  const strongSlotMass = dayFold.clusters
    .filter((c) => c.support >= 0.42)
    .reduce((a, c) => a + c.rows, 0) / totalRows;

  // Week structure
  const dow = new Array(7).fill(0);
  for (const d of dates) dow[d.getUTCDay()]++;
  const weekendShare = (dow[0] + dow[6]) / n;
  let weekShape = 'seven-days';
  if (weekendShare < (2 / 7) * 0.45) weekShape = 'weekday-only';
  else if (weekendShare < (2 / 7) * 0.8) weekShape = 'weekday-leaning';
  else if (weekendShare > (2 / 7) * 1.4) weekShape = 'weekend-skewed';

  const weeklySlots = weekFold.clusters
    .filter((c) => c.support >= 0.3)
    .map((c) => ({
      phaseDays: round(c.centerMs / DAY, 1),
      support: round(c.support, 2),
    }))
    .sort((a, b) => b.support - a.support)
    .slice(0, 4);

  // --- data sufficiency: what claims can this horizon support? ---
  const weekendsObserved = Math.floor(spanDays / 7);
  const sufficiency = {
    observations: n,
    spanDays: round(spanDays, 1),
    weekShapeTrusted: weekendsObserved >= 2 && n >= 30,
    hourShapeTrusted: n >= 40 && precision !== 'date-only',
  };

  // Volume — stories per ACTIVE day (days with at least one story)
  const activeDays = new Set(dates.map((d) => d.toISOString().slice(0, 10))).size;
  const storiesPerActiveDay = round(n / Math.max(activeDays, 1), 2);
  const storiesPerDay = round(n / spanDays, 2);

  // Clock trust verdict — how the scheduler should treat this source.
  // Spread width is the crux: a "slot" ±7h wide covers half the day and IS
  // flatness, not a clock. Tight slots (<=3h) are targeting-grade; medium
  // (3-6h) are a broad rhythm; wider is flat. Hour-rounded precision smears
  // every measurement, so it caps trust at broad-rhythm.
  const tightMass = dayFold.clusters
    .filter((c) => c.support >= 0.42 && c.spreadMs <= 3 * 3600000)
    .reduce((a, c) => a + c.rows, 0) / totalRows;
  const broadMass = dayFold.clusters
    .filter((c) => c.support >= 0.42 && c.spreadMs <= 6 * 3600000)
    .reduce((a, c) => a + c.rows, 0) / totalRows;

  let clockTrust;
  if (precision === 'date-only') clockTrust = 'none-date-only';
  else if (!sufficiency.hourShapeTrusted) clockTrust = 'insufficient-data';
  else if (tightMass > 0.5 && precision === 'minute-precision') clockTrust = 'clocked';
  else if (broadMass > 0.5 && tightMass > 0.3 && precision === 'minute-precision') clockTrust = 'clocked';
  else if (broadMass > 0.5) clockTrust = 'broad-rhythm';
  else if (release.confidence >= 0.35 && release.spreadSeconds <= 6 * 3600) clockTrust = 'broad-rhythm';
  else clockTrust = 'flat';

  // targeting-grade slots only (tight enough to aim a fetch at)
  const targetSlots = hourSlots.filter((s) => s.spreadHours <= 4);

  return {
    host,
    stories: n,
    precision,
    midnightShare: round(midnightShare, 2),
    roundHourShare: round(roundHourShare, 2),
    clockTrust,
    strongSlotMass: round(strongSlotMass, 2),
    tightMass: round(tightMass, 2),
    broadMass: round(broadMass, 2),
    targetSlots,
    hourSlots,
    releaseHourUTC: round(release.secondOfDay / 3600, 1),
    releaseSpreadHours: round(release.spreadSeconds / 3600, 1),
    releaseConfidence: round(release.confidence, 2),
    weekShape,
    weekendShare: round(weekendShare, 2),
    dowShares: dow.map((c) => round(c / n, 3)),
    weeklySlots,
    storiesPerDay,
    storiesPerActiveDay,
    activeDays,
    spanDays: round(spanDays, 1),
    firstSeen: dates[0].toISOString(),
    lastSeen: dates[n - 1].toISOString(),
    sufficiency,
  };
}

function expectedYieldPerHour(profile) {
  // Flat all-hours approximation of instantaneous publication rate per UTC hour,
  // derived from the hour slots: each slot contributes its support-weighted mass
  // spread across its width. Used by the scheduler to integrate expected items
  // over an elapsed window. Sources with no trusted shape get a flat profile.
  const rates = new Array(24).fill(1 / 24);
  if (profile.clockTrust === 'clocked' || profile.clockTrust === 'broad-rhythm') {
    const weights = new Array(24).fill(0);
    for (const slot of profile.hourSlots.length ? profile.hourSlots : [{ hourUTC: profile.releaseHourUTC, spreadHours: profile.releaseSpreadHours, support: 1 }]) {
      const width = Math.max(slot.spreadHours * 2, 2);
      const half = width / 2;
      for (let h = 0; h < 24; h++) {
        let dist = Math.abs(h + 0.5 - slot.hourUTC);
        dist = Math.min(dist, 24 - dist);
        if (dist <= half) weights[h] += slot.support * (1 - dist / (half + 0.001));
      }
    }
    const total = weights.reduce((a, b) => a + b, 0);
    if (total > 0) for (let h = 0; h < 24; h++) rates[h] = weights[h] / total;
  }
  // Weekday gating: scale the whole day by relative day-of-week activity
  return rates;
}

function main() {
  const history = JSON.parse(readFileSync(join(CACHE, 'source-history.json'), 'utf8'));
  const profiles = {};

  for (const [host, entriesObj] of Object.entries(history)) {
    const entries = Object.values(entriesObj);
    const profile = profileHost(host, entries);
    if (!profile) continue;
    profile.hourlyRates = expectedYieldPerHour(profile).map((r) => round(r, 4));
    profiles[host] = profile;
  }

  const payload = {
    generated: new Date().toISOString(),
    minStories: MIN_STORIES,
    sourceCount: Object.keys(profiles).length,
    sources: profiles,
  };
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(join(CACHE, 'source-clocks.json'), JSON.stringify(payload));

  // Summary
  const byTrust = {};
  for (const p of Object.values(profiles)) byTrust[p.clockTrust] = (byTrust[p.clockTrust] || 0) + 1;
  console.log(`profiled ${payload.sourceCount} sources:`, JSON.stringify(byTrust));

  const clocked = Object.values(profiles).filter((p) => p.clockTrust === 'clocked');
  console.log(`\nclocked examples (strong hour-of-day structure):`);
  for (const p of clocked.slice(0, 12)) {
    const slots = p.hourSlots.slice(0, 3).map((s) => `${s.hourUTC}±${s.spreadHours}h@${Math.round(s.support * 100)}%`).join(' ');
    console.log(`  ${p.host.padEnd(30)} ${String(p.stories).padStart(4)}st ${p.storiesPerDay}/day ${p.weekShape.padEnd(15)} ${slots}`);
  }
  console.log(`\nwrote cache/source-clocks.json`);
}

main();
