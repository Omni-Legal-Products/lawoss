import { assertMacOSMinimum } from './macos-compatibility.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyProtectedEngineAssets } from './protected-engine-assets.mjs';
const directory = process.argv[2] ?? fileURLToPath(new URL('../../apps/server/resources/agent-sandbox/runtime/', import.meta.url));
const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
if (manifest.version !== 1 || !['aarch64', 'x86_64'].includes(manifest.architecture)) throw new Error('Invalid sandbox manifest');
const requiresDisk = process.platform === 'darwin' && manifest.architecture === 'aarch64';
if (requiresDisk !== !!manifest.files['rootfs.squashfs']) throw new Error('Sandbox system disk does not match the runtime target');
const extension = process.platform === 'win32' ? '.exe' : '';
for (const name of ['kernel', 'initrd.gz', `qemu-system-${manifest.architecture}${extension}`, ...(process.platform === 'win32' ? ['legalwork-host.exe'] : [])]) {
  if (!manifest.files[name]) throw new Error(`Missing sandbox resource: ${name}`);
}
for (const [name, expected] of Object.entries(manifest.files)) {
  if (!/^[a-zA-Z0-9_.+-]+$/.test(name)) throw new Error('Invalid sandbox resource name');
  if (process.platform === 'darwin' && (name.startsWith('qemu-system-') || name.endsWith('.dylib'))) {
    const file = join(directory, name);
    assertMacOSMinimum(execFileSync('otool', ['-l', file], { encoding: 'utf8' }), name,
      execFileSync('nm', ['-u', file], { encoding: 'utf8' }));
  }
  const actual = createHash('sha256').update(readFileSync(join(directory, name))).digest('hex');
  if (actual !== expected) throw new Error(`Sandbox resource checksum mismatch: ${name}`);
}
for (const name of ['protected-opencode', 'protected-opencode-manifest.json', 'protected-opencode-sbom.json', 'protected-opencode-guest-proof.json', 'protected-engine.mjs']) {
  if (!manifest.files[name]) throw new Error(`Missing protected engine resource: ${name}`);
}
await verifyProtectedEngineAssets(directory, { architecture: manifest.architecture === 'aarch64' ? 'arm64' : 'x64' });
console.log(`Verified bundled ${manifest.architecture} sandbox resources`);
