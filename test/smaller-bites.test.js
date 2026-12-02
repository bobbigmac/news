import { describe, expect, it } from 'vitest';
import { runPool } from '../scripts/async-pool.js';
import { prepareStoryForLLM, resolveMisclusteredIds, PROMPT_TEXT_CAP } from '../scripts/cluster-copy.js';
import { buildSummaryPrompt, buildBatchPrompt } from '../scripts/prompts.js';

describe('runPool', () => {
  it('runs every task exactly once with bounded concurrency', async () => {
    let active = 0;
    let maxActive = 0;
    const done = [];
    const tasks = Array.from({ length: 10 }, (_, i) => async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      done.push(i);
    });
    await runPool(tasks, 3);
    expect(done.length).toBe(10);
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(maxActive).toBeGreaterThan(1); // actually parallel
  });

  it('handles empty task lists', async () => {
    await runPool([], 3);
  });
});

describe('prompt text truncation', () => {
  it('caps pathological content at PROMPT_TEXT_CAP while keeping short stories intact', () => {
    const long = prepareStoryForLLM({
      id: 'x', title: 'T', description: 'D', content: 'c'.repeat(90000),
    });
    expect(long.text.length).toBeLessThanOrEqual(PROMPT_TEXT_CAP + 1);
    const short = prepareStoryForLLM({ id: 'y', title: 'Title', description: 'Desc', content: 'Short body' });
    expect(short.text).toBe('Title — Desc — Short body');
    // stored copy is never truncated — only the prompt text is
    expect(long.content.length).toBe(90000);
  });
});

describe('miscluster resolution', () => {
  const prepared = [
    { id: 'a', published: '2026-11-29T10:00:00Z', originalTitle: 'A' },
    { id: 'b', published: '2026-11-29T08:00:00Z', originalTitle: 'B' },
    { id: 'c', published: '2026-11-29T06:00:00Z', originalTitle: 'C' },
  ];

  it('maps prompt indices to the published-desc ordering used by storyLines', () => {
    // prompt order: a(10:00)=[1], b(08:00)=[2], c(06:00)=[3]
    const ids = resolveMisclusteredIds(prepared, { misclustered: [2] }, 3);
    expect([...ids]).toEqual(['b']);
  });

  it('never empties a cluster — caps ejections at storyCount - 1', () => {
    const ids = resolveMisclusteredIds(prepared, { misclustered: [1, 2, 3] }, 3);
    expect(ids.size).toBe(2);
  });

  it('never ejects from a single-story cluster', () => {
    const ids = resolveMisclusteredIds([prepared[0]], { misclustered: [1] }, 1);
    expect(ids.size).toBe(0);
  });

  it('tolerates garbage input', () => {
    expect(resolveMisclusteredIds(prepared, null, 3).size).toBe(0);
    expect(resolveMisclusteredIds(prepared, {}, 3).size).toBe(0);
    expect(resolveMisclusteredIds(prepared, { misclustered: 'nope' }, 3).size).toBe(0);
    expect(resolveMisclusteredIds(prepared, { misclustered: [0, -1, 99, 1.5, 'a'] }, 3).size).toBe(0);
  });

  it('copy prompts advertise the misclustered field', () => {
    const solo = buildSummaryPrompt(prepared.map((p) => ({ ...p, text: 't', originalTitle: 'x' })), null);
    expect(solo).toContain('misclustered');
    const batch = buildBatchPrompt([{ id: 'c1', stories: prepared.map((p) => ({ ...p, text: 't', originalTitle: 'x' })) }]);
    expect(batch).toContain('misclustered');
  });
});

import { repairDuplicatedSummary, fallbackClusterCopy } from '../scripts/cluster-copy.js';

describe('duplicated summary repair', () => {
  const title = 'Liquidated company behind much-loved York wine bar owes over £40,000';
  const desc = 'The company behind a much-loved Haxby wine bar recently entered liquidation with debts topping £40,000.';

  it('strips verbatim headline prefix and content echoing description', () => {
    const broken = `${title} — ${desc} — ${desc}`;
    expect(repairDuplicatedSummary(title, broken)).toBe(desc);
  });

  it('leaves clean LLM copy untouched', () => {
    const clean = 'Sony confirmed record player counts across the launch window, exceeding prior platform highs.';
    expect(repairDuplicatedSummary('GTA 6 breaks records', clean)).toBe(clean);
  });

  it('keeps content that continues past the shared prefix', () => {
    const content = desc + ' Creditors were notified last week.';
    const broken = `${title} — ${desc} — ${content}`;
    const repaired = repairDuplicatedSummary(title, broken);
    expect(repaired).toContain('Creditors were notified');
    // the shared prefix appears only once
    expect(repaired.split('The company behind').length - 1).toBe(1);
  });

  it('does not strip short coincidental overlaps (<6 words)', () => {
    const a = 'The council voted today.';
    const b = 'The council of elders objected strongly to the proposal.';
    expect(repairDuplicatedSummary('x y z', `${a} — ${b}`)).toBe(`${a} — ${b}`);
  });

  it('fallback copy never contains the headline verbatim', () => {
    const copy = fallbackClusterCopy([{ originalTitle: title, description: desc, content: desc, category: 'Business' }]);
    expect(copy.summary.startsWith(copy.headline)).toBe(false);
    expect(copy.summary.split('The company behind').length - 1).toBe(1);
  });
});
