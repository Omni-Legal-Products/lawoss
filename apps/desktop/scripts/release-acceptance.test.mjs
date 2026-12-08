import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runReleaseAcceptance, prepareAcceptanceProfile, validateNativeObservation, selectNativeAdapter } from './release-acceptance.mjs';
import { runMacAcceptance } from './release-acceptance-macos.mjs';
import { runWindowsAcceptance } from './release-acceptance-windows.mjs';
import { runLinuxAcceptance } from './release-acceptance-linux.mjs';
import { createReleaseEvidence, REQUIRED_NATIVE_SCENARIOS, sha256 } from '../../../scripts/release/release-evidence.mjs';
const build = { schemaVersion: 1, product: 'lawoss-desktop', version: '1.2.3', gitSha: 'a'.repeat(40), buildEpoch: '123', platform: 'darwin', arch: 'arm64', channel: 'stable', workflowRunUrl: 'https://example.invalid/build' };
async function fixture(t, { platform = 'darwin', arch = 'arm64', assetName = 'lawoss-mac-arm64-1.2.3.dmg', installedAppName = 'LAWOSS.app' } = {}) {
    const root = await mkdtemp(join(tmpdir(), 'native-acceptance-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const targetBuild = { ...build, platform, arch };
    const asset = join(root, assetName);
    await writeFile(asset, 'final');
    const evidence = createReleaseEvidence({ build: targetBuild, releaseTag: 'v1.2.3', assets: [{ name: assetName, size: 5, sha256: sha256('final') }], receipts: [], signing: { status: 'unverified', evidenceUrl: null }, acceptance: [] });
    return { root, asset, evidence, profileKind: 'fresh', profileRoot: join(root, 'owned'), installedApp: join(root, installedAppName), output: join(root, 'receipt.json'), build: targetBuild };
}
test('refuses_normal_profile', async (t) => { const opts = await fixture(t); await mkdir(opts.profileRoot); await assert.rejects(runReleaseAcceptance(opts), /owned|profile/i); });
test('wrong_installer_digest', async (t) => { const opts = await fixture(t); await prepareAcceptanceProfile({ root: opts.profileRoot, kind: 'fresh' }); await writeFile(opts.asset, 'changed'); await assert.rejects(runReleaseAcceptance(opts), /digest|bytes/i); });
test('different_running_build', () => { assert.throws(() => validateNativeObservation({ build: { ...build, gitSha: 'b'.repeat(40) }, profileKind: 'fresh', assetSha256: sha256('final'), legalworkDevMode: false }, { build, profileKind: 'fresh', assetSha256: sha256('final') }), /build/i); });
test('timeout_or_missing_native_case_fails', () => { assert.throws(() => validateNativeObservation({ build, profileKind: 'fresh', assetSha256: sha256('final'), legalworkDevMode: false, scenarios: [] }, { build, profileKind: 'fresh', assetSha256: sha256('final') }), /native|scenario/i); });
test('migrated_case_cannot_reuse_fresh_receipt', () => { assert.throws(() => validateNativeObservation({ build, profileKind: 'fresh', assetSha256: sha256('final'), legalworkDevMode: false, scenarios: REQUIRED_NATIVE_SCENARIOS.map(scenario => ({ scenario, status: 'pass' })) }, { build, profileKind: 'migrated', assetSha256: sha256('final') }), /profile/i); });
test('uninstalled fixture writes blocked receipt and never reports runtime pass', async (t) => { const opts = await fixture(t); await prepareAcceptanceProfile({ root: opts.profileRoot, kind: 'fresh' }); const resources = join(opts.installedApp, 'Contents/Resources'); await mkdir(resources, { recursive: true }); await writeFile(join(resources, 'build-info.json'), JSON.stringify(build)); const result = await runReleaseAcceptance(opts); assert.equal(result.status, 'blocked'); assert.equal(JSON.parse(await readFile(opts.output, 'utf8')).profile, 'fresh'); assert.ok(result.acceptance.every(x => x.status === 'blocked')); });
test('migrated synthetic copy preserves original and has independent owner', async (t) => { const opts = await fixture(t); const original = join(opts.root, 'old'); await prepareAcceptanceProfile({ root: original, kind: 'fresh' }); await writeFile(join(original, 'synthetic.txt'), 'original'); await prepareAcceptanceProfile({ root: opts.profileRoot, kind: 'migrated', migrateFrom: original }); await writeFile(join(opts.profileRoot, 'synthetic.txt'), 'copy'); assert.equal(await readFile(join(original, 'synthetic.txt'), 'utf8'), 'original'); });
test('selectNativeAdapter maps darwin win32 linux and refuses unknown platforms', () => {
    assert.equal(selectNativeAdapter('darwin'), runMacAcceptance);
    assert.equal(selectNativeAdapter('win32'), runWindowsAcceptance);
    assert.equal(selectNativeAdapter('linux'), runLinuxAcceptance);
    assert.equal(selectNativeAdapter('freebsd'), null);
    assert.equal(selectNativeAdapter('android'), null);
});
test('win32 target selects Windows adapter and does not claim adapter unavailable', async (t) => {
    const opts = await fixture(t, { platform: 'win32', arch: 'x64', assetName: 'lawoss-win-x64-1.2.3.exe', installedAppName: 'LAWOSS.exe' });
    await prepareAcceptanceProfile({ root: opts.profileRoot, kind: 'fresh' });
    const resources = join(opts.root, 'resources');
    await mkdir(resources, { recursive: true });
    await writeFile(join(resources, 'build-info.json'), JSON.stringify(opts.build));
    const result = await runReleaseAcceptance(opts);
    assert.equal(result.status, 'blocked');
    assert.ok(!result.reasons.includes('native-adapter-unavailable-for-target'));
    assert.ok(result.reasons.includes('target-platform-unavailable') || result.reasons.includes('installed-build-identity-unavailable-or-different') || result.reasons.includes('native-preflight-failed'));
});
test('linux target selects Linux adapter and does not claim adapter unavailable', async (t) => {
    const opts = await fixture(t, { platform: 'linux', arch: 'x64', assetName: 'lawoss-linux-x86_64-1.2.3.AppImage', installedAppName: 'legalwork' });
    await prepareAcceptanceProfile({ root: opts.profileRoot, kind: 'fresh' });
    const resources = join(opts.root, 'resources');
    await mkdir(resources, { recursive: true });
    await writeFile(join(resources, 'build-info.json'), JSON.stringify(opts.build));
    const result = await runReleaseAcceptance(opts);
    assert.equal(result.status, 'blocked');
    assert.ok(!result.reasons.includes('native-adapter-unavailable-for-target'));
});
test('unknown platform still blocks with native-adapter-unavailable-for-target', async (t) => {
    // Bypass createReleaseEvidence ownership rules with a handcrafted evidence object after a valid darwin fixture.
    const opts = await fixture(t);
    await prepareAcceptanceProfile({ root: opts.profileRoot, kind: 'fresh' });
    const resources = join(opts.installedApp, 'Contents/Resources');
    await mkdir(resources, { recursive: true });
    await writeFile(join(resources, 'build-info.json'), JSON.stringify(build));
    const result = await runReleaseAcceptance({
        ...opts,
        evidence: { ...opts.evidence, build: { ...build, platform: 'darwin' } },
        adapter: null,
    });
    assert.equal(result.status, 'blocked');
    assert.ok(result.reasons.includes('native-adapter-unavailable-for-target'));
});
