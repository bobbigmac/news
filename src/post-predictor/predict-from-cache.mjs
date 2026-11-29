#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { basename, dirname, join, relative } from 'path';
import { fileURLToPath } from 'url';
import {
  formatUtc,
  selectFeedsToCheck,
} from './feed-check-priority.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKING = process.env.PODCAST_SKIPPER_WORKING || join(HERE, '..', '..', '.working');
const CACHE_DIR = join(WORKING, 'post-predictor-cache');
const OUT_DIR = join(WORKING, 'post-predictor-output', 'cache-queue');
const LIMIT = Number(process.argv[2] || 50);
const MIN_INTERVAL = Number(process.argv[3] || 6);

function walkJsonFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsonFiles(path));
    else if (entry.name.endsWith('.json') && entry.name !== 'manifest.json') out.push(path);
  }
  return out;
}

function loadFeedInput(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const rel = relative(CACHE_DIR, path);
  const [source, pool, file] = rel.split('/');
  const id = basename(path, '.json');
  return {
    id: `${source}/${pool}/${id}`,
    name: raw.title || raw.slug || id,
    episodes: raw.episodes || [],
    lastCheckedAt: raw.cacheFetchedAt || null,
    minCheckIntervalHours: MIN_INTERVAL,
    meta: { source, pool, id, cachePath: rel },
  };
}

function summarize(ranked) {
  const publishing = { active: 0, active_late: 0, likely_inactive: 0, inactive: 0 };
  const schedule = { regular: 0, moderate: 0, loose: 0, irregular: 0 };
  const tiers = { critical: 0, high: 0, normal: 0, low: 0, defer: 0, skip: 0 };
  const pattern = { daily: 0, weekly: 0, monthly: 0, random: 0 };

  for (const row of ranked) {
    const pub = row.publishing?.status || 'unknown';
    publishing[pub] = (publishing[pub] || 0) + 1;
    schedule[row.schedule?.tier || 'irregular'] = (schedule[row.schedule?.tier || 'irregular'] || 0) + 1;
    tiers[row.checkTier || 'skip'] = (tiers[row.checkTier || 'skip'] || 0) + 1;
    pattern[row.schedule?.kind || 'random'] = (pattern[row.schedule?.kind || 'random'] || 0) + 1;
  }

  return { publishing, schedule, tiers, pattern };
}

function buildReport(payload) {
  const s = payload.summary;
  const lines = [
    '# Cached Feed Queue Priority Report',
    '',
    `**Generated:** ${payload.generatedAt}`,
    `**Util:** \`feed-check-priority.mjs\` (portable, copy into podcasts/vodcasts)`,
    `**Output:** \`output/cache-queue/\` — other runs in \`output/\` and \`output/cache-run/\` untouched`,
    '',
    '## Queue summary',
    '',
    '| Metric | Count |',
    '|--------|------:|',
    `| Feeds ranked | ${payload.feedCount} |`,
    `| Selected to check now (budget ${payload.options.limit}) | ${payload.selectedCount} |`,
    `| Would defer / skip this run | ${payload.feedCount - payload.selectedCount} |`,
    '',
    '## Publishing status',
    '',
    `| Active | ${s.publishing.active || 0} |`,
    `| Active (overdue) | ${s.publishing.active_late || 0} |`,
    `| Likely inactive | ${s.publishing.likely_inactive || 0} |`,
    `| Inactive | ${s.publishing.inactive || 0} |`,
    '',
    '## Schedule regularity',
    '',
    `| Regular (≥0.75) | ${s.schedule.regular || 0} |`,
    `| Moderate | ${s.schedule.moderate || 0} |`,
    `| Loose | ${s.schedule.loose || 0} |`,
    `| Irregular | ${s.schedule.irregular || 0} |`,
    '',
    '## Check tiers',
    '',
    ...Object.entries(s.tiers).map(([tier, count]) => `- ${tier}: ${count}`),
    '',
    '## Top priority — check now',
    '',
    '| Priority | Feed | Tier | Due | Reason |',
    '|---------:|------|------|-----|--------|',
    ...payload.selected.slice(0, 30).map((row) => (
      `| ${row.checkPriority} | ${row.name} | ${row.checkTier} | ${row.due?.status || '—'} | ${String(row.reason || '').slice(0, 80)}… |`
    )),
    '',
  ];
  return `${lines.join('\n')}\n`;
}

function main() {
  // Adapted for news: walk the news pool (upstream walks podcasts/vodcasts).
  const paths = [
    ...walkJsonFiles(join(CACHE_DIR, 'news')),
  ];

  const feeds = paths.map(loadFeedInput).filter((feed) => feed.episodes?.length);
  const options = {
    limit: LIMIT,
    minCheckIntervalHours: MIN_INTERVAL,
    includeAnalysis: true,
  };

  const { selected, ranked, skipped } = selectFeedsToCheck(feeds, options);
  const summary = summarize(ranked);

  const payload = {
    generatedAt: formatUtc(new Date()),
    source: 'local-cache',
    util: 'feed-check-priority.mjs',
    feedCount: feeds.length,
    selectedCount: selected.length,
    options,
    summary,
    selected,
    skipped: skipped.slice(0, 100),
    ranked,
  };

  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(join(OUT_DIR, 'by-feed'), { recursive: true });
  writeFileSync(join(OUT_DIR, 'queue-priority.json'), `${JSON.stringify(payload, null, 2)}\n`);
  writeFileSync(join(OUT_DIR, 'summary.json'), `${JSON.stringify({ generatedAt: payload.generatedAt, summary, selectedCount: selected.length }, null, 2)}\n`);
  writeFileSync(join(OUT_DIR, 'REPORT.md'), buildReport(payload));

  for (const row of ranked) {
    const slug = String(row.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    writeFileSync(join(OUT_DIR, 'by-feed', `${slug}.json`), `${JSON.stringify(row, null, 2)}\n`);
  }

  process.stdout.write(`${JSON.stringify({
    generatedAt: payload.generatedAt,
    feedCount: feeds.length,
    selectedCount: selected.length,
    summary,
  }, null, 2)}\n`);
}

main();
