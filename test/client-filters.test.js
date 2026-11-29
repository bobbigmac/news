import { describe, expect, it } from 'vitest';
import { mutedWordsRejects, buildViewModel } from '../src/view-model.js';

// Personal client filtering — the reader's own settings, applied to a neutral
// dataset. There is no server editorial line: the digest contains all news and
// every reader filters their own view (category hide prefs + muted words).

const baseSettings = {
  mode: 'all', ageLimit: '30', categoryFilter: 'all', categoryDisplayFilters: {},
  showUpdated: false, mutedWords: '',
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

describe('muted words (personal client filter)', () => {
  it('hides clusters matching any muted word in headline, summary or story titles', () => {
    expect(mutedWordsRejects(cluster({ headline: 'Trump visits UK' }), 'trump')).toBe(true);
    expect(mutedWordsRejects(cluster({ summary: 'Transfer gossip inside' }), 'transfer gossip')).toBe(true);
    expect(mutedWordsRejects(cluster({ headline: 'Roses', stories: [{ title: 'Trump in Scotland' }] }), 'trump')).toBe(true);
    expect(mutedWordsRejects(cluster({ headline: 'Football results' }), 'trump')).toBe(false);
  });

  it('is case-insensitive and comma-separated with trimming', () => {
    expect(mutedWordsRejects(cluster({ headline: 'ARSENAL WIN' }), ' brexit , arsenal ')).toBe(true);
  });

  it('empty or missing muted words hide nothing', () => {
    expect(mutedWordsRejects(cluster(), '')).toBe(false);
    expect(mutedWordsRejects(cluster(), null)).toBe(false);
    expect(mutedWordsRejects(cluster(), undefined)).toBe(false);
  });

  it('substring matching can never fail closed — no regex involved', () => {
    expect(mutedWordsRejects(cluster({ headline: 'anything' }), '[[[broken')).toBe(false);
  });
});

describe('buildViewModel personal filtering', () => {
  it('applies muted words from the reader settings', () => {
    const clusters = [cluster()];
    const vm = buildViewModel({ clusters, settings: { ...baseSettings, mutedWords: 'arsenal' } });
    expect(vm.visibleClusters.length).toBe(0);
  });

  it('applies category hide prefs from the reader settings', () => {
    const clusters = [cluster()];
    const vm = buildViewModel({ clusters, settings: { ...baseSettings }, catPrefs: { Sport: 'hide' } });
    expect(vm.visibleClusters.length).toBe(0);
  });

  it('without personal filters the same cluster is visible — the dataset is neutral', () => {
    const clusters = [cluster()];
    const vm = buildViewModel({ clusters, settings: { ...baseSettings } });
    expect(vm.visibleClusters.length).toBe(1);
  });
});
