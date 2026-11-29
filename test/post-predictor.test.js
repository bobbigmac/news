import { describe, expect, it } from 'vitest';
import { selectFeedsForSlot, expectedYield } from '../src/post-predictor/schedule-fetch-pool.mjs';

const DAY = 86400000;
const HOUR = 3600000;

const baseConfig = {
  slots: ['06:00', '12:00', '18:00'],
  fetchBudgetPerDay: 12,
  minChecksPerDay: 1,
  coScanBonus: 0.35,
  bigEventBonus: 0.8,
  affinityTopPartners: 5,
  bigEventActiveLookbackHours: 36,
};

function flatProfile(host, storiesPerDay = 4) {
  return {
    host,
    storiesPerDay,
    hourlyRates: new Array(24).fill(1 / 24),
    dowShares: new Array(7).fill(1 / 7),
    clockTrust: 'flat',
  };
}

describe('expectedYield', () => {
  it('grows linearly with elapsed time for flat sources', () => {
    const p = flatProfile('x.com', 4);
    const y4h = expectedYield(p, 0, 4 * HOUR);
    const y8h = expectedYield(p, 0, 8 * HOUR);
    expect(y8h).toBeCloseTo(y4h * 2, 5);
    expect(y4h).toBeCloseTo(4 * (4 / 24), 1); // 4/day over 4h ≈ 0.67
  });

  it('concentrates yield in publication slots for clocked sources', () => {
    const rates = new Array(24).fill(0);
    rates[9] = 0.5;
    rates[10] = 0.5;
    const p = { host: 'x.com', storiesPerDay: 6, hourlyRates: rates, dowShares: new Array(7).fill(1 / 7) };
    // window covering 08:00-12:00 on a UTC day
    const dayStart = Date.UTC(2026, 0, 5, 0, 0, 0);
    const morning = expectedYield(p, dayStart + 8 * HOUR, dayStart + 12 * HOUR);
    const evening = expectedYield(p, dayStart + 18 * HOUR, dayStart + 22 * HOUR);
    expect(morning).toBeGreaterThan(2);
    expect(evening).toBeCloseTo(0, 5);
  });
});

describe('selectFeedsForSlot', () => {
  const feeds = [
    { url: 'https://a.com/feed', group: 'g' },
    { url: 'https://b.com/feed', group: 'g' },
    { url: 'https://c.com/feed', group: 'g' },
  ];
  const clocks = {
    'a.com': flatProfile('a.com', 8),
    'b.com': flatProfile('b.com', 8),
    'c.com': flatProfile('c.com', 8),
  };

  it('respects the per-slot budget', () => {
    const now = Date.UTC(2026, 0, 5, 12, 0, 0);
    const state = { lastFetch: {}, recentYield: {} };
    const { selected } = selectFeedsForSlot(feeds, state, clocks, [], baseConfig, now, 2);
    expect(selected.length).toBeLessThanOrEqual(2);
  });

  it('prioritises floor-due feeds but never exceeds budget', () => {
    const now = Date.UTC(2026, 0, 5, 12, 0, 0);
    const state = {
      lastFetch: {
        'https://a.com/feed': now - 25 * HOUR, // floor-due
        'https://b.com/feed': now - 25 * HOUR, // floor-due
        'https://c.com/feed': now - 1 * HOUR,  // fresh
      },
      recentYield: {},
    };
    const { selected, deferred } = selectFeedsForSlot(feeds, state, clocks, [], baseConfig, now, 1);
    expect(selected.length).toBe(1);
    expect(selected[0].reason).toContain('floor');
    expect(deferred.some((d) => d.url === 'https://a.com/feed' || d.url === 'https://b.com/feed')).toBe(true);
  });

  it('prefers stale high-volume feeds over fresh ones', () => {
    const now = Date.UTC(2026, 0, 5, 12, 0, 0);
    const state = {
      lastFetch: {
        'https://a.com/feed': now - 12 * HOUR,
        'https://b.com/feed': now - 1 * HOUR,
        'https://c.com/feed': now - 1 * HOUR,
      },
      recentYield: {},
    };
    const { selected } = selectFeedsForSlot(feeds, state, clocks, [], baseConfig, now, 1);
    expect(selected[0].url).toBe('https://a.com/feed');
  });

  it('de-prioritises unmatched suspect feeds to floor-only checking', () => {
    const now = Date.UTC(2026, 0, 5, 12, 0, 0);
    const health = { 'https://c.com/feed': { class: 'unmatched' } };
    const state = {
      lastFetch: {
        'https://a.com/feed': now - 12 * HOUR,
        'https://b.com/feed': now - 12 * HOUR,
        'https://c.com/feed': now - 12 * HOUR,
      },
      recentYield: {},
    };
    const { selected } = selectFeedsForSlot(feeds, state, clocks, [], baseConfig, now, 2, health);
    expect(selected.map((s) => s.url)).not.toContain('https://c.com/feed');
  });

  it('aliases feed hosts to publish hosts for clock lookup', () => {
    // feeds.bbci.co.uk must resolve the bbc.co.uk clock profile
    const bbcFeeds = [{ url: 'https://feeds.bbci.co.uk/news/rss.xml', group: 'bbc' }];
    const bbcClocks = { 'bbc.co.uk': flatProfile('bbc.co.uk', 30) };
    const now = Date.UTC(2026, 0, 5, 12, 0, 0);
    const state = { lastFetch: { 'https://feeds.bbci.co.uk/news/rss.xml': now - 6 * HOUR }, recentYield: {} };
    const { selected } = selectFeedsForSlot(bbcFeeds, state, bbcClocks, [], baseConfig, now, 1);
    // 30/day over 6h ≈ 7.5 expected — high score means the profile matched
    expect(selected[0].reason).toContain('expected 7.5');
  });

  it('activates big-event boosts for partners of spiking hosts', () => {
    const now = Date.UTC(2026, 0, 5, 12, 0, 0);
    const affinity = [{ a: 'a.com', b: 'b.com', coverageWeight: 20, bigEventCooccurrence: 5 }];
    // b.com is spiking: 20 stories in last 36h vs baseline 8/day*1.5=12... need clearly over 2.5x
    const recentYield = {
      'b.com': Array.from({ length: 40 }, (_, i) => ({ ts: now - i * HOUR * 0.5, count: 1 })),
    };
    const state = {
      lastFetch: {
        'https://a.com/feed': now - 8 * HOUR,
        'https://b.com/feed': now - 8 * HOUR,
        'https://c.com/feed': now - 8 * HOUR,
      },
      recentYield,
    };
    const withBoost = selectFeedsForSlot(feeds, state, clocks, affinity, baseConfig, now, 3);
    const aRow = withBoost.selected.find((s) => s.url === 'https://a.com/feed');
    expect(aRow.reason).toContain('big-event boost');
  });
});
