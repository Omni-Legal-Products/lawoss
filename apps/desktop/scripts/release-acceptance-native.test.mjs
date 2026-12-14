import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIRED_NATIVE_SCENARIOS } from '../../../scripts/release/release-evidence.mjs';
import { launchOwnedApp, runNativeAcceptance, scenarioInstructions } from './release-acceptance-native.mjs';

const FAKE_APP = fileURLToPath(new URL('./release-acceptance-native.fake-app.mjs', import.meta.url));
const build = { version: '1.2.3', gitSha: 'abc123', buildEpoch: 1700000000, platform: process.platform, arch: process.arch, channel: 'alpha' };

/** A packaged-app stand-in: a shell script that becomes the fake app, so the executable path and the pid match what the adapter spawned. */
async function fixture(t) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'native-acceptance-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const installed = join(root, 'installed');
    await mkdir(join(installed, 'resources', 'app-dist'), { recursive: true });
    const executable = join(installed, 'fake-app');
    await writeFile(executable, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_APP}"\n`);
    await chmod(executable, 0o755);
    const profileRoot = join(root, 'profile');
    await mkdir(profileRoot);
    const asset = join(root, 'asset.bin');
    await writeFile(asset, 'asset bytes');
    const platform = {
        label: 'Fake',
        hostPlatform: process.platform,
        scratchPrefix: 'native-acceptance-scratch-',
        signatureMethod: 'fake-method',
        windowSourcePattern: /^window:(\d+):/,
        screenshotFileOptions: { mode: 0o600 },
        verifyAsset: async () => {},
        captureOwnedWindow: () => { throw new Error('No scenario passes without an operator'); },
        launch: {
            assertExecutable: async () => {},
            inheritedEnv: ['PATH'],
            spawnOptions: {},
            mkdirOptions: { mode: 0o700 },
            profileLayout: profile => ({
                dirs: [join(profile, 'home'), join(profile, 'cache')],
                env: { HOME: join(profile, 'home'), FAKE_BUILD: JSON.stringify(build), FAKE_EXECUTABLE: executable, FAKE_RENDERER_ROOT: join(installed, 'resources', 'app-dist') },
            }),
        },
    };
    return { platform, executable, profileRoot, asset };
}

test('launchOwnedApp starts the app in an isolated profile and proves its live identity', async t => {
    const { platform, executable, profileRoot } = await fixture(t);
    process.env.NATIVE_ACCEPTANCE_SECRET = 'must-not-leak';
    t.after(() => { delete process.env.NATIVE_ACCEPTANCE_SECRET; });
    const app = await launchOwnedApp(platform, { installedApp: executable, profileRoot, build, timeoutMs: 20000 });
    t.after(() => app.stop());
    assert.equal(app.identity.snapshot.route, '/fake');
    assert.equal((await app.observe()).process.pid, app.pid);
    assert.deepEqual((await readdir(profileRoot)).sort(), ['cache', 'home', 'runtime', 'userdata', 'workspace']);
    assert.equal((await stat(join(profileRoot, 'home'))).mode & 0o777, 0o700);
    const env = JSON.parse(await readFile(join(profileRoot, 'userdata', 'env.json'), 'utf8'));
    assert.equal(env.HOME, join(profileRoot, 'home'));
    assert.equal(env.LEGALWORK_DEV_MODE, '0');
    assert.equal(env.LEGALWORK_DATA_DIR, join(profileRoot, 'runtime'));
    assert.equal(env.LEGALWORK_WORKSPACES, join(profileRoot, 'workspace'));
    assert.equal(env.NATIVE_ACCEPTANCE_SECRET, undefined);
});

test('launchOwnedApp stops the app and fails when the live identity does not match', async t => {
    const { platform, executable, profileRoot } = await fixture(t);
    await assert.rejects(launchOwnedApp(platform, { installedApp: executable, profileRoot, build: { ...build, version: '9.9.9' }, timeoutMs: 1500 }), /Native readiness timeout or live IPC identity mismatch/);
});

test('runNativeAcceptance without an operator reports every scenario blocked, relaunches for restart and never invents PASS', async t => {
    const { platform, executable, profileRoot, asset } = await fixture(t);
    const result = await runNativeAcceptance(platform, { installedApp: executable, asset, evidence: { build }, profileKind: 'fresh', profileRoot, timeoutMs: 20000 });
    assert.deepEqual(result.scenarios.map(item => item.scenario), REQUIRED_NATIVE_SCENARIOS);
    assert.ok(result.scenarios.every(item => item.status === 'blocked' && item.method === 'native-preflight-only'));
    assert.equal(result.observations.length, REQUIRED_NATIVE_SCENARIOS.length + 1);
    assert.deepEqual(result.attachments, []);
    assert.deepEqual(result.signature, { status: 'verified', method: 'fake-method' });
    assert.equal(result.legalworkDevMode, false);
    assert.match(result.assetSha256, /^[0-9a-f]{64}$/);
});

test('runNativeAcceptance refuses a host that is not the target platform', async t => {
    const { platform, executable, profileRoot, asset } = await fixture(t);
    await assert.rejects(runNativeAcceptance({ ...platform, hostPlatform: 'plan9' }, { installedApp: executable, asset, evidence: { build }, profileKind: 'fresh', profileRoot }), /Fake target host is unavailable/);
});

test('every required native scenario has operator instructions', () => {
    for (const scenario of REQUIRED_NATIVE_SCENARIOS)
        assert.equal(typeof scenarioInstructions[scenario], 'string', scenario);
});
