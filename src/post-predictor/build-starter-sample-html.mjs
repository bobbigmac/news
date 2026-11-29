#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  buildFeedVisualization,
  scoreFeedCheckPriority,
} from './feed-check-priority.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKING = process.env.PODCAST_SKIPPER_WORKING || join(HERE, '..', '..', '.working');
const SAMPLE_DIR = join(WORKING, 'post-predictor-starter-sample');
const FEEDS_PATH = join(SAMPLE_DIR, 'feeds.json');
const CACHE_DIR = join(SAMPLE_DIR, 'cache');
const STATE_PATH = join(SAMPLE_DIR, 'state.json');
const OUT_HTML = join(SAMPLE_DIR, 'index.html');
const OUT_DATA = join(SAMPLE_DIR, 'chart-data.json');

const HISTORY_DAYS = Number(process.argv.find((a) => a.startsWith('--history-days='))?.split('=')[1] || 120);
const FORECAST_COUNT = Number(process.argv.find((a) => a.startsWith('--forecast='))?.split('=')[1] || 8);

function loadJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildPayload() {
  const feeds = loadJson(FEEDS_PATH, []);
  const state = loadJson(STATE_PATH, { feeds: {} });
  const now = new Date();
  const rows = [];

  for (const feed of feeds) {
    const cachePath = join(CACHE_DIR, `${feed.id}.json`);
    if (!existsSync(cachePath)) {
      rows.push({ id: feed.id, name: feed.name, error: 'no cache' });
      continue;
    }
    const cache = JSON.parse(readFileSync(cachePath, 'utf8'));
    const feedState = state.feeds[feed.id] || {};
    const input = {
      id: feed.id,
      name: feed.name,
      episodes: cache.episodes || [],
      lastCheckedAt: feedState.lastCheckedAt || cache.fetchedAt || null,
      now,
      minCheckIntervalHours: 6,
    };
    const chart = buildFeedVisualization(input, {
      historyDays: HISTORY_DAYS,
      forecastCount: FORECAST_COUNT,
    });
    const priority = scoreFeedCheckPriority(input, { includeAnalysis: false });
    if (chart.error) {
      rows.push({ id: feed.id, name: feed.name, error: chart.error });
      continue;
    }
    rows.push({
      ...chart,
      priority: {
        checkPriority: priority.checkPriority,
        checkTier: priority.checkTier,
        shouldCheckNow: priority.shouldCheckNow,
        nextCheckAt: priority.nextCheckAt,
        reason: priority.reason,
        due: priority.due,
      },
      cacheFetchedAt: cache.fetchedAt,
    });
  }

  return {
    generatedAt: now.toISOString(),
    historyDays: HISTORY_DAYS,
    forecastCount: FORECAST_COUNT,
    feedCount: rows.length,
    feeds: rows,
  };
}

function htmlPage(payload) {
  const dataJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Starter sample — episode curves</title>
  <style>
    :root {
      --bg: #0f1419;
      --panel: #1a2332;
      --text: #e7ecf3;
      --muted: #8b9bb4;
      --curve: #4da3ff;
      --curve-fill: rgba(77, 163, 255, 0.12);
      --projected: #ffb347;
      --episode: #5fd38d;
      --forecast: #ff6b6b;
      --next: #d896ff;
      --now: #f0f0f0;
      --border: #2a3544;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font: 14px/1.45 system-ui, sans-serif;
      background: var(--bg);
      color: var(--text);
    }
    header {
      padding: 1.25rem 1.5rem;
      border-bottom: 1px solid var(--border);
      background: #121a24;
    }
    header h1 { margin: 0 0 0.35rem; font-size: 1.25rem; }
    header p { margin: 0; color: var(--muted); font-size: 0.9rem; }
    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 1rem;
      margin-top: 0.75rem;
      font-size: 0.8rem;
    }
    .legend span { display: inline-flex; align-items: center; gap: 0.35rem; }
    .swatch { width: 14px; height: 14px; border-radius: 2px; display: inline-block; }
    main { padding: 1rem 1.5rem 2rem; max-width: 1100px; margin: 0 auto; }
    .feed {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 1rem 1rem 0.75rem;
      margin-bottom: 1rem;
    }
    .feed-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.5rem 1rem;
      margin-bottom: 0.5rem;
    }
    .feed-head h2 { margin: 0; font-size: 1rem; font-weight: 600; }
    .meta { color: var(--muted); font-size: 0.8rem; }
    .badges { display: flex; flex-wrap: wrap; gap: 0.35rem; }
    .badge {
      font-size: 0.72rem;
      padding: 0.15rem 0.45rem;
      border-radius: 999px;
      background: #243044;
      color: var(--muted);
    }
    .badge.tier-critical, .badge.tier-high { color: #ffb4b4; background: #3a2222; }
    .badge.tier-normal { color: #ffe0a8; background: #3a3020; }
    .badge.tier-low, .badge.tier-defer, .badge.tier-skip { color: #a8c4ff; }
    .chart-wrap { width: 100%; overflow-x: auto; }
    svg.chart {
      width: 100%;
      min-width: 640px;
      height: 150px;
      display: block;
    }
    .feed.error { opacity: 0.7; }
    .tooltip {
      position: fixed;
      pointer-events: none;
      background: #000c;
      border: 1px solid var(--border);
      padding: 0.35rem 0.5rem;
      border-radius: 6px;
      font-size: 0.75rem;
      max-width: 320px;
      display: none;
      z-index: 10;
    }
  </style>
</head>
<body>
  <header>
    <h1>Starter sample — episodes, forecasts &amp; activity curves</h1>
    <p id="subtitle"></p>
    <div class="legend">
      <span><i class="swatch" style="background:var(--curve-fill);border:1px solid var(--curve)"></i> Activity curve</span>
      <span><i class="swatch" style="background:transparent;border:2px dashed var(--projected)"></i> Projected curve</span>
      <span><i class="swatch" style="background:var(--episode)"></i> Known episode</span>
      <span><i class="swatch" style="background:var(--forecast)"></i> Forecast episode</span>
      <span><i class="swatch" style="background:var(--next)"></i> Next episode (due)</span>
      <span><i class="swatch" style="background:var(--now)"></i> Now</span>
    </div>
  </header>
  <main id="feeds"></main>
  <div class="tooltip" id="tooltip"></div>
  <script type="application/json" id="chart-data">${dataJson}</script>
  <script>
    const DATA = JSON.parse(document.getElementById('chart-data').textContent);
    const tooltip = document.getElementById('tooltip');
    document.getElementById('subtitle').textContent =
      \`\${DATA.feedCount} feeds · \${DATA.historyDays}d history · \${DATA.forecastCount} forecasts · generated \${DATA.generatedAt.slice(0, 19)}Z\`;

    const W = 960;
    const H = 150;
    const pad = { l: 8, r: 8, t: 12, b: 28 };
    const innerW = W - pad.l - pad.r;
    const innerH = H - pad.t - pad.b;

    function xScale(minT, maxT) {
      const span = Math.max(maxT - minT, 1);
      return (t) => pad.l + ((t - minT) / span) * innerW;
    }

    function yCurve(v) {
      return pad.t + (1 - Math.max(0, Math.min(1, v))) * innerH;
    }

    function yEpisode() {
      return pad.t + innerH + 6;
    }

    function fmtDate(ms) {
      return new Date(ms).toISOString().slice(0, 10);
    }

    function showTip(evt, text) {
      tooltip.style.display = 'block';
      tooltip.textContent = text;
      tooltip.style.left = (evt.clientX + 12) + 'px';
      tooltip.style.top = (evt.clientY + 12) + 'px';
    }

    function hideTip() { tooltip.style.display = 'none'; }

    function polyline(points, xFn, yFn) {
      return points.map((p) => \`\${xFn(p.t).toFixed(1)},\${yFn(p.value ?? p.v ?? 0).toFixed(1)}\`).join(' ');
    }

    function parseMs(value) {
      if (!value) return null;
      const ms = Date.parse(value);
      return Number.isFinite(ms) ? ms : null;
    }

    function addVLine(svg, xFn, t, color, dash, label) {
      if (t == null) return;
      const gx = xFn(t);
      const line = document.createElementNS(svg.namespaceURI, 'line');
      line.setAttribute('x1', gx); line.setAttribute('x2', gx);
      line.setAttribute('y1', pad.t); line.setAttribute('y2', pad.t + innerH + 10);
      line.setAttribute('stroke', color); line.setAttribute('stroke-width', '1.5');
      if (dash) line.setAttribute('stroke-dasharray', dash);
      svg.appendChild(line);
      if (label) {
        line.addEventListener('mouseenter', (e) => showTip(e, label + ' · ' + fmtDate(t)));
        line.addEventListener('mousemove', (e) => showTip(e, label + ' · ' + fmtDate(t)));
        line.addEventListener('mouseleave', hideTip);
      }
    }

    function renderFeed(feed) {
      const el = document.createElement('article');
      el.className = 'feed' + (feed.error ? ' error' : '');
      if (feed.error) {
        el.innerHTML = \`<div class="feed-head"><h2>\${feed.name}</h2><span class="meta">\${feed.error}</span></div>\`;
        return el;
      }

      const p = feed.priority || {};
      const s = feed.summary || {};
      const due = s.due || p.due || {};
      const nextMs = parseMs(due.nextEpisodeAt);
      const badges = [
        \`<span class="badge tier-\${p.checkTier || 'skip'}">\${p.checkTier || '?'} · \${p.checkPriority ?? '—'}</span>\`,
        \`<span class="badge">\${s.pattern?.kind || '?'} \${s.pattern?.confidence ?? ''}</span>\`,
        \`<span class="badge">due: \${due.status || '?'}</span>\`,
        nextMs ? \`<span class="badge">next: \${fmtDate(nextMs)}</span>\` : '',
        \`<span class="badge">\${feed.cadenceDays ?? '?'}d cadence · \${feed.cycleDays ?? '?'}d cycle</span>\`,
        \`<span class="badge">\${feed.episodes?.length || 0} eps in view</span>\`,
      ].filter(Boolean).join('');

      el.innerHTML = \`
        <div class="feed-head">
          <div>
            <h2>\${feed.name}</h2>
            <div class="meta">\${p.reason || ''}</div>
          </div>
          <div class="badges">\${badges}</div>
        </div>
        <div class="chart-wrap"></div>\`;

      const wrap = el.querySelector('.chart-wrap');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', \`0 0 \${W} \${H}\`);
      svg.setAttribute('class', 'chart');

      const minT = feed.window.startMs;
      const maxT = feed.window.endMs;
      const x = xScale(minT, maxT);

      // grid + x labels
      const months = 5;
      for (let i = 0; i <= months; i += 1) {
        const t = minT + ((maxT - minT) * i) / months;
        const gx = x(t);
        const line = document.createElementNS(svg.namespaceURI, 'line');
        line.setAttribute('x1', gx); line.setAttribute('x2', gx);
        line.setAttribute('y1', pad.t); line.setAttribute('y2', pad.t + innerH);
        line.setAttribute('stroke', '#2a3544'); line.setAttribute('stroke-width', '1');
        svg.appendChild(line);
        const label = document.createElementNS(svg.namespaceURI, 'text');
        label.setAttribute('x', gx); label.setAttribute('y', H - 6);
        label.setAttribute('fill', '#8b9bb4'); label.setAttribute('font-size', '10');
        label.setAttribute('text-anchor', 'middle');
        label.textContent = fmtDate(t);
        svg.appendChild(label);
      }

      // activity curve fill
      if (feed.curve?.length) {
        const areaPts = feed.curve.map((p) => \`\${x(p.t).toFixed(1)},\${yCurve(p.value).toFixed(1)}\`);
        const base = \`\${x(feed.curve[feed.curve.length - 1].t).toFixed(1)},\${yCurve(0).toFixed(1)} \${x(feed.curve[0].t).toFixed(1)},\${yCurve(0).toFixed(1)}\`;
        const poly = document.createElementNS(svg.namespaceURI, 'polygon');
        poly.setAttribute('points', areaPts.join(' ') + ' ' + base);
        poly.setAttribute('fill', 'rgba(77,163,255,0.12)');
        svg.appendChild(poly);
        const line = document.createElementNS(svg.namespaceURI, 'polyline');
        line.setAttribute('points', polyline(feed.curve, x, (p) => yCurve(p.value)));
        line.setAttribute('fill', 'none');
        line.setAttribute('stroke', '#4da3ff');
        line.setAttribute('stroke-width', '2');
        svg.appendChild(line);
      }

      // projected / identified curve overlay across full window
      if (feed.projectedCurve?.length) {
        const line = document.createElementNS(svg.namespaceURI, 'polyline');
        line.setAttribute('points', polyline(feed.projectedCurve, x, (p) => yCurve(p.value)));
        line.setAttribute('fill', 'none');
        line.setAttribute('stroke', '#ffb347');
        line.setAttribute('stroke-width', '2');
        line.setAttribute('stroke-dasharray', '6 4');
        svg.appendChild(line);
      }

      // due window markers
      addVLine(svg, x, parseMs(due.probablyBy), '#8b9bb4', '2 4', 'Probably by');
      addVLine(svg, x, parseMs(due.definitelyBy), '#8b9bb4', '2 4', 'Definitely by');
      addVLine(svg, x, nextMs, '#d896ff', null, 'Next episode');

      // now line
      addVLine(svg, x, feed.window.asOfMs, '#f0f0f0', '4 3', 'Now');

      // episodes
      for (const ep of feed.episodes || []) {
        const cx = x(ep.t);
        const stem = document.createElementNS(svg.namespaceURI, 'line');
        stem.setAttribute('x1', cx); stem.setAttribute('x2', cx);
        stem.setAttribute('y1', yEpisode() - 10); stem.setAttribute('y2', yEpisode());
        stem.setAttribute('stroke', '#5fd38d'); stem.setAttribute('stroke-width', '1.5');
        svg.appendChild(stem);
        const dot = document.createElementNS(svg.namespaceURI, 'circle');
        dot.setAttribute('cx', cx); dot.setAttribute('cy', yEpisode() - 10);
        dot.setAttribute('r', '3'); dot.setAttribute('fill', '#5fd38d');
        dot.addEventListener('mouseenter', (e) => showTip(e, fmtDate(ep.t) + ': ' + (ep.title || '')));
        dot.addEventListener('mousemove', (e) => showTip(e, fmtDate(ep.t) + ': ' + (ep.title || '')));
        dot.addEventListener('mouseleave', hideTip);
        svg.appendChild(dot);
      }

      // forecasts
      for (const fc of feed.forecasts || []) {
        const cx = x(fc.t);
        const tri = document.createElementNS(svg.namespaceURI, 'polygon');
        const y = yEpisode() - 16;
        tri.setAttribute('points', \`\${cx},\${y - 5} \${cx - 4},\${y + 4} \${cx + 4},\${y + 4}\`);
        tri.setAttribute('fill', '#ff6b6b');
        tri.setAttribute('stroke', '#fff');
        tri.setAttribute('stroke-width', '0.5');
        tri.addEventListener('mouseenter', (e) => showTip(e, \`Forecast #\${fc.index} · \${fmtDate(fc.t)} · \${fc.basis || ''} · conf \${fc.confidence}\`));
        tri.addEventListener('mousemove', (e) => showTip(e, \`Forecast #\${fc.index} · \${fmtDate(fc.t)} · \${fc.basis || ''} · conf \${fc.confidence}\`));
        tri.addEventListener('mouseleave', hideTip);
        svg.appendChild(tri);
      }

      wrap.appendChild(svg);
      return el;
    }

    const root = document.getElementById('feeds');
    for (const feed of DATA.feeds) {
      root.appendChild(renderFeed(feed));
    }
  </script>
</body>
</html>`;
}

function main() {
  const payload = buildPayload();
  mkdirSync(SAMPLE_DIR, { recursive: true });
  writeFileSync(OUT_DATA, `${JSON.stringify(payload, null, 2)}\n`);
  writeFileSync(OUT_HTML, htmlPage(payload));
  process.stdout.write(`Wrote ${OUT_HTML}\n${OUT_DATA}\nfeeds: ${payload.feedCount}\n`);
}

main();
