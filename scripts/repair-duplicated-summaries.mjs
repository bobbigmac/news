#!/usr/bin/env node
/**
 * repair-duplicated-summaries.mjs — ONE-TIME migration, not a pipeline piece.
 *
 * A defect in fallbackClusterCopy built singleton summaries as
 * title — description — content, with feeds repeating themselves, so readers
 * saw the same sentence two or three times in most articles. The defect is
 * fixed at source; this script repairs the bounded set of already-baked
 * summaries in cache/digest.json exactly once, with a backup and a full
 * report of what changed.
 *
 * Usage:
 *   node scripts/repair-duplicated-summaries.mjs --dry   (report only)
 *   node scripts/repair-duplicated-summaries.mjs         (backup + apply)
 */

import { readFileSync, writeFileSync, copyFileSync } from 'fs';
import { repairDuplicatedSummary } from './cluster-copy.js';

const FILE = 'cache/digest.json';
const dry = process.argv.includes('--dry');

const digest = JSON.parse(readFileSync(FILE, 'utf8'));
const changes = [];
for (const c of digest.clusters || []) {
  if (!c.summary) continue;
  const repaired = repairDuplicatedSummary(c.headline, c.summary);
  if (repaired !== c.summary) {
    changes.push({
      id: c.id,
      headline: (c.headline || '').slice(0, 70),
      stories: (c.stories || []).length,
      before: c.summary.length,
      after: repaired.length,
      emptied: !repaired,
      sampleBefore: c.summary.slice(0, 140),
      sampleAfter: repaired.slice(0, 140),
    });
    if (!dry) c.summary = repaired;
  }
}

console.log(`clusters scanned: ${(digest.clusters || []).length}`);
console.log(`summaries repaired: ${changes.length}`);
console.log(`  emptied (contentless — title-only feeds): ${changes.filter(c => c.emptied).length}`);
console.log(`  multi-story clusters affected: ${changes.filter(c => c.stories > 1).length}`);
console.log('\nsamples:');
for (const c of changes.slice(0, 5)) {
  console.log(`\n  ${c.headline}`);
  console.log(`  before (${c.before}ch): ${c.sampleBefore}`);
  console.log(`  after  (${c.after}ch): ${c.sampleAfter || '(empty)'}`);
}

if (!dry) {
  const backup = `${FILE}.pre-dedupe-backup`;
  copyFileSync(FILE, backup);
  writeFileSync(FILE, JSON.stringify(digest, null, 2));
  console.log(`\nbackup: ${backup}`);
  console.log('applied — cache/digest.json repaired in place');
} else {
  console.log('\n(dry run — nothing written)');
}
