import { runNativeAcceptance } from './release-acceptance-native.mjs';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

const windows = {
    label: 'Windows',
    hostPlatform: 'win32',
    scratchPrefix: 'lawoss-native-acceptance-win-',
    signatureMethod: 'authenticode-and-installer-exe',
    windowSourcePattern: /^window:(\d+):/,
    screenshotFileOptions: {},
    verifyAsset: verifyWindowsInstaller,
    captureOwnedWindow,
    launch: {
        assertExecutable(executable) {
            if (!executable.toLowerCase().endsWith('.exe'))
                throw new Error('Windows acceptance requires the packaged LAWOSS.exe');
        },
        inheritedEnv: ['PATH', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TMP', 'TEMP', 'PATHEXT', 'ComSpec', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERNAME', 'USERDOMAIN'],
        spawnOptions: { windowsHide: false },
        mkdirOptions: {},
        profileLayout: root => {
            const home = join(root, 'home');
            return {
                dirs: [home, join(root, 'config'), join(root, 'data'), join(root, 'cache'), join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')],
                env: {
                    HOME: home,
                    USERPROFILE: home,
                    APPDATA: join(home, 'AppData', 'Roaming'),
                    LOCALAPPDATA: join(home, 'AppData', 'Local'),
                    XDG_CONFIG_HOME: join(root, 'config'),
                    XDG_DATA_HOME: join(root, 'data'),
                    XDG_CACHE_HOME: join(root, 'cache'),
                },
            };
        },
    },
};

/** Real Windows adapter. The shared launch and scenario loop live in release-acceptance-native.mjs. */
export const runWindowsAcceptance = options => runNativeAcceptance(windows, options);
