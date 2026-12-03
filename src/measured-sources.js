import { renderSpiderweb } from './measured-spiderweb.js';

let activeFilter = 'all';
let measuredAxesPromise;

function measuredAxes() {
  if (!measuredAxesPromise) {
    measuredAxesPromise = fetch('./measured-axes.json')
      .then(response => {
        if (!response.ok) throw new Error(`measured axes failed: ${response.status}`);
        return response.json();
      })
      .then(axes => Array.isArray(axes) ? axes : [])
      .catch(() => []);
  }
  return measuredAxesPromise;
}

function numberAttribute(node, name) {
  const raw = node.getAttribute(name);
  if (raw === null || raw === '') return NaN;
  const value = Number(raw);
  return Number.isFinite(value) ? value : NaN;
}

function spiderwebSourceFromCard(card, axes) {
  const values = {};
  for (const axis of axes) {
    const attributeKey = axis.key.replace(/_/g, '-');
    const score = numberAttribute(card, `data-axis-${attributeKey}-score`);
    const adjustedPoints = numberAttribute(card, `data-axis-${attributeKey}-adjusted-points`);
    if (!Number.isFinite(score)) return null;
    values[axis.key] = { score, adjustedPoints };
  }
  return {
    label: card.dataset.label || card.dataset.sourceKey || 'Measured source',
    axes: values,
  };
}

async function hydrateSpiderweb(card) {
  if (!card.open) return;
  const detail = card.querySelector(':scope > .measured-detail');
  if (!detail || detail.dataset.spiderwebRendered === 'true' || detail.dataset.spiderwebRendered === 'loading') return;
  detail.dataset.spiderwebRendered = 'loading';
  const axes = await measuredAxes();
  const source = axes.length ? spiderwebSourceFromCard(card, axes) : null;
  if (!source) {
    delete detail.dataset.spiderwebRendered;
    return;
  }

  const spiderColumn = document.createElement('div');
  spiderColumn.className = 'spider-column';
  spiderColumn.appendChild(renderSpiderweb(source, axes));
  const notes = detail.querySelector('.measurement-notes');
  if (notes) spiderColumn.appendChild(notes);
  detail.prepend(spiderColumn);
  detail.classList.add('has-spiderweb');
  detail.dataset.spiderwebRendered = 'true';
}

function bindSpiderwebs() {
  for (const card of document.querySelectorAll('.measured-source-card')) {
    card.addEventListener('toggle', () => { void hydrateSpiderweb(card); });
  }
  if (window.location.hash.length > 1) {
    const target = document.getElementById(window.location.hash.slice(1));
    if (target?.classList.contains('measured-source-card')) {
      target.open = true;
      void hydrateSpiderweb(target);
    }
  }
}

const searchTextCache = new WeakMap();

function searchTextFor(element) {
  if (!searchTextCache.has(element)) {
    const text = [
      element.dataset.sourceKey,
      element.dataset.label,
      element.dataset.family,
      element.dataset.treeRoot,
      element.textContent,
    ].filter(Boolean).join(' ');
    searchTextCache.set(element, text.toLowerCase().replace(/\s+/g, ' '));
  }
  return searchTextCache.get(element);
}

function applyVisibility() {
  const query = (document.getElementById('measured-search')?.value || '').trim().toLowerCase();
  for (const card of document.querySelectorAll('.measured-source-card')) {
    const matchesQuery = !query || searchTextFor(card).includes(query);
    const matchesFilter = activeFilter === 'all' || (card.dataset.groups || '').split(' ').includes(activeFilter);
    card.classList.toggle('is-hidden', !(matchesQuery && matchesFilter));
  }
  for (const item of document.querySelectorAll('.unmeasurable-item')) {
    item.classList.toggle('is-hidden', Boolean(query) && !searchTextFor(item).includes(query));
  }
  for (const section of document.querySelectorAll('.measurement-band')) {
    const itemSelector = section.classList.contains('unmeasurable-band') ? '.unmeasurable-item' : '.measured-source-card';
    const visible = [...section.querySelectorAll(itemSelector)].some(item => !item.classList.contains('is-hidden'));
    section.classList.toggle('is-hidden', !visible);
  }
}

function bindFilters() {
  const nav = document.getElementById('measured-filters');
  if (!nav) return;
  for (const button of nav.querySelectorAll('.measured-filter-chip')) {
    button.addEventListener('click', () => {
      activeFilter = activeFilter === button.dataset.filter ? 'all' : button.dataset.filter;
      for (const other of nav.querySelectorAll('.measured-filter-chip')) {
        other.setAttribute('aria-pressed', other.dataset.filter === activeFilter ? 'true' : 'false');
      }
      applyVisibility();
    });
  }
}

function bindSearch() {
  const input = document.getElementById('measured-search');
  if (!input) return;
  input.addEventListener('input', applyVisibility);
}

bindSpiderwebs();
bindFilters();
bindSearch();
