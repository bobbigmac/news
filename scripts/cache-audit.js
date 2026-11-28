// Cache + source audit: what the cache files store, how big they are, what
// dominates them, whether configured feeds are actually delivering, and which
// ingested sources yield nothing. Read-only — probes feeds over HTTP but never
// writes cache state.
//
//   node scripts/cache-audit.js            full report incl. live feed probe
//   node scripts/cache-audit.js --no-feeds cache-only report (no network)

import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import { join } from 'path';
import Parser from 'rss-parser';
import { feedInventory } from './fetch-rss.js';

const CACHE_DIR = 'cache';
const MB = n => (n / 1048576).toFixed(1) + 'MB';

function loadJsonSafe(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

function fieldBreakdown(records, limit = 6) {
  const bytes = {};
  for (const r of records) {
    for (const [k, v] of Object.entries(r)) bytes[k] = (bytes[k] || 0) + JSON.stringify(v ?? '').length;
  }
  return Object.entries(bytes).sort((a, b) => b[1] - a[1]).slice(0, limit)
    .map(([k, v]) => `${k} ${MB(v)}`).join(', ');
}

// ---------- section 1: cache file anatomy ----------

function auditCacheFiles() {
  console.log('=== cache files ===');
  if (!existsSync(CACHE_DIR)) { console.log('  no cache/ directory'); return; }
  for (const f of readdirSync(CACHE_DIR).sort()) {
    const p = join(CACHE_DIR, f);
    const st = statSync(p);
    if (st.isDirectory()) {
      const files = readdirSync(p);
      const total = files.reduce((a, x) => a + statSync(join(p, x)).size, 0);
      const sizes = files.map(x => statSync(join(p, x)).size).sort((a, b) => b - a);
      console.log(`  ${(f + '/').padEnd(26)} ${MB(total).padStart(8)}  ${files.length} files, largest ${MB(sizes[0] || 0)}`);
      continue;
    }
    const d = f.endsWith('.json') ? loadJsonSafe(p) : null;
    let shape = '';
    if (Array.isArray(d)) shape = `${d.length} records`;
    else if (d && typeof d === 'object') {
      shape = Object.entries(d).slice(0, 4)
        .map(([k, v]) => `${k}:${Array.isArray(v) ? v.length : typeof v === 'object' ? Object.keys(v).length : v}`)
        .join(' ');
    }
    console.log(`  ${f.padEnd(26)} ${MB(st.size).padStart(8)}  ${shape}`);
  }
}

// ---------- section 2: what dominates the big stores ----------

function auditStores() {
  console.log('\n=== store anatomy (top byte-hogs) ===');
  const digest = loadJsonSafe(join(CACHE_DIR, 'digest.json'));
  if (digest) {
    const stories = (digest.clusters || []).flatMap(c => c.stories || []);
    console.log(`  digest: ${digest.clusters?.length} clusters, ${stories.length} story refs`);
    console.log(`    story fields: ${fieldBreakdown(stories)}`);
    const clusterOnly = (digest.clusters || []).map(({ stories, ...rest }) => rest);
    console.log(`    cluster fields: ${fieldBreakdown(clusterOnly)}`);
    // duplication check: how many story ids appear in >1 cluster
    const idCount = {};
    for (const s of stories) if (s.id) idCount[s.id] = (idCount[s.id] || 0) + 1;
    const dupes = Object.values(idCount).filter(n => n > 1).length;
    if (dupes) console.log(`    WARNING: ${dupes} story ids appear in multiple clusters`);
  }
  const store = loadJsonSafe(join(CACHE_DIR, 'stories.json'));
  if (store) {
    const arr = Array.isArray(store.stories) ? store.stories : Object.values(store.stories || {});
    console.log(`  stories.json: ${arr.length} stories — ${fieldBreakdown(arr)}`);
  }
  const shardDir = join(CACHE_DIR, 'embeddings');
  if (existsSync(shardDir)) {
    const files = readdirSync(shardDir).filter(f => f.endsWith('.json'));
    let totalVecs = 0;
    for (const f of files) {
      const d = loadJsonSafe(join(shardDir, f));
      if (d) totalVecs += Object.keys(d).length;
    }
    const totalBytes = files.reduce((a, f) => a + statSync(join(shardDir, f)).size, 0);
    console.log(`  embeddings: ${totalVecs} vectors in ${files.length} shards, ${MB(totalBytes)} total (~${Math.round(totalBytes / Math.max(totalVecs, 1))}B/vector)`);
    const largest = Math.max(...files.map(f => statSync(join(shardDir, f)).size));
    console.log(`    projection: at 3x corpus the largest shard is ~${MB(largest * 3)} — the 100MB per-file ceiling is per-shard, so this holds to ~45x current corpus`);
  } else if (existsSync(join(CACHE_DIR, 'embeddings.json'))) {
    console.log('  embeddings: LEGACY MONOLITH still present — run the summariser once to migrate');
  }
}

// ---------- section 3: per-source yields ----------

function auditSourceYields() {
  console.log('\n=== source yields (story store) ===');
  const store = loadJsonSafe(join(CACHE_DIR, 'stories.json'));
  if (!store) { console.log('  no story store'); return {}; }
  const arr = Array.isArray(store.stories) ? store.stories : Object.values(store.stories || {});
  const bySource = {};
  for (const s of arr) {
    let host = '';
    try { host = new URL(s.url).hostname.replace(/^www\./, ''); } catch { host = s.source || '(unknown)'; }
    bySource[host] = (bySource[host] || 0) + 1;
  }
  const ranked = Object.entries(bySource).sort((a, b) => b[1] - a[1]);
  console.log(`  ${ranked.length} distinct hosts, ${arr.length} stories`);
  console.log(`  top: ${ranked.slice(0, 10).map(([h, n]) => `${h}(${n})`).join(' ')}`);
  const thin = ranked.filter(([, n]) => n <= 2);
  console.log(`  thin tail: ${thin.length} hosts with <=2 stories`);
  return bySource;
}

// ---------- section 4: live feed probe ----------

async function probeFeeds() {
  console.log('\n=== live feed probe ===');
  const parser = new Parser({
    timeout: 15000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      'Accept': 'application/rss+xml, application/xml, text/xml, */*',
    },
  });
  const feeds = feedInventory();
  const results = [];
  const CONCURRENCY = 4;
  let i = 0;
  async function worker() {
    while (i < feeds.length) {
      const f = feeds[i++];
      try {
        const parsed = await parser.parseURL(f.url);
        const items = parsed.items?.length || 0;
        const newest = items ? Math.max(...parsed.items.map(x => Date.parse(x.isoDate || x.pubDate || 0) || 0)) : 0;
        const ageH = newest ? Math.round((Date.now() - newest) / 3600000) : null;
        results.push({ ...f, status: items ? 'ok' : 'EMPTY', items, ageH });
      } catch (e) {
        const msg = String(e.message || e).slice(0, 60);
        results.push({ ...f, status: 'ERROR', items: 0, error: msg });
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const dead = results.filter(r => r.items === 0);
  const stale = results.filter(r => r.items > 0 && r.ageH != null && r.ageH > 72);
  console.log(`  ${results.length} feeds probed: ${results.length - dead.length} delivering, ${dead.length} zero-articles, ${stale.length} stale (>72h since newest item)`);
  if (dead.length) {
    console.log('  ZERO-ARTICLE feeds:');
    for (const r of dead) console.log(`    [${r.group}] ${r.url} — ${r.status}${r.error ? ': ' + r.error : ''}`);
  }
  if (stale.length) {
    console.log('  STALE feeds:');
    for (const r of stale) console.log(`    [${r.group}] ${r.url} — newest item ${r.ageH}h old`);
  }
  const healthy = results.filter(r => r.items > 0).sort((a, b) => b.items - a.items);
  console.log(`  healthiest: ${healthy.slice(0, 5).map(r => `${r.url.replace(/https?:\/\/(www\.)?/, '').slice(0, 40)}(${r.items})`).join(' ')}`);
  return results;
}

// ---------- main ----------

const args = process.argv.slice(2);
auditCacheFiles();
auditStores();
auditSourceYields();
if (!args.includes('--no-feeds')) {
  await probeFeeds();
} else {
  console.log('\n(feed probe skipped — drop --no-feeds to include it)');
}
