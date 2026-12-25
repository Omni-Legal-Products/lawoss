import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256 } from './release-evidence.mjs';
import { planMacAlpha } from './publish-macos-alpha.mjs';

const repo = 'Omni-Legal-Products/lawoss';
const gitSha = 'a'.repeat(40);
const version = '0.2.1-alpha.47.gaaaaaaa';
const zipName = `lawoss-mac-arm64-${version}.zip`;
const zipSha = 'b'.repeat(64);

function fixture() {
  const manifest = `version: ${version}\nfiles:\n  - url: ${zipName}\n    sha512: abc==\n    size: 10\npath: ${zipName}\nsha512: abc==\nreleaseDate: '2026-12-23T10:00:00.000Z'\n`;
  const assets = [
    { name: zipName, size: 10, sha256: zipSha },
    { name: 'latest-mac-arm64.yml', size: Buffer.byteLength(manifest), sha256: sha256(Buffer.from(manifest)) },
  ];
  const releaseTag = 'alpha-macos-v0.2.1-alpha.47-aaaaaaa';
  const workflowRunUrl = `https://github.com/${repo}/actions/runs/5`;
  return {
    repo, manifest, expectedZipSha256: zipSha, currentVersion: '0.2.1-alpha.46.g016f2cb',
    run: { id: 5, path: '.github/workflows/alpha-macos-aarch64.yml', head_branch: 'dev', head_sha: gitSha, conclusion: 'success' },
    jobs: [{ steps: ['Verify the notarized LAWOSS publisher before recording evidence', 'Verify packaged startup'].map(name => ({ name, conclusion: 'success' })) }],
    release: { tag_name: releaseTag, target_commitish: gitSha, prerelease: true, name: `LAWOSS Alpha ${version} (macOS arm64)`, assets: [...assets.map(({ name, size, sha256 }) => ({ name, size, digest: `sha256:${sha256}` })), { name: 'release-evidence-darwin-arm64.json', size: 1, digest: 'sha256:x' }] },
    evidence: {
      schemaVersion: 1, releaseTag, assets, acceptance: [], signing: { status: 'unverified', evidenceUrl: null },
      build: { schemaVersion: 1, product: 'lawoss-desktop', version, gitSha, buildEpoch: '1797974340', platform: 'darwin', arch: 'arm64', channel: 'alpha', workflowRunUrl },
      receipts: [{ state: 'built', at: '2026-12-23T10:00:00.000Z', actor: 'ci', evidenceUrl: workflowRunUrl }],
    },
  };
}

test('ukazovateľ odkazuje na presné súbory zverejneného vydania', () => {
  const plan = planMacAlpha(fixture());
  const url = `https://github.com/${repo}/releases/download/alpha-macos-v0.2.1-alpha.47-aaaaaaa/${zipName}`;
  assert.equal(plan.zipUrl, url);
  assert.match(plan.pointer, new RegExp(`- url: ${url}\n`));
  assert.match(plan.pointer, new RegExp(`\npath: ${url}\nsha512: abc==`));
});

for (const [name, change] of [
  ['beh mimo dev', f => { f.run.head_branch = 'feat/x'; }],
  ['neúspešný beh', f => { f.run.conclusion = 'failure'; }],
  ['preskočené overenie notarizácie', f => { f.jobs[0].steps[0].conclusion = 'skipped'; }],
  ['nepodpísaný koncept', f => { f.release.name = `NEPODPÍSANÉ – len interný tím · ${f.release.name}`; }],
  ['iný ZIP než schválený', f => { f.expectedZipSha256 = 'c'.repeat(64); }],
  ['vymenený súbor vo vydaní', f => { f.release.assets[0].digest = `sha256:${'d'.repeat(64)}`; }],
  ['dôkaz z iného behu', f => { f.run.id = 6; }],
  ['upravený manifest', f => { f.manifest += '# x\n'; }],
  ['staršia verzia než ponúkaná', f => { f.currentVersion = '0.2.1-alpha.48.gbbbbbbb'; }],
  ['neznáma ponúkaná verzia', f => { f.currentVersion = undefined; }],
]) test(`odmietne: ${name}`, () => { const input = fixture(); change(input); assert.throws(() => planMacAlpha(input)); });
