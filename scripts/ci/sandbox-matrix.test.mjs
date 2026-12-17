import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sandboxMatrices } from '../sandbox/ci-matrix.mjs';

test('CI and release defaults build every runtime and one guest per architecture', () => {
  const { guest, runtime } = sandboxMatrices();
  assert.deepEqual(runtime.include.map(({ platform, arch }) => `${platform}-${arch}`).sort(),
    ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
  assert.deepEqual(guest.include.map(({ arch }) => arch).sort(), ['arm64', 'x64']);
});

test('the isolated macOS build creates its venv with Homebrew Python', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/sandbox-runtime.yml', import.meta.url), 'utf8');
  const build = readFileSync(new URL('../sandbox/build-macos.sh', import.meta.url), 'utf8');
  assert.ok(workflow.includes("QEMU_BUILD_PYTHON: ${{ runner.environment == 'self-hosted' && '/opt/homebrew/bin/python3' || 'python3' }}"));
  assert.ok(build.includes('"${QEMU_BUILD_PYTHON:-python3}" -m venv "$work/sandbox-tools"'));
});

test('Windows alpha prepares both Windows targets without unrelated host builds', () => {
  const { guest, runtime } = sandboxMatrices('win32-x64,win32-arm64');
  assert.deepEqual(runtime.include.map(({ os, msystem, prefix }) => ({ os, msystem, prefix })), [
    { os: 'windows-2022', msystem: 'UCRT64', prefix: 'ucrt64' },
    { os: 'windows-11-arm', msystem: 'CLANGARM64', prefix: 'clangarm64' },
  ]);
  assert.deepEqual(guest.include, [{ os: 'ubuntu-24.04', arch: 'x64' }, { os: 'ubuntu-24.04-arm', arch: 'arm64' }]);
});

test('macOS alpha prepares only the ARM64 host and guest', () => {
  assert.deepEqual(sandboxMatrices('darwin-arm64'), {
    guest: { include: [{ os: 'ubuntu-24.04-arm', arch: 'arm64' }] },
    runtime: { include: [{ os: 'macos-15', platform: 'darwin', arch: 'arm64', qemu: 'aarch64' }] },
  });
});

test('invalid and duplicate targets fail before creating jobs or colliding artifacts', () => {
  for (const targets of ['', 'windows-x64', 'all,win32-x64', 'win32-x64,', 'win32-x64,win32-x64']) {
    assert.throws(() => sandboxMatrices(targets), /Unknown sandbox target|Duplicate sandbox targets/);
  }
});

test('Windows runtimes install the reviewed QEMU package by SHA-256, never the repository head', () => {
  const windows = sandboxMatrices('win32-x64,win32-arm64').runtime.include;
  for (const { package: prefix, qemuPackage, qemuSha256 } of windows) {
    assert.equal(qemuPackage, `${prefix}-qemu-11.1.2-1-any.pkg.tar.zst`);
    assert.match(qemuSha256, /^[0-9a-f]{64}$/);
  }
  const workflow = readFileSync(new URL('../../.github/workflows/sandbox-runtime.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(workflow, /pacman -S[^\n]*-qemu\b/);
  // Upstream v0.3.9 (#363): the workflow installs every QEMU package from the reviewed pin list.
  assert.match(workflow, /bash scripts\/sandbox\/install-windows-qemu\.sh \$\{\{ matrix\.prefix \}\}/);
  // LAWOSS: ARM64 must re-populate the keyring before -Syuu (setup-msys2#615) and keep pacman-contrib.
  assert.match(workflow, /pacman-key --populate msys2/);
  assert.match(workflow, /pacman-contrib/);
  assert.match(workflow, /update: \$\{\{ matrix\.arch != 'arm64' \}\}/);
  // First ARM64 -Syuu may kill the msys2 shell while upgrading pacman; soft-fail at Actions level.
  assert.match(workflow, /Upgrade MSYS2 packages first pass \(Windows ARM64\)[\s\S]*?continue-on-error: true/);
  const pins = readFileSync(new URL('../sandbox/qemu-windows.sha256', import.meta.url), 'utf8');
  for (const { qemuPackage, qemuSha256 } of windows) assert.ok(pins.includes(`${qemuSha256}  ${qemuPackage}`), qemuPackage);
});

test('Linux QEMU apt install retries update+install outside Acquire::Retries', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/sandbox-runtime.yml', import.meta.url), 'utf8');
  const linux = workflow.match(/name: Build QEMU \(Linux\)[\s\S]*?(?=\n {6}- name: |\n {4}- name: |$)/);
  assert.ok(linux, 'Build QEMU (Linux) step');
  assert.match(linux[0], /for attempt in 1 2 3;/);
  assert.match(linux[0], /Acquire::Retries=3/);
  assert.match(linux[0], /apt-get "\$\{APT_OPTS\[@\]\}" update/);
  assert.match(linux[0], /apt-get "\$\{APT_OPTS\[@\]\}" install -y ninja-build libglib2\.0-dev libpixman-1-dev libslirp-dev python3-venv/);
  assert.match(linux[0], /sleep \$\(\(attempt \* 5\)\)/);
  // Digest-verified QEMU source download stays outside the apt retry loop.
  assert.match(linux[0], /sha256sum -c -/);
  assert.ok(linux[0].indexOf('for attempt in 1 2 3;') < linux[0].indexOf('sha256sum -c -'));
});
