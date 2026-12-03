import { getFaviconSpriteClass } from '../../src/favicon-sprite.js';
import { BRANCH_PROFILES, SOURCE_ASSESSMENTS, SOURCE_PROFILES } from '../../src/source-profiles.js';
import { SOURCE_RELATION_TREE } from '../../src/source-tree.js';
import { prettifySourceKey } from '../../src/view-model.js';
import { attrs, escapeAttr, escapeHtml, joinHtml, safeUrl, wrapElement } from './html.js';

const PROFILE_FIELD_LABELS = {
  kind: 'Type',
  ownership: 'Ownership',
  governance: 'Governance',
  leaning: 'Editorial context',
  history: 'History',
  model: 'Model',
  notes: 'Notes',
};
const PROFILE_LIST_LABELS = {
  properties: 'Properties',
  shared: 'Shared links',
  watch: 'Read carefully',
  caution: 'Read carefully',
};

export function anchorForPath(path) {
  return 'rel-' + path.map(part => String(part).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')).join('--');
}

function countDescendantHosts(node) {
  let count = (node.sources || []).length;
  for (const child of node.children || []) count += countDescendantHosts(child);
  return count;
}

function buildMembershipIndex(tree) {
  const membershipsByHost = new Map();
  function visit(node, path = []) {
    const nextPath = [...path, node.label];
    for (const host of node.sources || []) {
      if (!membershipsByHost.has(host)) membershipsByHost.set(host, []);
      membershipsByHost.get(host).push({ path: nextPath.join(' / '), label: node.label, anchor: anchorForPath(nextPath) });
    }
    for (const child of node.children || []) visit(child, nextPath);
  }
  for (const root of tree) visit(root);
  return membershipsByHost;
}

function renderLinkList(links) {
  if (!links?.length) return '';
  const items = links.map(link => `<li><a href="${escapeAttr(safeUrl(link.url))}" target="_blank" rel="noopener">${escapeHtml(link.label)}</a></li>`).join('\n');
  return wrapElement('ul', { class: 'profile-links' }, items);
}

function renderProfileBody(profile) {
  const parts = [];
  if (profile.flags?.length) {
    for (const flag of profile.flags) {
      parts.push(wrapElement('div', { class: 'profile-flag' }, joinHtml([
        `<strong class="profile-flag-label">⚑ ${escapeHtml(flag.label)}</strong>`,
        `<p class="profile-flag-note">${escapeHtml(flag.note)}</p>`,
        renderLinkList(flag.links),
      ])));
    }
  }
  for (const [field, label] of Object.entries(PROFILE_FIELD_LABELS)) {
    if (!profile[field]) continue;
    parts.push(`<p class="profile-field"><strong>${escapeHtml(label)}: </strong>${escapeHtml(profile[field])}</p>`);
  }
  for (const [field, label] of Object.entries(PROFILE_LIST_LABELS)) {
    if (!profile[field]?.length) continue;
    const items = profile[field].map(value => `<li>${escapeHtml(value)}</li>`).join('\n');
    parts.push(wrapElement('div', { class: 'profile-field' }, joinHtml([
      `<strong>${escapeHtml(label)}</strong>`,
      wrapElement('ul', { class: 'profile-list' }, items),
    ])));
  }
  parts.push(renderLinkList(profile.links));
  return joinHtml(parts);
}

function assessmentsFor(host) {
  const sources = SOURCE_ASSESSMENTS.sources || {};
  if (sources[host]) return sources[host];
  const serviceKey = Object.keys(sources).find(key => key.endsWith(`.${host}`));
  return serviceKey ? sources[serviceKey] : null;
}

function renderExternalAssessments(assessments) {
  if (!assessments?.length) return '';
  const items = assessments.map(assessment => {
    const subject = assessment.subject ? ` (${assessment.subject})` : '';
    const factual = assessment.factual_reporting ? `; factual reporting: ${assessment.factual_reporting}` : '';
    const republished = assessment.type === 'republished political-leaning index'
      ? '<span class="assessment-tag" title="MediaBias.News republishes other raters’ verdicts; it is not an independent rating.">republished index</span>'
      : '';
    const link = assessment.url
      ? `<a class="assessment-source" href="${escapeAttr(safeUrl(assessment.url))}" target="_blank" rel="noopener">source</a>`
      : '';
    const line = `<div class="assessment-line"><strong>${escapeHtml(assessment.rater)}: </strong>${escapeHtml(`${assessment.rating}${subject}${factual}`)}${republished}${link}</div>`;
    const note = assessment.note ? `<div class="assessment-note">${escapeHtml(assessment.note)}</div>` : '';
    return wrapElement('li', { class: 'assessment-item' }, joinHtml([line, note]));
  }).join('\n');
  return wrapElement('div', { class: 'profile-field profile-assessments' }, joinHtml([
    '<strong>External assessments</strong>',
    wrapElement('ul', { class: 'profile-list assessment-list' }, items),
  ]));
}

function renderSourceIcon(key) {
  const spriteClass = getFaviconSpriteClass(key);
  if (spriteClass) return `<span class="source-sprite ${spriteClass}"></span>`;
  return `<span class="relationship-letter">${escapeHtml((key || '?').charAt(0).toUpperCase())}</span>`;
}

function renderOutletCard(host, currentPath, membershipsByHost) {
  const profile = SOURCE_PROFILES[host];
  const assessments = assessmentsFor(host);
  const hasDetails = Boolean(profile || assessments?.length);
  const memberships = membershipsByHost.get(host) || [];
  const others = memberships.filter(member => member.path !== currentPath);

  const title = wrapElement('div', { class: 'source-card-title' }, joinHtml([
    `<h4>${escapeHtml(prettifySourceKey(host))}</h4>`,
    `<code class="source-key">${escapeHtml(host)}</code>`,
  ]));
  const flags = profile?.flags?.length
    ? `<span class="source-flag-row">${profile.flags.map(flag => `<span${attrs({ class: 'source-flag', role: 'img', title: flag.note })}>${escapeHtml(flag.label)}</span>`).join('')}</span>`
    : '';
  const headTag = hasDetails ? 'summary' : 'div';
  const head = wrapElement(headTag, { class: 'source-card-head' }, joinHtml([
    renderSourceIcon(host),
    title,
    flags,
  ]));

  const also = others.length
    ? `<p class="also-member"><strong>Also: </strong>${others.map(member => `<a href="#${escapeAttr(member.anchor)}">${escapeHtml(member.label)}</a>`).join(' · ')}</p>`
    : '';
  const body = hasDetails
    ? wrapElement('div', { class: 'source-profile' }, joinHtml([
      profile ? renderProfileBody(profile) : '',
      renderExternalAssessments(assessments),
    ]))
    : '';
  const tagName = hasDetails ? 'details' : 'div';
  return wrapElement(tagName, { class: 'source-card' }, joinHtml([
    head,
    also,
    body,
  ]));
}

function renderBranchProfile(profile) {
  const watch = profile.watch?.length
    ? wrapElement('ul', { class: 'branch-watch' }, profile.watch.map(item => `<li>${escapeHtml(item)}</li>`).join('\n'))
    : '';
  return wrapElement('div', { class: 'branch-note' }, joinHtml([
    profile.summary ? `<p class="branch-summary">${escapeHtml(profile.summary)}</p>` : '',
    watch,
    renderLinkList(profile.links),
  ]));
}

function renderFamily(node, path, membershipsByHost) {
  const pathParts = [...path, node.label];
  const currentPath = pathParts.join(' / ');
  const hostList = node.sources || [];

  const memberNames = hostList.map(host => prettifySourceKey(host).toLowerCase());
  const collides = memberNames.includes(String(node.label).toLowerCase())
    || (path.length && String(node.label).toLowerCase() === String(path[path.length - 1]).toLowerCase());
  const total = countDescendantHosts(node);
  const headingText = collides ? `${node.label} Sources` : node.label;
  const icon = node.icon ? renderSourceIcon(node.icon) : '';
  const title = wrapElement('div', {}, `<h3>${escapeHtml(headingText)}${total ? `<span class="group-count">${escapeHtml(total)}</span>` : ''}</h3>`);
  const head = wrapElement('header', { class: 'relation-group-head' }, joinHtml([icon, title]));
  const profile = BRANCH_PROFILES[node.id] ? renderBranchProfile(BRANCH_PROFILES[node.id]) : '';
  const members = hostList.length
    ? wrapElement('div', { class: 'source-member-list' }, hostList.map(host => renderOutletCard(host, currentPath, membershipsByHost)).join('\n'))
    : '';
  const children = (node.children || [])
    .map(child => renderFamily(child, [...path, node.label], membershipsByHost))
    .join('\n');

  return wrapElement('section', {
    class: 'relation-group',
    id: anchorForPath(pathParts),
  }, joinHtml([head, profile, members, children]));
}

export function renderRelationshipsMain(tree = SOURCE_RELATION_TREE) {
  const membershipsByHost = buildMembershipIndex(tree);
  return tree.map(root => {
    const rootProfile = BRANCH_PROFILES[root.id] ? renderBranchProfile(BRANCH_PROFILES[root.id]) : '';
    const body = (root.children || []).length
      ? root.children.map(child => renderFamily(child, [root.label], membershipsByHost)).join('\n')
      : renderFamily(root, [], membershipsByHost);
    return wrapElement('section', { class: 'relationship-section' }, joinHtml([
      wrapElement('div', { class: 'family-head' }, `<h2>${escapeHtml(root.label)}</h2>`),
      rootProfile,
      wrapElement('div', { class: 'source-groups' }, body),
    ]));
  }).join('\n');
}
