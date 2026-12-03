import MEASURED_SOURCES from '../../src/data/measured-sources.json' with { type: 'json' };

import { faviconSpriteId, getFaviconSpriteClass } from '../../src/favicon-sprite.js';
import { FILTER_GROUPS, sourceMatchesGroup } from '../../src/measured-filters.js';
import { axisNames } from '../../src/measured-spiderweb.js';
import { escapeAttr, escapeHtml, joinHtml, safeUrl, wrapElement } from './html.js';

function renderSourceIcon(key) {
  const spriteClass = getFaviconSpriteClass(key);
  if (spriteClass) return `<span class="source-sprite ${spriteClass}"></span>`;
  return `<span class="measured-letter">${escapeHtml((key || '?').charAt(0).toUpperCase())}</span>`;
}

function renderProfile(source) {
  const profile = source.profile || {};
  const rows = [
    ['Type', profile.kind],
    ['Ownership', profile.ownership],
    ['Model', profile.model],
    ['Editorial context', profile.leaning],
  ].filter(([, value]) => value);
  if (!rows.length && source.family) rows.push(['Family', source.family]);
  return rows.map(([label, value]) => `<p class="measured-profile-row"><strong>${escapeHtml(label)}: </strong>${escapeHtml(value)}</p>`).join('\n');
}

function renderAssessments(source) {
  if (!source.assessments?.length) return '';
  const items = source.assessments.map(assessment => {
    const subject = assessment.subject ? ` (${assessment.subject})` : '';
    const factual = assessment.factual_reporting ? `; factual: ${assessment.factual_reporting}` : '';
    const republished = assessment.type === 'republished political-leaning index'
      ? '<span class="assessment-tag" title="MediaBias.News republishes other raters’ verdicts; it is not an independent rating.">republished index</span>'
      : '';
    const note = assessment.note ? `<span class="assessment-note"> — ${escapeHtml(assessment.note)}</span>` : '';
    const link = assessment.url
      ? `<a class="assessment-source" href="${escapeAttr(safeUrl(assessment.url))}" target="_blank" rel="noopener">source</a>`
      : '';
    return `<li>${escapeHtml(`${assessment.rater}: ${assessment.rating}${subject}${factual}`)}${republished}${note}${link}</li>`;
  }).join('\n');
  return wrapElement('div', { class: 'measured-assessments' }, joinHtml([
    '<strong>External assessments</strong>',
    wrapElement('ul', {}, items),
  ]));
}

function renderScoreUncertainty(source) {
  if (!source.measuredQualityCi95) return '';
  const lines = [
    `<p class="axis-reading-line"><strong>Sampling range: </strong>${escapeHtml(`${source.measuredQualityCi95[0].toFixed(1)}–${source.measuredQualityCi95[1].toFixed(1)} at 95% headline-resampling uncertainty`)}</p>`,
  ];
  if (Number.isFinite(source.measuredQualityAdjustedPoints)) {
    lines.push(`<p class="axis-reading-line"><strong>Underlying adjusted difference: </strong>${escapeHtml(`${source.measuredQualityAdjustedPoints >= 0 ? '+' : ''}${source.measuredQualityAdjustedPoints.toFixed(1)} percentage points`)}</p>`);
  }
  return wrapElement('div', { class: 'score-uncertainty' }, joinHtml(lines));
}

function renderAxisReading(source, axisByKey) {
  const strongest = source.strongestAxes || [];
  const weakest = [...(source.weakestAxes || [])].reverse();
  return wrapElement('div', { class: 'axis-reading' }, joinHtml([
    `<p class="axis-reading-line"><strong>Strongest measured traits: </strong>${escapeHtml(axisNames(strongest, source, axisByKey))}</p>`,
    `<p class="axis-reading-line"><strong>Comparatively weaker traits: </strong>${escapeHtml(axisNames(weakest, source, axisByKey))}</p>`,
  ]));
}

function renderMeasurementNotes(source) {
  const notes = [...(source.notes || [])];
  if ((source.diagnostics?.titleEchoRate || 0) >= 0.15) {
    notes.push('A substantial share of these headlines closely match wording seen elsewhere. That can reflect syndication, shared ownership or copied headlines rather than independent original writing.');
  }
  if (!notes.length) return '';
  return wrapElement('div', { class: 'measurement-notes' }, joinHtml([
    '<h4>Measurement notes</h4>',
    ...notes.map(note => `<p>${escapeHtml(note)}</p>`),
  ]));
}

function renderMembers(source) {
  if (!(source.members?.length > 1)) return '';
  return `<p class="measured-profile-row"><strong>Measured together: </strong>${escapeHtml(source.members.map(member => member.label).join(' · '))}</p>`;
}

function renderActions(source) {
  return `<div class="measured-actions"><a class="measured-link" href="${escapeAttr(safeUrl(source.relationshipsUrl || './relationships.html', './relationships.html'))}">Ownership and source context</a></div>`;
}

function renderSourceDetail(source, axisByKey) {
  const reading = wrapElement('div', { class: 'source-reading' }, joinHtml([
    renderProfile(source),
    renderAssessments(source),
    renderMembers(source),
    renderScoreUncertainty(source),
    renderAxisReading(source, axisByKey),
    renderMeasurementNotes(source),
    renderActions(source),
  ]));
  return wrapElement('div', { class: 'measured-detail' }, reading);
}

function usefulFamilyLabel(source) {
  const normalise = value => String(value || '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');
  if (!source.family || source.family === 'Unmatched sources') return '';
  return normalise(source.family) === normalise(source.label) ? '' : source.family;
}

function numberAttribute(value) {
  return Number.isFinite(value) ? String(Math.round(value * 1000) / 1000) : undefined;
}

function axisAttributeKey(key) {
  return key.replace(/_/g, '-');
}

function renderSourceCard(source, groupKeys, axisByKey, axes) {
  const attributeMap = {
    class: 'measured-source-card',
    id: `measured-${faviconSpriteId(source.key)}`,
    'data-band': source.band,
    'data-groups': groupKeys.join(' '),
    'data-source-key': source.key,
    'data-label': source.label,
    'data-family': source.family,
    'data-tree-root': source.treeRoot,
    'data-headlines': source.headlines,
    'data-rank': source.rank,
    'data-stable-sample': source.stableSample === false ? 'false' : 'true',
    'data-measured-quality': numberAttribute(source.measuredQuality),
    'data-measured-quality-z': numberAttribute(source.measuredQualityZ),
    'data-measured-quality-adjusted-points': numberAttribute(source.measuredQualityAdjustedPoints),
    'data-ci95-low': numberAttribute(source.measuredQualityCi95?.[0]),
    'data-ci95-high': numberAttribute(source.measuredQualityCi95?.[1]),
  };
  for (const axis of axes) {
    const value = source.axes?.[axis.key];
    if (!value) continue;
    const key = axisAttributeKey(axis.key);
    attributeMap[`data-axis-${key}-score`] = numberAttribute(value.score);
    attributeMap[`data-axis-${key}-adjusted-points`] = numberAttribute(value.adjustedPoints);
  }

  const subtitleParts = [];
  const family = usefulFamilyLabel(source);
  if (family) subtitleParts.push(family);
  if (source.grouped && source.members?.length > 1) subtitleParts.push(`${source.members.length} measured together`);
  subtitleParts.push(`${source.headlines} headlines`);
  if (source.stableSample === false) subtitleParts.push('small sample — unstable');
  else if (source.headlines < 50) subtitleParts.push('small sample');

  const title = wrapElement('div', { class: 'measured-title' }, joinHtml([
    `<h3>${escapeHtml(source.label)}</h3>`,
    `<p class="measured-subtitle">${escapeHtml(subtitleParts.join(' · '))}</p>`,
  ]));
  const score = '<span class="measured-score">'
    + `<strong>${escapeHtml(source.measuredQuality.toFixed(1))}</strong>`
    + '<small>measured quality</small>'
    + '</span>';
  const summary = wrapElement('summary', { class: 'measured-card-head' }, joinHtml([
    `<span class="measured-rank">#${escapeHtml(source.rank)}</span>`,
    renderSourceIcon(source.iconKey || source.key),
    title,
    `<span class="band-chip band-${escapeAttr(source.band)}">${escapeHtml(source.bandLabel.replace(' measured headline value', ''))}</span>`,
    score,
  ]));
  return wrapElement('details', attributeMap, joinHtml([
    summary,
    renderSourceDetail(source, axisByKey),
  ]));
}

function renderSection({ key, label, summary, sources }, groupKeysByKey, axisByKey, axes) {
  if (!sources.length) return '';
  const scores = sources.map(source => source.measuredQuality);
  const cards = sources.map(source => renderSourceCard(source, groupKeysByKey.get(source.key) || [], axisByKey, axes)).join('\n');
  const heading = `<h2>${escapeHtml(label)}<span class="band-range">${escapeHtml(Math.min(...scores).toFixed(2))}–${escapeHtml(Math.max(...scores).toFixed(2))}</span></h2>`;
  const titleWrap = wrapElement('div', {}, joinHtml([
    heading,
    `<p>${escapeHtml(summary)}</p>`,
  ]));
  const head = wrapElement('header', { class: 'band-head' }, joinHtml([
    titleWrap,
    `<span class="band-count">${escapeHtml(sources.length)} sources</span>`,
  ]));
  return wrapElement('section', { class: 'measurement-band', 'data-band': key }, joinHtml([
    head,
    wrapElement('div', { class: 'measured-source-list' }, cards),
  ]));
}

function renderUnmeasurable(data) {
  const sources = data.unmeasurableSources || [];
  if (!sources.length) return '';
  const items = sources.map(source => {
    const note = source.note ? `<span class="unmeasurable-note">${escapeHtml(source.note)}</span>` : '';
    const link = source.relationshipsUrl ? `<a class="unmeasurable-rel" href="${escapeAttr(safeUrl(source.relationshipsUrl, '#'))}">relationships</a>` : '';
    return wrapElement('div', {
      class: 'unmeasurable-item',
      'data-source-key': source.key,
      'data-family': source.family,
    }, joinHtml([
      `<span class="unmeasurable-name">${escapeHtml(source.label)}</span>`,
      note,
      `<span class="unmeasurable-meta">${escapeHtml(source.headlines)} headlines · not measured</span>`,
      link,
    ]));
  }).join('\n');
  const titleWrap = wrapElement('div', {}, joinHtml([
    '<h2>Available in the digest, but not measurable</h2>',
    '<p>These sources cannot be fairly compared by this measurement: most publish in languages other than English, which the pipeline cannot reliably score, and some are structured notice or listing services rather than editorial headline writing. No quality claim is made about any of them.</p>',
  ]));
  const head = wrapElement('header', { class: 'band-head' }, joinHtml([
    titleWrap,
    `<span class="band-count">${escapeHtml(sources.length)} sources</span>`,
  ]));
  return wrapElement('section', { class: 'measurement-band unmeasurable-band', 'data-band': 'unmeasurable' }, joinHtml([
    head,
    wrapElement('div', { class: 'unmeasurable-list' }, items),
  ]));
}

export function renderMeasuredFilters(data = MEASURED_SOURCES) {
  const counts = new Map();
  for (const source of data.sources) {
    const groups = FILTER_GROUPS.filter(group => sourceMatchesGroup(source, group)).map(group => group.key);
    for (const key of groups) counts.set(key, (counts.get(key) || 0) + 1);
  }
  const chips = [`<button class="measured-filter-chip" type="button" data-filter="all" aria-pressed="true">All ${escapeHtml(data.sources.length)} measured sources</button>`];
  for (const group of FILTER_GROUPS) {
    const count = counts.get(group.key) || 0;
    if (!count) continue;
    chips.push(`<button class="measured-filter-chip" type="button" data-filter="${escapeAttr(group.key)}" aria-pressed="false">${escapeHtml(group.label)} ${escapeHtml(count)}</button>`);
  }
  return chips.join('\n');
}

export function renderMeasuredSourcesMain(data = MEASURED_SOURCES) {
  const axes = data.axes || [];
  const axisByKey = new Map(axes.map(axis => [axis.key, axis]));
  const groupKeysByKey = new Map();
  for (const source of data.sources) {
    groupKeysByKey.set(source.key, FILTER_GROUPS.filter(group => sourceMatchesGroup(source, group)).map(group => group.key));
  }
  const ordered = [...data.sources].sort((a, b) => a.rank - b.rank);
  const edge = Math.min(20, Math.floor(ordered.length / 2));
  const sections = [
    {
      key: 'top-twenty',
      label: 'Top twenty measured headline value',
      summary: 'The highest-scoring sources in the corpus ordering: headlines most often combine concrete information with comparatively restrained packaging.',
      sources: ordered.slice(0, edge),
    },
    {
      key: 'middle',
      label: 'Middle of the measured ordering',
      summary: 'Every other measured source with enough pooled headlines to score, in score order. Small samples are marked and carry wider uncertainty intervals in their detail view.',
      sources: ordered.slice(edge, ordered.length - edge),
    },
    {
      key: 'bottom-twenty',
      label: 'Bottom twenty measured headline value',
      summary: 'The lowest-scoring sources in the corpus ordering: headlines comparatively thin on concrete information, heavier on attention packaging, or both.',
      sources: ordered.slice(ordered.length - edge),
    },
  ].map(section => renderSection(section, groupKeysByKey, axisByKey, axes));
  return joinHtml([...sections, renderUnmeasurable(data)]);
}
