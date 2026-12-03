import { readFileSync } from 'fs';
import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { escapeAttr, escapeHtml, safeUrl } from '../scripts/static-pages/html.js';
import { renderMeasuredFilters, renderMeasuredSourcesMain } from '../scripts/static-pages/measured-sources-html.js';
import { renderRelationshipsMain } from '../scripts/static-pages/relationships-html.js';
import { SOURCE_RELATION_TREE } from '../src/source-tree.js';

const measuredData = JSON.parse(readFileSync('src/data/measured-sources.json', 'utf8'));
const measuredFiltersHtml = renderMeasuredFilters();
const measuredMainHtml = renderMeasuredSourcesMain();
const relationshipsMainHtml = renderRelationshipsMain();

function documentFor(html) {
  return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
}

function countTreeCards(node) {
  return (node.sources?.length || 0) + (node.children || []).reduce((count, child) => count + countTreeCards(child), 0);
}

function installMeasuredPage() {
  document.body.innerHTML = `
    <input id="measured-search" type="search">
    <nav id="measured-filters">${measuredFiltersHtml}</nav>
    <main id="measured-main">${measuredMainHtml}</main>`;
}

function installRelationshipsPage() {
  document.body.innerHTML = `
    <input id="source-search" type="search">
    <main id="relationships-main">${relationshipsMainHtml}</main>`;
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('build-time measured-sources HTML', () => {
  it('ships every measured card with its detail content already present', () => {
    const dom = documentFor(measuredMainHtml);
    const cards = dom.querySelectorAll('.measured-source-card');
    expect(cards).toHaveLength(measuredData.sources.length);
    expect(dom.querySelectorAll('.measured-source-card > .measured-detail')).toHaveLength(measuredData.sources.length);
    expect(dom.querySelectorAll('svg.spiderweb')).toHaveLength(0);

    const first = measuredData.sources[0];
    const card = dom.querySelector('#measured-tweaktown-com');
    expect(card).toBeTruthy();
    expect(card.getAttribute('data-measured-quality')).toBe(String(first.measuredQuality));
    expect(card.getAttribute('data-axis-event-clarity-score')).toBe(String(first.axes.event_clarity.score));
    expect(card.getAttribute('data-axis-event-clarity-adjusted-points')).toBe(String(first.axes.event_clarity.adjustedPoints));
    expect(card.querySelector('.measured-detail').textContent).toContain('Independent tech/hardware site');
    expect(card.querySelector('.measured-detail').textContent).toContain('Strongest measured traits');
    expect(dom.querySelector('script[type="application/json"]')).toBeNull();
  });

  it('ships filter controls and the unmeasurable list without client rendering', () => {
    const filters = documentFor(measuredFiltersHtml);
    expect(filters.querySelector('.measured-filter-chip[data-filter="all"]')?.textContent).toContain(`All ${measuredData.sources.length} measured sources`);
    expect(filters.querySelectorAll('.measured-filter-chip').length).toBeGreaterThan(3);

    const dom = documentFor(measuredMainHtml);
    expect(dom.querySelectorAll('.unmeasurable-item')).toHaveLength((measuredData.unmeasurableSources || []).length);
    expect(dom.querySelector('.unmeasurable-band')?.textContent).toContain('No quality claim');
  });
});

describe('build-time relationships HTML', () => {
  it('ships the complete source tree with closed detail bodies already populated', () => {
    const dom = documentFor(relationshipsMainHtml);
    const expectedCards = SOURCE_RELATION_TREE.reduce((count, root) => count + countTreeCards(root), 0);
    expect(dom.querySelectorAll('.relationship-section')).toHaveLength(SOURCE_RELATION_TREE.length);
    expect(dom.querySelectorAll('.source-card')).toHaveLength(expectedCards);

    const bbcCard = [...dom.querySelectorAll('.source-card')].find(card => card.querySelector('.source-key')?.textContent === 'bbc.co.uk');
    expect(bbcCard).toBeTruthy();
    expect(bbcCard.tagName.toLowerCase()).toBe('details');
    expect(bbcCard.open).toBe(false);
    expect(bbcCard.querySelector('.source-profile')?.textContent).toContain('Public-service broadcaster');
  });

  it('keeps stable family anchors used by measured-source links', () => {
    const dom = documentFor(relationshipsMainHtml);
    expect(dom.querySelector('#rel-specialist-press--technology-press--hardware-components--enthusiast-hardware')).toBeTruthy();
    expect(dom.querySelector('#rel-uk-media--national-broadcasters--sky-uk')).toBeTruthy();
  });
});

describe('measured-sources progressive enhancement', () => {
  it('uses the static cards and lazily adds spiderwebs from their data attributes', async () => {
    installMeasuredPage();
    const card = document.querySelector('#measured-tweaktown-com');
    const readingText = card.querySelector('.source-reading').textContent;
    expect(card.querySelector('svg.spiderweb')).toBeNull();

    await import('../src/measured-sources.js');
    expect(document.querySelectorAll('.measured-source-card')).toHaveLength(measuredData.sources.length);
    expect(card.querySelector('svg.spiderweb')).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => measuredData.axes,
    })));
    card.open = true;
    card.dispatchEvent(new window.Event('toggle'));
    await vi.waitFor(() => expect(card.querySelector('svg.spiderweb')).toBeTruthy());
    expect(fetch).toHaveBeenCalledWith('./measured-axes.json');
    expect(card.querySelectorAll('circle.spider-point')).toHaveLength(measuredData.axes.length);
    expect(card.querySelector('.measured-detail').classList.contains('has-spiderweb')).toBe(true);
    expect(card.querySelector('.source-reading').textContent).toBe(readingText);

    card.dispatchEvent(new window.Event('toggle'));
    expect(card.querySelectorAll('svg.spiderweb')).toHaveLength(1);
  });

  it('filters the pre-rendered cards without rebuilding them', async () => {
    installMeasuredPage();
    await import('../src/measured-sources.js');

    const input = document.getElementById('measured-search');
    input.value = 'tweaktown';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    const visible = [...document.querySelectorAll('.measured-source-card')].filter(card => !card.classList.contains('is-hidden'));
    expect(visible).toHaveLength(1);
    expect(visible[0].id).toBe('measured-tweaktown-com');

    input.value = '';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    const chip = [...document.querySelectorAll('.measured-filter-chip')].find(button => button.dataset.filter !== 'all');
    chip.click();
    const visibleAfterFilter = [...document.querySelectorAll('.measured-source-card')].filter(card => !card.classList.contains('is-hidden'));
    const expected = [...document.querySelectorAll('.measured-source-card')].filter(card => (card.dataset.groups || '').split(' ').includes(chip.dataset.filter));
    expect(visibleAfterFilter).toHaveLength(expected.length);
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('relationships progressive enhancement', () => {
  it('searches pre-rendered cards and keeps matching descendant groups visible', async () => {
    installRelationshipsPage();
    await import('../src/relationships.js');

    const card = [...document.querySelectorAll('.source-card')].find(candidate => candidate.querySelector('.source-key')?.textContent === 'tweaktown.com');
    expect(card).toBeTruthy();
    const input = document.getElementById('source-search');
    input.value = 'cameron wilmot';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));

    expect(card.classList.contains('is-hidden')).toBe(false);
    expect(card.open).toBe(true);
    let group = card.closest('.relation-group');
    while (group) {
      expect(group.classList.contains('is-hidden')).toBe(false);
      group = group.parentElement?.closest('.relation-group') || null;
    }
  });
});

describe('static HTML helpers', () => {
  it('escapes text, attributes, script JSON, and unsafe URLs', () => {
    expect(escapeHtml('<b>&</b>')).toBe('&lt;b&gt;&amp;&lt;/b&gt;');
    expect(escapeAttr('"quoted\" and \'quoted\'')).toBe('&quot;quoted&quot; and &#39;quoted&#39;');
    expect(safeUrl('javascript:alert(1)')).toBe('#');
    expect(safeUrl('//example.com/protocol-relative')).toBe('#');
    expect(safeUrl('./relationships.html#rel-x')).toBe('./relationships.html#rel-x');
  });
});

describe('static content page wiring', () => {
  it('renders readable multiline HTML rather than compressed single-line output', () => {
    const measuredLines = measuredMainHtml.split('\n');
    const relationshipLines = relationshipsMainHtml.split('\n');
    expect(measuredLines.length).toBeGreaterThan(1000);
    expect(relationshipLines.length).toBeGreaterThan(10000);
    expect(Math.max(...measuredLines.map(line => line.length))).toBeLessThan(1000);
    expect(Math.max(...relationshipLines.map(line => line.length))).toBeLessThan(3000);
    expect(measuredMainHtml).not.toContain('data-search=');
    expect(relationshipsMainHtml).not.toContain('data-search=');
  });

  it('has explicit prerender placeholders, canonicals, sitemap generation, and external axis data', () => {
    const measuredPage = readFileSync('src/measured-sources.html', 'utf8');
    const relationshipsPage = readFileSync('src/relationships.html', 'utf8');
    const viteConfig = readFileSync('vite.config.js', 'utf8');
    const buildScript = readFileSync('scripts/build.js', 'utf8');

    expect(measuredPage).toContain('<!--prerender:measured-filters-->');
    expect(measuredPage).toContain('<!--prerender:measured-main-->');
    expect(relationshipsPage).toContain('<!--prerender:relationships-main-->');
    expect(viteConfig).toContain('prerender-static-content-pages');
    expect(measuredPage).toContain('rel="canonical" href="https://bobdavies.co.uk/news/measured-sources.html"');
    expect(relationshipsPage).toContain('rel="canonical" href="https://bobdavies.co.uk/news/relationships.html"');
    expect(measuredPage).toContain('"@type": "Dataset"');
    expect(buildScript).toContain('sitemap.xml');
    expect(buildScript).toContain('measured-axes.json');
    expect(viteConfig).toContain('/measured-axes.json');
  });
});
