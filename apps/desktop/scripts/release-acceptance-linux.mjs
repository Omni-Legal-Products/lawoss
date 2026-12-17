import { compareInstalledTree } from './release-acceptance-macos.mjs';
import { execFileSync } from 'node:child_process';
import { chmod, copyFile, lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { runNativeAcceptance } from './release-acceptance-native.mjs';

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

const linux = {
    label: 'Linux',
    hostPlatform: 'linux',
    scratchPrefix: 'lawoss-native-acceptance-linux-',
    signatureMethod: 'appimage-elf-and-installed-tree',
    windowSourcePattern: /^window:(0x[0-9a-fA-F]+|\d+):/,
    screenshotFileOptions: { mode: 0o600 },
    verifyAsset: verifyLinuxInstallation,
    captureOwnedWindow,
    launch: {
        async assertExecutable(executable) {
            const info = await lstat(executable);
            if (!info.isFile() || info.isSymbolicLink())
                throw new Error('Linux acceptance requires the packaged legalwork executable');
        },
        inheritedEnv: ['PATH', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TERM', 'USER', 'LOGNAME', 'DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'HOME'],
        spawnOptions: {},
        mkdirOptions: { mode: 0o700 },
        profileLayout: root => ({
            dirs: [join(root, 'home'), join(root, 'config'), join(root, 'data'), join(root, 'state'), join(root, 'cache')],
            env: {
                HOME: join(root, 'home'),
                XDG_CONFIG_HOME: join(root, 'config'),
                XDG_DATA_HOME: join(root, 'data'),
                XDG_STATE_HOME: join(root, 'state'),
                XDG_CACHE_HOME: join(root, 'cache'),
            },
        }),
    },
};

/** Real Linux adapter. The shared launch and scenario loop live in release-acceptance-native.mjs. */
export const runLinuxAcceptance = options => runNativeAcceptance(linux, options);
