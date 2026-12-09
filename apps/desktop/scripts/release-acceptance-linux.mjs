import { stopNativeChild } from '../../../lawoss/testing/isir/native/owned-process.mjs';
import { compareInstalledTree, validateLiveIdentity } from './release-acceptance-macos.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline/promises';
import { REQUIRED_NATIVE_SCENARIOS, sha256 } from '../../../scripts/release/release-evidence.mjs';

const APPIMAGE_NAME = /^lawoss-linux-(x86_64|arm64)-.+\.AppImage$/i;
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

/**
 * Linux has no Authenticode/codesign in this release pipeline (AppImages stay unsigned).
 * Verified method `appimage-elf-and-installed-tree` means:
 * - final AppImage name matches the release artifact pattern
 * - bytes begin with ELF magic and the staged file is executable
 * - `--appimage-extract` tree matches the installed unpacked executable directory byte-for-byte
 * Live IPC identity and operator scenario PASS remain separate fail-closed gates.
 */
export async function verifyLinuxAppImageBytes(assetPath) {
    const name = basename(assetPath);
    if (!APPIMAGE_NAME.test(name))
        throw new Error('Linux acceptance requires the final AppImage');
    const info = await lstat(assetPath);
    if (!info.isFile() || info.isSymbolicLink())
        throw new Error('AppImage must be a regular file');
    const fd = await readFile(assetPath);
    if (fd.length < 4 || !fd.subarray(0, 4).equals(ELF_MAGIC))
        throw new Error('AppImage is not an ELF executable');
    return name;
}

async function verifyLinuxInstallation({ installedApp, asset, scratch }) {
    await verifyLinuxAppImageBytes(asset);
    const staged = join(scratch, basename(asset));
    await copyFile(asset, staged);
    await chmod(staged, 0o755);
    const extractRoot = join(scratch, 'extracted');
    await mkdir(extractRoot);
    // Built-in AppImage extraction; does not require FUSE mount.
    execFileSync(staged, ['--appimage-extract'], { cwd: extractRoot, stdio: 'pipe', timeout: 180000, env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' } });
    const squash = join(extractRoot, 'squashfs-root');
    const installedRoot = await realpath(dirname(installedApp));
    await compareInstalledTree(squash, installedRoot);
}

function captureOwnedWindow(windowId, outputPath) {
    // X11 ImageMagick capture of the owned Chromium window. Wayland-only hosts fail closed.
    execFileSync('import', ['-window', windowId, outputPath], { stdio: 'pipe', timeout: 15000 });
}

async function launchOwnedApp({ installedApp, profileRoot, build, timeoutMs = 90000 }) {
    const executable = await realpath(installedApp);
    const info = await lstat(executable);
    if (!info.isFile() || info.isSymbolicLink())
        throw new Error('Linux acceptance requires the packaged legalwork executable');
    const root = await realpath(profileRoot);
    const userdata = join(root, 'userdata');
    const runtime = join(root, 'runtime');
    const workspace = join(root, 'workspace');
    for (const path of [userdata, runtime, workspace, join(root, 'home'), join(root, 'config'), join(root, 'data'), join(root, 'state'), join(root, 'cache')])
        await mkdir(path, { recursive: true, mode: 0o700 });
    const discoveryPath = join(userdata, 'legalwork-ui-control.json');
    await rm(discoveryPath, { force: true });
    const inherited = Object.fromEntries(['PATH', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TERM', 'USER', 'LOGNAME', 'DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'HOME'].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
    const child = spawn(executable, [], {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...inherited,
            HOME: join(root, 'home'),
            XDG_CONFIG_HOME: join(root, 'config'),
            XDG_DATA_HOME: join(root, 'data'),
            XDG_STATE_HOME: join(root, 'state'),
            XDG_CACHE_HOME: join(root, 'cache'),
            NODE_OPTIONS: '',
            ELECTRON_RUN_AS_NODE: '',
            LEGALWORK_DEV_MODE: '0',
            LEGALWORK_ELECTRON_USERDATA: userdata,
            LEGALWORK_DATA_DIR: runtime,
            LEGALWORK_SERVER_CONFIG: join(runtime, 'server.json'),
            LEGALWORK_RUNTIME_DB: join(runtime, 'runtime.db'),
            OPENCODE_DB: join(runtime, 'opencode.db'),
            LEGALWORK_WORKSPACES: workspace,
            LEGALWORK_WORD_ADDIN: '0',
        },
    });
    let launchError;
    child.once('error', error => { launchError = error; });
    child.stdout.resume();
    child.stderr.resume();
    const closed = new Promise(resolveClosed => child.once('close', resolveClosed));
    async function stop() {
        await stopNativeChild(child, 5_000);
        await Promise.race([closed, delay(5_000, undefined, { ref: false })]);
    }
    const expected = {
        build,
        pid: child.pid,
        userData: userdata,
        executable,
        rendererRoot: join(await realpath(dirname(executable)), 'resources', 'app-dist'),
    };
    let discovery;
    async function request(path) {
        const response = await fetch(`${discovery.baseUrl}${path}`, {
            headers: { authorization: `Bearer ${discovery.token}` },
            signal: AbortSignal.timeout(5000),
        });
        if (!response.ok)
            throw new Error('Shipping UI control request failed');
        return response.json();
    }
    async function observe() {
        const identity = await request('/build-info');
        identity.snapshot = await request('/snapshot');
        validateLiveIdentity(identity, expected);
        return identity;
    }
    try {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (launchError)
                throw launchError;
            if (child.exitCode !== null || child.signalCode !== null)
                throw new Error('Installed app exited before native readiness');
            try {
                discovery = JSON.parse(await readFile(discoveryPath, 'utf8'));
                if (typeof discovery.token !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(discovery.baseUrl))
                    throw new Error('Invalid owned discovery');
                const identity = await observe();
                return { stop, observe, identity, pid: child.pid };
            }
            catch { /* Discovery and renderer may not yet be ready. The original deadline remains. */ }
            await delay(200);
        }
        throw new Error('Native readiness timeout or live IPC identity mismatch');
    }
    catch (error) {
        await stop();
        throw error;
    }
}

const instructions = {
    onboarding: 'Complete Ty → AI (skip permitted) → Folder on synthetic data. Verify an ordinary folder and existing OKF without the historical OKF-choice screen.',
    'native-picker': 'Open the real native folder picker, cancel it, reopen it, select the synthetic folder, and verify the visible selected folder.',
    okf: 'Create a synthetic client and matter through preview/apply and inspect the resulting OKF files and native view.',
    restart: 'After the measured restart, verify the same synthetic client, matter, selected folder, and settings.',
    memory: 'Record synthetic matter memory, start a new conversation, and verify it uses that matter memory.',
    'client-isolation': 'Use three synthetic clients. Verify a client session cannot access a different client and moving between clients preserves the office overview.',
    'practice-overview': 'Verify all clients, a read failure and recovery, changed workspace, and date rollover using the approved practice acceptance procedure.',
    'deadline-cz': 'Run the approved CZ delivery → calculation → human confirmation → OKF → ICS journey, then change the candidate and verify invalidation.',
    'deadline-sk': 'Run the approved SK delivery → calculation → human confirmation → OKF → ICS journey and verify repeated export is idempotent.',
    'cloud-policy-cz': 'Run the approved CZ policy journey for the actual configured service, including revocation and all supported protected-context paths. Missing account or legal gate is blocked.',
    'cloud-policy-sk': 'Run the approved SK policy journey, source LegalWork disabled/enabled and a test provider. Missing account or unsupported route is blocked.',
};

/** Real Linux adapter. Manual judgments stay explicit and are captured alongside live native observations. */
export async function runLinuxAcceptance({ installedApp, asset, evidence, profileKind, profileRoot, manual = false, evidenceUrl, operator, timeoutMs }) {
    if (process.platform !== 'linux' || evidence.build.platform !== 'linux' || process.arch !== evidence.build.arch)
        throw new Error('Linux target host is unavailable');
    const scratch = await mkdtemp(join(tmpdir(), 'lawoss-native-acceptance-linux-'));
    let app, reader;
    try {
        await verifyLinuxInstallation({ installedApp: resolve(installedApp), asset: resolve(asset), scratch });
        app = await launchOwnedApp({ installedApp: resolve(installedApp), profileRoot, build: evidence.build, timeoutMs });
        const observations = [{ scenario: 'startup', pid: app.pid, route: app.identity.snapshot.route, build: app.identity.build }];
        const scenarios = [];
        const attachments = [];
        const canPrompt = manual && process.stdin.isTTY && process.stdout.isTTY && typeof operator === 'string' && operator.trim() && /^https:\/\//.test(evidenceUrl ?? '');
        if (canPrompt)
            reader = createInterface({ input: process.stdin, output: process.stdout });
        for (const scenario of REQUIRED_NATIVE_SCENARIOS) {
            if (scenario === 'restart') {
                await app.stop();
                app = null;
                app = await launchOwnedApp({ installedApp: resolve(installedApp), profileRoot, build: evidence.build, timeoutMs });
            }
            let status = 'blocked';
            if (reader) {
                const answer = await reader.question(`\n${scenario}: ${instructions[scenario]}\nRecord pass, fail, or blocked after performing the steps: `);
                status = ['pass', 'fail', 'blocked'].includes(answer.trim()) ? answer.trim() : 'blocked';
            }
            const live = await app.observe();
            observations.push({ scenario, pid: app.pid, route: live.snapshot.route, build: live.build });
            if (status === 'pass') {
                const source = /^window:(0x[0-9a-fA-F]+|\d+):/.exec(live.windowSourceId ?? '');
                if (!source)
                    throw new Error('Owned native window capture unavailable');
                const screenshot = join(scratch, `${scenario}.png`);
                captureOwnedWindow(source[1], screenshot);
                const output = join(profileRoot, `acceptance-${profileKind}-${scenario}-${Date.now()}.png`);
                const bytes = await readFile(screenshot);
                await writeFile(output, bytes, { flag: 'wx', mode: 0o600 });
                attachments.push({ scenario, path: output, sha256: sha256(bytes) });
            }
            scenarios.push({ scenario, status, method: reader ? 'operator-native-ui' : 'native-preflight-only', operator: reader ? operator : null, evidenceUrl: status === 'pass' ? evidenceUrl : null });
        }
        return {
            build: evidence.build,
            profileKind,
            assetSha256: sha256(await readFile(asset)),
            legalworkDevMode: false,
            scenarios,
            observations,
            attachments,
            signature: { status: 'verified', method: 'appimage-elf-and-installed-tree' },
        };
    }
    finally {
        reader?.close();
        try {
            await app?.stop();
        }
        finally {
            await rm(scratch, { recursive: true, force: true });
        }
    }
}
