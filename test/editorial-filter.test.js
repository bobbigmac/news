import { describe, expect, it } from 'vitest';
import { editorialRejects, buildViewModel } from '../src/view-model.js';

const baseSettings = {
  mode: 'all', ageLimit: '30', categoryFilter: 'all', categoryDisplayFilters: {},
  showUpdated: false,
};

function cluster(overrides = {}) {
  return {
    id: 'c1',
    category: 'Sport',
    headline: 'Arsenal win the league',
    summary: 'A football story',
    stories: [{ title: 'Arsenal win', url: 'https://x.com/1', published: new Date().toISOString() }],
    ...overrides,
  };
}

describe('editorialFilter (display-layer rejection)', () => {
  it('hides clusters whose canonical category matches', () => {
    const filter = { categories: ['Sports'], titlePattern: null };
    // canonicalCategory maps Sports -> Sport; match must be case-insensitive both ways
    expect(editorialRejects(cluster({ category: 'Sports' }), filter)).toBe(true);
    expect(editorialRejects(cluster({ category: 'Sport' }), filter)).toBe(true);
    expect(editorialRejects(cluster({ category: 'Science' }), filter)).toBe(false);
  });

  it('hides clusters matching the title pattern in headline, summary or story titles', () => {
    const filter = { categories: [], titlePattern: 'Trump|White House' };
    expect(editorialRejects(cluster({ headline: 'Trump visits UK' }), filter)).toBe(true);
    expect(editorialRejects(cluster({ summary: 'Talks at the White House' }), filter)).toBe(true);
    expect(editorialRejects(cluster({ headline: 'Roses are red', stories: [{ title: 'Trump in Scotland' }] }), filter)).toBe(true);
    expect(editorialRejects(cluster({ headline: 'Football results' }), filter)).toBe(false);
  });

  it('fails open on malformed owner regex', () => {
    const filter = { categories: [], titlePattern: '[[[broken' };
    expect(editorialRejects(cluster({ headline: 'anything' }), filter)).toBe(false);
  });

  it('passes everything when no filter configured', () => {
    expect(editorialRejects(cluster(), null)).toBe(false);
    expect(editorialRejects(cluster(), { categories: [], titlePattern: null })).toBe(false);
  });

  it('buildViewModel excludes editorially rejected clusters before all other layers', () => {
    const clusters = [
      cluster({ id: 'sport', category: 'Sport' }),
      cluster({ id: 'science', category: 'Science', headline: 'New particle found' }),
    ];
    const vm = buildViewModel({
      clusters,
      settings: { ...baseSettings },
      editorialFilter: { categories: ['Sports'], titlePattern: null },
    });
    const ids = vm.visibleClusters.map((c) => c.id);
    expect(ids).toContain('science');
    expect(ids).not.toContain('sport');
  });

  it('without editorialFilter the same cluster is visible (ingestion is lossless)', () => {
    const clusters = [cluster({ id: 'sport', category: 'Sport' })];
    const vm = buildViewModel({ clusters, settings: { ...baseSettings }, editorialFilter: null });
    expect(vm.visibleClusters.map((c) => c.id)).toContain('sport');
  });
});
