import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runWindowsAcceptance } from './release-acceptance-windows.mjs';

test('Windows adapter refuses non-win32 hosts without inventing PASS', async () => {
    await assert.rejects(runWindowsAcceptance({
        installedApp: 'LAWOSS.exe',
        asset: 'lawoss-win-x64-1.2.3.exe',
        evidence: { build: { platform: 'win32', arch: 'x64' } },
        profileKind: 'fresh',
        profileRoot: '/tmp/unused',
    }), /Windows target host is unavailable/i);
});
