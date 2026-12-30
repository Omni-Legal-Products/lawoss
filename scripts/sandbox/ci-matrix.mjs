import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const runtimes = [
  { os: 'macos-15', platform: 'darwin', arch: 'arm64', qemu: 'aarch64' },
  { os: 'macos-15-intel', platform: 'darwin', arch: 'x64', qemu: 'x86_64' },
  { os: 'windows-2022', platform: 'win32', arch: 'x64', qemu: 'x86_64',
    msystem: 'UCRT64', package: 'mingw-w64-ucrt-x86_64', prefix: 'ucrt64',
    qemuPackage: 'mingw-w64-ucrt-x86_64-qemu-11.1.2-1-any.pkg.tar.zst',
    qemuSha256: '55f87e3a1448f5cf1cd7d7b9f061846a13b9571eb9b1a1df51eab3d9a9d42429' },
  { os: 'windows-11-arm', platform: 'win32', arch: 'arm64', qemu: 'aarch64',
    msystem: 'CLANGARM64', package: 'mingw-w64-clang-aarch64', prefix: 'clangarm64',
    qemuPackage: 'mingw-w64-clang-aarch64-qemu-11.1.2-1-any.pkg.tar.zst',
    qemuSha256: '79820aea7c733223f8f077b072df22e3add4ee540db7d0ade8692313db1e0aa6' },
  { os: 'ubuntu-24.04', platform: 'linux', arch: 'x64', qemu: 'x86_64' },
  { os: 'ubuntu-24.04-arm', platform: 'linux', arch: 'arm64', qemu: 'aarch64' },
];

export function sandboxMatrices(targets = 'all') {
  const requested = targets === 'all' ? runtimes.map(({ platform, arch }) => `${platform}-${arch}`)
    : targets.split(',').map(target => target.trim());
  const selected = requested.map(target => {
    const runtime = runtimes.find(({ platform, arch }) => `${platform}-${arch}` === target);
    if (!runtime) throw new Error(`Unknown sandbox target: ${target}`);
    return runtime;
  });
  if (new Set(requested).size !== requested.length) throw new Error('Duplicate sandbox targets');
  // The Mac uses an immutable disk. Windows and Linux share the original
  // initramfs build, even when a release builds all three ARM64 hosts.
  const guests = new Map();
  // The isolated Mac operator matches the exact runtime job name.
  // Keep the variant on the Linux guest producer only.
  for (const { arch, platform } of selected) {
    const virtio = platform === 'darwin' && arch === 'arm64';
    const os = arch === 'arm64' ? 'ubuntu-24.04-arm' : 'ubuntu-24.04';
    guests.set(virtio ? 'arm64-mac' : arch, virtio ? { os, arch, virtio } : { os, arch });
  }
  return {
    guest: { include: [...guests.values()] },
    runtime: { include: selected },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const matrices = sandboxMatrices(process.env.SANDBOX_TARGETS);
  for (const [name, matrix] of Object.entries(matrices)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${JSON.stringify(matrix)}\n`);
  }
}
