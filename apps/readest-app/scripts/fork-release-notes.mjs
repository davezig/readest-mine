#!/usr/bin/env node
/**
 * Fork: prints the FORK_CHANGELOG.md entries ("### title" and its text) that
 * the previous release's copy of the file did not have, matched by title.
 *
 *   node scripts/fork-release-notes.mjs <changelog> <previous changelog>
 */
import { readFileSync } from 'node:fs';

const [current, previous] = process.argv.slice(2).map((path) =>
  readFileSync(path, 'utf8')
    .split(/^(?=### )/m)
    .filter((entry) => entry.startsWith('### '))
    .map((entry) => entry.trim()),
);
const titleOf = (entry) => entry.split('\n', 1)[0];
const released = new Set(previous.map(titleOf));
const added = current.filter((entry) => !released.has(titleOf(entry)));

console.log(added.join('\n\n') || 'No changes to the app or the plugin since the last release.');
