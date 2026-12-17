import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runLinuxAcceptance, verifyLinuxAppImageBytes } from './release-acceptance-linux.mjs';

test('Linux adapter refuses non-linux hosts without inventing PASS', async () => {
    if (process.platform === 'linux')
        return;
    await assert.rejects(runLinuxAcceptance({
        installedApp: 'legalwork',
        asset: 'lawoss-linux-x86_64-1.2.3.AppImage',
        evidence: { build: { platform: 'linux', arch: 'x64' } },
        profileKind: 'fresh',
        profileRoot: '/tmp/unused',
    }), /Linux target host is unavailable/i);
});

test('verifyLinuxAppImageBytes accepts ELF AppImage names and rejects others', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'linux-appimage-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const good = join(root, 'lawoss-linux-x86_64-1.2.3.AppImage');
    const arm = join(root, 'lawoss-linux-arm64-1.2.3.AppImage');
    const badName = join(root, 'lawoss-linux-x64-1.2.3.AppImage');
    const nonElf = join(root, 'lawoss-linux-x86_64-1.2.3.AppImage.nonelf');
    await writeFile(good, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
    await writeFile(arm, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
    await writeFile(badName, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
    await writeFile(join(root, 'not-an-appimage.bin'), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    // Wrong extension/name for the helper under test — write non-ELF into a correctly named path.
    const fake = join(root, 'lawoss-linux-x86_64-0.0.0.AppImage');
    await writeFile(fake, 'not elf');
    await assert.doesNotReject(() => verifyLinuxAppImageBytes(good));
    await assert.doesNotReject(() => verifyLinuxAppImageBytes(arm));
    await assert.rejects(() => verifyLinuxAppImageBytes(badName), /final AppImage/i);
    await assert.rejects(() => verifyLinuxAppImageBytes(fake), /ELF/i);
    await assert.rejects(() => verifyLinuxAppImageBytes(nonElf), /final AppImage/i);
});
