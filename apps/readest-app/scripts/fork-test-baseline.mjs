#!/usr/bin/env node
/**
 * Fork: runs the whole unit suite and compares the failures with a committed
 * list of known ones (scripts/fork-known-failures.json), so upstream's tests
 * stay untouched and can keep merging in.
 *
 *   node scripts/fork-test-baseline.mjs            check against the list
 *   node scripts/fork-test-baseline.mjs --update   rewrite the list from this run
 *
 * Use Node 24, as CI does: some upstream tests need APIs that Node 22 lacks.
 *
 * Exit 0: every failure is a known one. Exit 1: a test failed that is not on
 * the list (a real regression), or the run produced no result. Known tests
 * that now pass are reported so the list can shrink, but do not fail the check.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const listPath = join(here, 'fork-known-failures.json');
const outFile = join(mkdtempSync(join(tmpdir(), 'fork-baseline-')), 'result.json');
const update = process.argv.includes('--update');

const run = spawnSync(
  'pnpm',
  // The same invocation as upstream's `test:pr:web:unit`, with the JSON reporter.
  [
    'exec',
    'dotenv',
    '-e',
    '.env',
    '-e',
    '.env.test.local',
    '--',
    'vitest',
    'run',
    '--maxWorkers=4',
    '--reporter=json',
    `--outputFile=${outFile}`,
  ],
  { cwd: join(here, '..'), stdio: ['ignore', 'ignore', 'inherit'] },
);

let result;
try {
  result = JSON.parse(readFileSync(outFile, 'utf8'));
} catch {
  console.error(`No test result was produced (vitest exited ${run.status}).`);
  process.exit(1);
}

const failed = new Set();
for (const file of result.testResults) {
  const path = file.name.replace(/^.*?\/apps\/readest-app\//, '');
  // A file that failed to load has no per-test entries; count the file itself.
  if (file.status === 'failed' && file.assertionResults.length === 0) failed.add(`${path} :: (file failed to load)`);
  for (const t of file.assertionResults) {
    if (t.status === 'failed') failed.add(`${path} :: ${t.fullName}`);
  }
}

if (update) {
  writeFileSync(listPath, `${JSON.stringify([...failed].sort(), null, 2)}\n`);
  console.log(`Wrote ${failed.size} known failures to ${listPath}`);
  process.exit(0);
}

const known = new Set(JSON.parse(readFileSync(listPath, 'utf8')));
const fresh = [...failed].filter((id) => !known.has(id)).sort();
const fixed = [...known].filter((id) => !failed.has(id)).sort();

console.log(`${result.numTotalTests} tests, ${failed.size} failing, ${known.size} known.`);
if (fixed.length) {
  console.log(`\n${fixed.length} known failures now pass (remove from the list with --update):`);
  for (const id of fixed) console.log(`  + ${id}`);
}
if (fresh.length) {
  console.error(`\n${fresh.length} NEW failures, not on the known list:`);
  for (const id of fresh) console.error(`  - ${id}`);
  process.exit(1);
}
console.log('\nNo new failures.');
