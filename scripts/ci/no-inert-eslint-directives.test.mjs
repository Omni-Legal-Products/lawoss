import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const NOT_OURS = /(?:^|\/)(?:vendor|bundle|dist|third-party)\//;
// Built in pieces so this file never contains the literal text it searches for.
const DIRECTIVE_TEXT = 'eslint' + '-disable';

// Upstream files that already carry directives. Counts may only go down; a lower count must be
// written back here so the ratchet tightens. Never add a file: LAWOSS code carries none.
export const upstreamBaseline = {
  'apps/app/src/app/lib/app-inspector.ts': 1,
  'apps/app/src/react-app/domains/onboarding/audio-step.tsx': 2,
  'apps/app/src/react-app/domains/onboarding/office-step.tsx': 1,
  'apps/app/src/react-app/domains/recorder/model-manager.tsx': 1,
  'apps/app/src/react-app/domains/recorder/recorder-setup.tsx': 2,
  'apps/app/src/react-app/domains/session/surface/session-surface.tsx': 1,
  'apps/app/src/react-app/domains/settings/pages/dictation-readiness.tsx': 2,
  'apps/app/src/react-app/domains/settings/pages/recorder-view.tsx': 1,
  'apps/app/src/react-app/domains/workspace/create-workspace-modal-state.ts': 1,
  'apps/app/src/react-app/kernel/global-sdk-provider.tsx': 1,
  'apps/app/src/react-app/shell/control/control-provider.tsx': 1,
  'apps/app/src/react-app/shell/desktop-runtime-boot.ts': 1,
  'apps/app/src/react-app/shell/settings-route.tsx': 1,
  'packages/types/src/desktop-ipc.ts': 1,
  'packages/ui/src/react/components/menu.tsx': 1,
};

export function directiveCounts(files, read) {
  const counts = {};
  for (const file of files) {
    if (!SOURCE.test(file) || NOT_OURS.test(file)) continue;
    const n = read(file).split(DIRECTIVE_TEXT).length - 1;
    if (n) counts[file] = n;
  }
  return counts;
}

export function violations(counts, baseline) {
  const out = [];
  for (const [file, n] of Object.entries(counts)) {
    const allowed = baseline[file] ?? 0;
    if (n > allowed) out.push(`${file}: ${n} ${DIRECTIVE_TEXT} directive(s), ${allowed} allowed. ESLint is not installed in this repo, so the directive suppresses nothing. Delete it; if the reason matters, keep it as a plain comment.`);
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const n = counts[file] ?? 0;
    if (n < allowed) out.push(`${file}: baseline says ${allowed} but found ${n}. Lower the entry in scripts/ci/no-inert-eslint-directives.test.mjs (remove it at 0).`);
  }
  return out;
}

const tracked = () => execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean);

test(`${DIRECTIVE_TEXT} directives only exist where they already did, because no ESLint runs here`, () => {
  const lock = readFileSync(new URL('../../pnpm-lock.yaml', import.meta.url), 'utf8');
  assert.ok(!/(?:^|['\s/])eslint@/m.test(lock),
    'ESLint is now installed. Delete scripts/ci/no-inert-eslint-directives.test.mjs and run ESLint instead.');
  const counts = directiveCounts(tracked(), file => readFileSync(new URL(file, new URL('../../', import.meta.url)), 'utf8'));
  assert.deepEqual(violations(counts, upstreamBaseline), []);
});

test('violations names the file and the fix, and ratchets baseline entries downward', () => {
  assert.equal(violations({ 'a.ts': 1 }, {}).length, 1);
  assert.match(violations({ 'a.ts': 1 }, {})[0], /^a\.ts: .*Delete it/);
  assert.deepEqual(violations({ 'a.ts': 1 }, { 'a.ts': 1 }), []);
  assert.match(violations({}, { 'a.ts': 1 })[0], /Lower the entry/);
});

test('directiveCounts ignores vendored and generated sources and non-source files', () => {
  const read = () => `// ${DIRECTIVE_TEXT}-next-line x\n`;
  assert.deepEqual(directiveCounts(['a/vendor/x.mjs', 'b/bundle/x.js', 'c/README.md', 'd.ts'], read), { 'd.ts': 1 });
});
