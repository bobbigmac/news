#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  formatUtc,
  parseDate,
  rankFeedsForCheck,
  scoreFeedCheckPriority,
  selectFeedsToCheck,
} from './feed-check-priority.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKING = process.env.PODCAST_SKIPPER_WORKING || join(HERE, '..', '..', '.working');
const SAMPLE_DIR = join(WORKING, 'post-predictor-starter-sample');
const FEEDS_PATH = join(SAMPLE_DIR, 'feeds.json');
const CACHE_DIR = join(SAMPLE_DIR, 'cache');
const STATE_PATH = join(SAMPLE_DIR, 'state.json');
const OUT_DIR = join(WORKING, 'post-predictor-output', 'starter-sample');

const FORCE = process.argv.includes('--force');
const MIN_INTERVAL = Number(process.argv.find((a) => a.startsWith('--min-hours='))?.split('=')[1] || 6);
const LIMIT = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] || 10);

function decodeXml(input) {
  if (!input) return '';
  return String(input)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function stripTags(input) {
  return decodeXml(String(input || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function firstTagText(block, tag) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? m[1] : '';
}

function parseEpisodesFromXml(xml) {
  const items = [];
  const feedLower = xml.toLowerCase();
  const isAtom = feedLower.includes('<feed') && feedLower.includes('<entry');
  const blockRegex = isAtom
    ? /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi
    : /<item\b[^>]*>([\s\S]*?)<\/item>/gi;

  for (const match of xml.matchAll(blockRegex)) {
    const block = match[1];
    const title = firstTagText(block, 'title');
    const published = firstTagText(block, 'pubDate') || firstTagText(block, 'published') || firstTagText(block, 'updated');
    const date = parseDate(decodeXml(published));
    if (!date) continue;
    items.push({
      title: stripTags(title),
      publishedAt: formatUtc(date),
    });
  }
  return items.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
}

function loadJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function saveJson(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

function loadState() {
  return loadJson(STATE_PATH, { feeds: {} });
}

function loadCache(feedId) {
  const path = join(CACHE_DIR, `${feedId}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function saveCache(feed, episodes, fetchedAt) {
  const payload = {
    id: feed.id,
    name: feed.name,
    sourceUrl: feed.url,
    fetchedAt,
    episodeCount: episodes.length,
    episodes,
  };
  saveJson(join(CACHE_DIR, `${feed.id}.json`), payload);
  return payload;
}

async function fetchEpisodes(feed) {
  const response = await fetch(feed.url, {
    headers: {
      'user-agent': 'pod-stripper-starter-sample/1.0',
      accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.1',
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  return parseEpisodesFromXml(await response.text());
}

function shouldFetchFeed({ feed, cache, preScore, force }) {
  if (force) return { fetch: true, reason: 'forced' };
  if (!cache?.episodes?.length) return { fetch: true, reason: 'no_cache' };
  if (preScore.shouldCheckNow) return { fetch: true, reason: 'update_expected' };
  const nextCheckAt = parseDate(preScore.nextCheckAt);
  if (nextCheckAt && nextCheckAt.getTime() <= Date.now()) {
    return { fetch: true, reason: 'next_check_due' };
  }
  return { fetch: false, reason: 'deferred', nextCheckAt: preScore.nextCheckAt };
}

function buildReport(payload) {
  const lines = [
    '# Starter sample run',
    '',
    `**Generated:** ${payload.generatedAt}`,
    `**Feeds:** ${payload.feedCount}`,
    `**Fetched this run:** ${payload.fetchedThisRun.length}`,
    `**Used cache only:** ${payload.usedCacheOnly.length}`,
    '',
    '## Fetch decisions',
    '',
    '| Feed | Action | Reason | Priority | Due |',
    '|------|--------|--------|----------|-----|',
    ...payload.fetchLog.map((row) => (
      `| ${row.name} | ${row.action} | ${row.reason} | ${row.checkPriority ?? '—'} | ${row.dueStatus ?? '—'} |`
    )),
    '',
    '## Selected for update check (budget)',
    '',
    ...payload.selected.map((row) => `- **${row.name}** (${row.checkPriority}) — ${row.reason}`),
    '',
  ];
  return `${lines.join('\n')}\n`;
}

async function main() {
  const feeds = loadJson(FEEDS_PATH, []);
  if (!feeds.length) throw new Error(`No feeds in ${FEEDS_PATH}`);

  const state = loadState();
  const now = new Date();
  const fetchLog = [];
  const fetchedThisRun = [];
  const usedCacheOnly = [];
  const scoredInputs = [];

  for (const feed of feeds) {
    const feedState = state.feeds[feed.id] || {};
    const cache = loadCache(feed.id);
    const episodes = cache?.episodes || [];
    const preScore = scoreFeedCheckPriority({
      id: feed.id,
      name: feed.name,
      episodes,
      lastCheckedAt: feedState.lastCheckedAt || null,
      now,
      minCheckIntervalHours: MIN_INTERVAL,
    }, { includeAnalysis: false });

    const decision = shouldFetchFeed({ feed, cache, preScore, force: FORCE });
    let activeCache = cache;
    let action = 'cache';

    if (decision.fetch) {
      try {
        const fetchedAt = formatUtc(now);
        const freshEpisodes = await fetchEpisodes(feed);
        activeCache = saveCache(feed, freshEpisodes, fetchedAt);
        feedState.lastCheckedAt = fetchedAt;
        feedState.lastFetchedAt = fetchedAt;
        action = 'fetch';
        fetchedThisRun.push(feed.id);
      } catch (error) {
        fetchLog.push({
          id: feed.id,
          name: feed.name,
          action: 'error',
          reason: error.message,
          checkPriority: preScore.checkPriority,
          dueStatus: preScore.due?.status,
        });
        if (!cache?.episodes?.length) continue;
        action = 'cache_after_error';
      }
    } else {
      usedCacheOnly.push(feed.id);
    }

    state.feeds[feed.id] = feedState;
    scoredInputs.push({
      id: feed.id,
      name: feed.name,
      episodes: activeCache?.episodes || [],
      lastCheckedAt: feedState.lastCheckedAt || null,
      now,
      minCheckIntervalHours: MIN_INTERVAL,
      meta: {
        action,
        fetchReason: decision.reason,
        cacheFetchedAt: activeCache?.fetchedAt || null,
      },
    });

    if (action !== 'error') {
      fetchLog.push({
        id: feed.id,
        name: feed.name,
        action,
        reason: decision.reason,
        checkPriority: preScore.checkPriority,
        dueStatus: preScore.due?.status,
        nextCheckAt: preScore.nextCheckAt,
      });
    }
  }

  saveJson(STATE_PATH, state);

  const ranked = rankFeedsForCheck(
    scoredInputs.map(({ meta, ...input }) => input),
    { includeAnalysis: true },
  );
  const { selected } = selectFeedsToCheck(
    scoredInputs.map(({ meta, ...input }) => input),
    { limit: LIMIT, minCheckIntervalHours: MIN_INTERVAL },
  );

  const rankedWithMeta = ranked.map((row) => ({
    ...row,
    run: scoredInputs.find((input) => input.id === row.id)?.meta || {},
  }));

  const payload = {
    generatedAt: formatUtc(now),
    feedCount: feeds.length,
    fetchedThisRun,
    usedCacheOnly,
    fetchLog,
    selected,
    ranked: rankedWithMeta,
  };

  mkdirSync(OUT_DIR, { recursive: true });
  saveJson(join(OUT_DIR, 'results.json'), payload);
  writeFileSync(join(OUT_DIR, 'REPORT.md'), buildReport(payload));

  process.stdout.write(`${JSON.stringify({
    generatedAt: payload.generatedAt,
    feedCount: feeds.length,
    fetchedThisRun: fetchedThisRun.length,
    usedCacheOnly: usedCacheOnly.length,
    selected: selected.map((row) => ({ id: row.id, priority: row.checkPriority, due: row.due?.status })),
    taskmaster: rankedWithMeta.find((row) => row.id === 'taskmaster-the-podcast') || null,
  }, null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
