import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { developmentCacheKey, fallbackBaseRef, reusableBaseProducer, verifyCachedEngine } from './cache-opencode-derivative.mjs';
import { writeFixtureDerivativeDistribution } from '../../packages/opencode-release/test-fixture.mjs';
import { sourceBuildIdentity } from '../../packages/opencode-release/build/prepare.mjs';
import { assembleDerivativeDistribution } from '../../packages/opencode-release/build/distribution.mjs';
import { macEntitlementsSha256 } from '../../packages/opencode-release/build/mac-signing.mjs';
import { sha256 } from '../../packages/opencode-release/build/candidate.mjs';
import recipe from '../../packages/opencode-release/build/recipe.json' with { type: 'json' };

test('build cache keys are exact and exclude production engines', () => {
  const identity = { mode: 'development', sourceKey: 'a'.repeat(64), targets: ['darwin-arm64'],
    files: { 'build/candidate.mjs': 'compiler-wrapper', 'derivative.mjs': 'old verifier' } };
  const key = developmentCacheKey(identity, { producer: '1' });
  assert.equal(key, developmentCacheKey(identity, { producer: '1' }));
  assert.equal(key, developmentCacheKey({ ...identity, sourceKey: 'b'.repeat(64),
    files: { ...identity.files, 'derivative.mjs': 'new error message' } }, { producer: '1' }));
  assert.notEqual(key, developmentCacheKey({ ...identity,
    files: { ...identity.files, 'build/candidate.mjs': 'changed compiler wrapper' } }, { producer: '1' }));
  assert.notEqual(key, developmentCacheKey({ ...identity, targets: ['linux-arm64'] }, { producer: '1' }));
  assert.notEqual(key, developmentCacheKey(identity, { producer: '2' }));
  assert.throws(() => developmentCacheKey({ ...identity, mode: 'production' }, {}), /Production/);
});

test('a cache miss reuses only a trusted base-branch producer with unchanged engine inputs', async () => {
  const bytes = { 'packages/opencode-release/build/recipe.json': 'reviewed recipe',
    'scripts/ci/build-opencode-derivative.mjs': 'reviewed producer' };
  const artifact = { name: 'opencode-derivative-ci', expired: false, created_at: '2026-11-17T10:00:00Z',
    workflow_run: { id: 123, head_sha: 'base-commit', head_branch: 'dev', repository_id: 1, head_repository_id: 1 } };
  const sameInputs = () => (sha, name) => bytes[name];
  const options = { identity: { mode: 'development', files: { 'build/recipe.json': sha256(bytes['packages/opencode-release/build/recipe.json']),
    'derivative.mjs': sha256('changed verifier') } }, helpers: { 'build-opencode-derivative.mjs': sha256(bytes['scripts/ci/build-opencode-derivative.mjs']) },
    baseSha: 'base-commit', baseRef: 'dev', readFileAt: sameInputs(), artifacts: [artifact] };
  assert.equal(await reusableBaseProducer(options), 123);
  assert.equal(await reusableBaseProducer({ ...options, readFileAt: () => 'changed source or producer' }), undefined);
  // LAWOSS: a base commit before engine v2 has no selection.json; `git show` fails and nothing is reused.
  assert.equal(await reusableBaseProducer({ ...options, readFileAt: () => { throw new Error('missing in base'); } }), undefined);
  for (const changed of [{ head_branch: 'other-branch' }, { head_repository_id: 2 }]) {
    assert.equal(await reusableBaseProducer({ ...options, artifacts: [{ ...artifact, workflow_run: { ...artifact.workflow_run, ...changed } }] }), undefined);
  }
  assert.equal(await reusableBaseProducer({ ...options, artifacts: [{ ...artifact, expired: true }] }), undefined);
  // LAWOSS: another dev commit (warm-cache build) is reused only when its engine inputs are identical.
  const other = { ...artifact, created_at: '2026-11-17T12:00:00Z', workflow_run: { ...artifact.workflow_run, id: 456, head_sha: 'other-commit' } };
  const changedAtOther = (sha, name) => sha === 'other-commit' ? 'changed recipe' : bytes[name];
  assert.equal(await reusableBaseProducer({ ...options, artifacts: [other] }), 456);
  assert.equal(await reusableBaseProducer({ ...options, artifacts: [other], readFileAt: changedAtOther }), undefined);
  // The exact base wins over a newer dev producer; a manual dev run without a base takes the newest match.
  assert.equal(await reusableBaseProducer({ ...options, artifacts: [other, artifact] }), 123);
  assert.equal(await reusableBaseProducer({ ...options, baseSha: '', artifacts: [artifact, other] }), 456);
  assert.equal(await reusableBaseProducer({ ...options, baseSha: '', artifacts: [artifact, other], readFileAt: changedAtOther }), 123);
  await assert.rejects(reusableBaseProducer({ ...options, identity: { ...options.identity, mode: 'production' } }), /Production/);
});

test('runs without a PR base reuse dev producers only on dev and on the locked local macOS branch', () => {
  const sha = 'e'.repeat(40);
  assert.equal(fallbackBaseRef({ BASE_REF: 'dev', GITHUB_REF_NAME: 'feat/x', GITHUB_EVENT_NAME: 'pull_request' }), 'dev');
  assert.equal(fallbackBaseRef({ GITHUB_REF_NAME: 'dev', GITHUB_EVENT_NAME: 'workflow_dispatch' }), 'dev');
  assert.equal(fallbackBaseRef({ GITHUB_REF_NAME: `ci/local-macos/pr-689/${sha}`, GITHUB_EVENT_NAME: 'push' }), 'dev');
  for (const [ref, event] of [[`ci/local-macos/pr-689/${sha}`, 'workflow_dispatch'], [`ci/local-macos/pr-689/${sha.slice(1)}`, 'push'],
    [`ci/local-macos/pr-0/${sha}`, 'push'], [`ci/local-macos/pr-689/${sha}/x`, 'push'], [`x/ci/local-macos/pr-689/${sha}`, 'push'],
    ['feat/x', 'push'], ['', 'push']]) {
    assert.equal(fallbackBaseRef({ GITHUB_REF_NAME: ref, GITHUB_EVENT_NAME: event }), '', `${event} ${ref}`);
  }
  assert.equal(fallbackBaseRef(), '');
});

test('complete cached archives are verified without recompiling; tampering and missing receipts fail', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ci-engine-cache-'));
  try {
    const f = await writeFixtureDerivativeDistribution(root);
    const identity = await sourceBuildIdentity({ mode: 'development', targets: recipe.targets });
    // Supply genuine build metadata around tiny, explicitly non-executable
    // fixture bytes. Verification uses the production archive/provenance code.
    for (const build of f.builds) {
      const filename = path.join(build.directory, 'provenance.json');
      const provenance = JSON.parse(await readFile(filename, 'utf8'));
      provenance.build = { wrapperSha256: identity.files['build/candidate.mjs'],
        signingHelperSha256: identity.files['build/mac-signing.mjs'], signingEntitlementsSha256: macEntitlementsSha256,
        recipeSha256: identity.files['build/recipe.json'], buildSha256: provenance.binary.sha256 };
      const bytes = JSON.stringify(provenance) + '\n';
      await writeFile(filename, bytes); build.provenanceSha256 = sha256(bytes);
      const binary = build.target.startsWith('windows-') ? 'opencode.exe' : 'opencode';
      await writeFile(path.join(build.directory, 'SHA256SUMS'), `${provenance.binary.sha256}  ${binary}\n${sha256(bytes)}  provenance.json\n`);
    }
    await rm(f.archives, { recursive: true });
    const manifestPath = path.join(root, 'derivative-release.json');
    const result = await assembleDerivativeDistribution({ builds: f.builds, outputDirectory: f.archives, manifestPath, onProgress: () => {} });
    const receipt = path.join(root, 'distribution-receipt.json');
    await writeFile(receipt, JSON.stringify(result));
    const verified = await verifyCachedEngine(root);
    assert.equal(verified.manifestSha256, result.manifestSha256);
    assert.equal(verified.targets.length, 12);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const archive = path.join(f.archives, manifest.artifacts[recipe.targets[0]].archive.filename);
    await writeFile(archive, 'corrupted archive');
    await assert.rejects(verifyCachedEngine(root), /corrupt/);
    await rm(receipt);
    await assert.rejects(verifyCachedEngine(root), { code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});
