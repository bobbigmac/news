import { defineConfig } from 'vite';
import { splitClientDigest } from './scripts/digest-split.js';
import { loadMeasuredAxes } from './scripts/measured-axes.js';
import { renderMeasuredFilters, renderMeasuredSourcesMain } from './scripts/static-pages/measured-sources-html.js';
import { renderRelationshipsMain } from './scripts/static-pages/relationships-html.js';
import { indentHtml } from './scripts/static-pages/html.js';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { fileURLToPath, URL } from 'node:url';

const CACHE_DIR = 'cache';
let measuredFiltersHtml;
let measuredMainHtml;
let relationshipsMainHtml;

function loadJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

function replacePrerenderPlaceholder(html, name, content) {
  const marker = `<!--prerender:${name}-->`;
  if (!html.includes(marker)) {
    throw new Error(`Missing static-content placeholder ${marker}`);
  }
  return html.replace(marker, `\n${indentHtml(content)}\n`);
}

export default defineConfig({
  root: 'src',
  base: './',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./src/index.html', import.meta.url)),
        relationships: fileURLToPath(new URL('./src/relationships.html', import.meta.url)),
        measuredSources: fileURLToPath(new URL('./src/measured-sources.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 8000,
    open: '/',
  },
  define: {
    // Inject digest data at build time for preview
  },
  plugins: [
    {
      name: 'prerender-static-content-pages',
      transformIndexHtml(html, ctx) {
        if (ctx.filename.endsWith('measured-sources.html')) {
          measuredFiltersHtml ||= renderMeasuredFilters();
          measuredMainHtml ||= renderMeasuredSourcesMain();
          let output = replacePrerenderPlaceholder(html, 'measured-filters', measuredFiltersHtml);
          output = replacePrerenderPlaceholder(output, 'measured-main', measuredMainHtml);
          return output;
        }
        if (ctx.filename.endsWith('relationships.html')) {
          relationshipsMainHtml ||= renderRelationshipsMain();
          return replacePrerenderPlaceholder(html, 'relationships-main', relationshipsMainHtml);
        }
        return html;
      },
    },
    {
      name: 'inject-digest',
      transformIndexHtml(html) {
        // In dev, serve digest.json from cache; in build, it's copied separately
        return html;
      },
      configureServer(server) {
        // Serve split client digests in dev exactly as the build emits them:
        // prefer the built artifacts in dist, fall back to splitting the raw
        // cache digest with the same logic so dev matches prod behavior.
        const serveSplit = (kind) => (req, res) => {
          const builtPath = join('dist', kind === 'archive' ? 'digest-archive.json' : 'digest.json');
          if (existsSync(builtPath)) {
            res.setHeader('Content-Type', 'application/json');
            res.end(readFileSync(builtPath, 'utf8'));
            return;
          }
          const cachePath = join(CACHE_DIR, 'digest.json');
          if (existsSync(cachePath)) {
            const full = JSON.parse(readFileSync(cachePath, 'utf8'));
            const split = splitClientDigest(full);
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(kind === 'archive' ? split.archive : split.recent));
            return;
          }
          res.statusCode = 404;
          res.end('{}');
        };
        server.middlewares.use('/digest.json', serveSplit('recent'));
        server.middlewares.use('/digest-archive.json', serveSplit('archive'));
        server.middlewares.use('/measured-axes.json', (req, res) => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(loadMeasuredAxes()));
        });
        // Also serve run-log.json
        server.middlewares.use('/run-log.json', (req, res, next) => {
          const runLogPath = join(CACHE_DIR, 'run-log.json');
          if (existsSync(runLogPath)) {
            const data = readFileSync(runLogPath, 'utf8');
            res.setHeader('Content-Type', 'application/json');
            res.end(data);
          } else {
            res.statusCode = 404;
            res.end('[]');
          }
        });
      },
    },
  ],
});
