const cardSearchCache = new WeakMap();
const groupSearchCache = new WeakMap();

function normaliseSearchText(value) {
  return String(value || '').toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
}

function directCards(group) {
  return [...group.querySelectorAll(':scope > .source-member-list > .source-card')];
}

function cardSearchText(card) {
  if (!cardSearchCache.has(card)) cardSearchCache.set(card, normaliseSearchText(card.textContent));
  return cardSearchCache.get(card);
}

function groupSearchText(group) {
  if (groupSearchCache.has(group)) return groupSearchCache.get(group);

  const parts = [group.querySelector(':scope > .relation-group-head')?.textContent || ''];
  for (const card of directCards(group)) {
    parts.push(
      card.querySelector('.source-key')?.textContent || '',
      card.querySelector('.source-card-title h4')?.textContent || '',
    );
  }

  let ancestor = group.parentElement?.closest('.relation-group') || null;
  while (ancestor) {
    parts.push(ancestor.querySelector(':scope > .relation-group-head')?.textContent || '');
    ancestor = ancestor.parentElement?.closest('.relation-group') || null;
  }
  parts.push(group.closest('.relationship-section')?.querySelector(':scope > .family-head')?.textContent || '');

  const text = normaliseSearchText(parts.join(' '));
  groupSearchCache.set(group, text);
  return text;
}

function bindSourceSearch() {
  const input = document.getElementById('source-search');
  if (!input) return;
  input.addEventListener('input', () => {
    const query = normaliseSearchText(input.value);
    const groups = [...document.querySelectorAll('.relation-group')];
    const directMatches = new Map();
    for (const group of groups) {
      const cards = directCards(group);
      const selfMatches = !query || groupSearchText(group).includes(query);
      const matching = cards.filter(card => selfMatches || cardSearchText(card).includes(query));
      cards.forEach(card => {
        const show = matching.includes(card);
        card.classList.toggle('is-hidden', !show);
        if (show && query && !selfMatches && cardSearchText(card).includes(query)) card.open = true;
      });
      directMatches.set(group, selfMatches || matching.length > 0);
    }
    const visibleGroups = new Map();
    for (const group of [...groups].reverse()) {
      const childVisible = [...group.querySelectorAll(':scope > .relation-group')].some(child => visibleGroups.get(child));
      const visible = directMatches.get(group) || childVisible;
      visibleGroups.set(group, visible);
      group.classList.toggle('is-hidden', !visible);
    }
    for (const section of document.querySelectorAll('.relationship-section')) {
      const visible = [...section.querySelectorAll('.relation-group')].some(group => !group.classList.contains('is-hidden'));
      section.classList.toggle('is-hidden', !visible);
    }
  });
}

bindSourceSearch();
