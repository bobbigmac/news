// source-history.js — permanent per-source publication record.
//
// The story store (stories.json) culls full records after MAX_PUBLISHED_AGE_DAYS,
// but publication-clock analysis (post-predictor) needs long horizons: a source's
// working-day pattern only emerges over weeks-to-months of observations. This
// artifact keeps the minimal trace for every story ever ingested — published
// datetime, url, headline stub — keyed by host, and is NEVER culled.
//
// Shape: { "host": { "<storyId>": { p, t, u } } } with compact keys:
//   p = published ISO string, t = headline stub (capped), u = url.
// Future web-scraped sources convert to the same standard shape at ingest, so
// this stays source-format-agnostic.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const CACHE_DIR = join(process.cwd(), 'cache');
const HISTORY_FILE = join(CACHE_DIR, 'source-history.json');
const TITLE_CAP = 120;

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function loadSourceHistory() {
  if (!existsSync(HISTORY_FILE)) return {};
  try { return JSON.parse(readFileSync(HISTORY_FILE, 'utf8')); } catch { return {}; }
}

export function saveSourceHistory(history) {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(HISTORY_FILE, JSON.stringify(history));
}

// Record stories into the history. Idempotent — keyed by story id, first
// observation wins (later re-fetches of the same story add nothing).
// Returns the number of newly recorded entries.
export function recordSourceHistory(stories, history = loadSourceHistory()) {
  let added = 0;
  for (const story of stories || []) {
    if (!story || !story.id || !story.published || !story.url) continue;
    const host = hostOf(story.url);
    if (!host) continue;
    if (!history[host]) history[host] = {};
    if (history[host][story.id]) continue;
    history[host][story.id] = {
      p: story.published,
      t: String(story.title || '').slice(0, TITLE_CAP),
      u: story.url,
    };
    added++;
  }
  if (added) saveSourceHistory(history);
  return added;
}
