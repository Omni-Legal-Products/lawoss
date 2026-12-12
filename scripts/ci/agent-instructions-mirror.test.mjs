import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

export function mirrorDifference(agents, claude) {
  if (agents === claude) return null;
  const a = agents.split('\n'), c = claude.split('\n');
  const line = a.findIndex((text, i) => text !== c[i]);
  const first = line === -1 ? Math.min(a.length, c.length) : line;
  return `AGENTS.md and CLAUDE.md differ from line ${first + 1}. AGENTS.md is the source: run \`cp AGENTS.md CLAUDE.md\` and commit both.`;
}

test('root CLAUDE.md is a byte-identical mirror of AGENTS.md', () => {
  const read = name => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
  assert.equal(mirrorDifference(read('AGENTS.md'), read('CLAUDE.md')), null);
});

test('mirrorDifference reports the first differing line and the fix', () => {
  assert.equal(mirrorDifference('a\nb', 'a\nb'), null);
  assert.match(mirrorDifference('a\nb\nc', 'a\nB\nc'), /differ from line 2.*cp AGENTS\.md CLAUDE\.md/);
  assert.match(mirrorDifference('a\nb', 'a\nb\nc'), /differ from line 3/);
  assert.match(mirrorDifference('a\nb\nc', 'a\nb'), /differ from line 3/);
});
