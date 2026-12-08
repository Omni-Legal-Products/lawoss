import { stopNativeChild } from '../../../lawoss/testing/isir/native/owned-process.mjs';
import { validateLiveIdentity } from './release-acceptance-macos.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline/promises';
import { REQUIRED_NATIVE_SCENARIOS, sha256 } from '../../../scripts/release/release-evidence.mjs';

const VERIFY_SCRIPT = resolve(fileURLToPath(new URL('../../../scripts/release/verify-windows-signature.ps1', import.meta.url)));
const EXPECTED_PUBLISHER = 'the Software s.r.o.';
const INSTALLER_NAME = /^lawoss-win-(x64|arm64)-.+\.exe$/i;

function powershell(args, { timeout = 120000, env = process.env } = {}) {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], {
        stdio: 'pipe',
        timeout,
        env,
        windowsHide: true,
    });
}

/** Verify Authenticode on the final installer bytes through the existing release checker. */
export async function verifyWindowsInstaller({ asset, scratch }) {
    const name = basename(asset);
    if (!INSTALLER_NAME.test(name))
        throw new Error('Windows acceptance requires the final NSIS installer');
    const stagedDir = join(scratch, 'installer');
    await mkdir(stagedDir, { recursive: true });
    const staged = join(stagedDir, name);
    await copyFile(asset, staged);
    const args = ['-File', VERIFY_SCRIPT, '-ArtifactDirectory', stagedDir];
    // Production expects the LAWOSS publisher. SignPath test certificates keep their own subject.
    if (process.env.SIGNPATH_TEST !== 'true')
        args.push('-ExpectedPublisher', EXPECTED_PUBLISHER);
    powershell(args, { env: process.env });
}

function captureOwnedWindow(hwnd, outputPath) {
    // Prefer Windows PowerShell 5.1 + GDI; System.Drawing is part of that desktop host.
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class LawossWindowCapture {
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static void Capture(IntPtr hwnd, string path) {
    if (!GetWindowRect(hwnd, out RECT rect)) throw new InvalidOperationException("GetWindowRect failed");
    int width = rect.Right - rect.Left, height = rect.Bottom - rect.Top;
    if (width <= 0 || height <= 0) throw new InvalidOperationException("Owned window has no visible area");
    using (var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb))
    using (var graphics = Graphics.FromImage(bitmap)) {
      IntPtr hdc = graphics.GetHdc();
      try {
        if (!PrintWindow(hwnd, hdc, 2)) throw new InvalidOperationException("PrintWindow failed");
      } finally { graphics.ReleaseHdc(hdc); }
      bitmap.Save(path, ImageFormat.Png);
    }
  }
}
"@
[LawossWindowCapture]::Capture([IntPtr]${hwnd}, '${outputPath.replace(/'/g, "''")}')
`;
    powershell(['-Command', script], { timeout: 30000 });
}

async function launchOwnedApp({ installedApp, profileRoot, build, timeoutMs = 90000 }) {
    const executable = await realpath(installedApp);
    if (!executable.toLowerCase().endsWith('.exe'))
        throw new Error('Windows acceptance requires the packaged LAWOSS.exe');
    const root = await realpath(profileRoot);
    const userdata = join(root, 'userdata');
    const runtime = join(root, 'runtime');
    const workspace = join(root, 'workspace');
    const home = join(root, 'home');
    const config = join(root, 'config');
    const data = join(root, 'data');
    const cache = join(root, 'cache');
    for (const path of [userdata, runtime, workspace, home, config, data, cache, join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')])
        await mkdir(path, { recursive: true });
    const discoveryPath = join(userdata, 'legalwork-ui-control.json');
    await rm(discoveryPath, { force: true });
    const inherited = Object.fromEntries(['PATH', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TMP', 'TEMP', 'PATHEXT', 'ComSpec', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERNAME', 'USERDOMAIN'].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
    const child = spawn(executable, [], {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: false,
        env: {
            ...inherited,
            HOME: home,
            USERPROFILE: home,
            APPDATA: join(home, 'AppData', 'Roaming'),
            LOCALAPPDATA: join(home, 'AppData', 'Local'),
            XDG_CONFIG_HOME: config,
            XDG_DATA_HOME: data,
            XDG_CACHE_HOME: cache,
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
    const appRoot = await realpath(dirname(executable));
    const expected = {
        build,
        pid: child.pid,
        userData: userdata,
        executable,
        rendererRoot: join(appRoot, 'resources', 'app-dist'),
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

/** Real Windows adapter. Manual judgments stay explicit and are captured alongside live native observations. */
export async function runWindowsAcceptance({ installedApp, asset, evidence, profileKind, profileRoot, manual = false, evidenceUrl, operator, timeoutMs }) {
    if (process.platform !== 'win32' || evidence.build.platform !== 'win32' || process.arch !== evidence.build.arch)
        throw new Error('Windows target host is unavailable');
    const scratch = await mkdtemp(join(tmpdir(), 'lawoss-native-acceptance-win-'));
    let app, reader;
    try {
        await verifyWindowsInstaller({ asset: resolve(asset), scratch });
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
                const source = /^window:(\d+):/.exec(live.windowSourceId ?? '');
                if (!source)
                    throw new Error('Owned native window capture unavailable');
                const screenshot = join(scratch, `${scenario}.png`);
                captureOwnedWindow(source[1], screenshot);
                const output = join(profileRoot, `acceptance-${profileKind}-${scenario}-${Date.now()}.png`);
                const bytes = await readFile(screenshot);
                await writeFile(output, bytes, { flag: 'wx' });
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
            signature: { status: 'verified', method: 'authenticode-and-installer-exe' },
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
