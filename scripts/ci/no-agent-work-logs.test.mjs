import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

const WORK_LOG = /^(?:logs\/.*|(?:.*\/)?(?:progress\.txt|TASK_LOG\.md|LEARNINGS\.md|lrd\.json|_memory\.md))$/;
const FIXTURES = /(?:^|\/)(?:fixtures?|tests?|testing)\//;

// Existing debt; entries may only be removed. progress.txt is a 270 KB agent verification record that
// PATCHES.md and ci-desktop-packaging.yml still mention, so it needs an owner's decision, not a drive-by delete.
export const knownDebt = new Set(['progress.txt']);

export function strayWorkLogs(files, debt = knownDebt) {
  return files.filter(file => WORK_LOG.test(file) && !FIXTURES.test(file) && !debt.has(file));
}

export function staleDebt(files, debt = knownDebt) {
  return [...debt].filter(file => !files.includes(file));
}

const tracked = () => execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean);

test('no agent work log is committed', () => {
  const files = tracked();
  assert.deepEqual(strayWorkLogs(files).map(file => `${file}: agent work logs belong in the PR description or an issue, not in the repository. git rm it.`), []);
  assert.deepEqual(staleDebt(files).map(file => `${file} is gone: remove it from knownDebt in scripts/ci/no-agent-work-logs.test.mjs.`), []);
});

test('detector flags work logs anywhere but leaves fixtures and known debt alone', () => {
  const files = ['logs/TASK_LOG.md', 'logs/run.txt', 'apps/x/progress.txt', 'docs/LEARNINGS.md', 'progress.txt', 'lawoss/testing/fixtures/progress.txt', 'apps/app/src/progress.tsx', 'docs/progress.md'];
  assert.deepEqual(strayWorkLogs(files), ['logs/TASK_LOG.md', 'logs/run.txt', 'apps/x/progress.txt', 'docs/LEARNINGS.md']);
  assert.deepEqual(staleDebt(['a'], new Set(['progress.txt'])), ['progress.txt']);
});
