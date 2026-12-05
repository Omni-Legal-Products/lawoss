import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bunFrameComponent, classifyBunFrames, classifyLinkerContributions } from './bun-symbols.mjs';

const map = Buffer.from([
  'Address  Size     Align Out     In      Symbol',
  '00001000 0543b83b  4096 .text',
  '00001000 00000010    16         obj/vendor/mimalloc/src/bun-profile.exe.lto.static.c.obj:(.text)',
  '00001000 00000000     0                 someSensitiveFunctionName',
  '00001010 00000008    16         obj/vendor/libuv/src/win/bun-profile.exe.lto.process-stdio.c.obj:(.text$abc)',
  '00001020 00000004    16         obj/vendor/not-for-report/a.obj:(.text)',
  '00001024 00000004    16         cache/webkit-example/lib/bun-profile.exe.lto.JavaScriptCore.libUnifiedSource-heap-8.cpp.obj:(.text)',
  '00001028 00000004    16         cache/webkit-example/lib/bun-profile.exe.lto.JavaScriptCore.libDFGSpeculativeJIT.cpp.obj:(.text)',
].join('\n'));
const digest = createHash('sha256').update(map).digest('hex');

test('range lookup distinguishes fault PC, return address, padding and unclassified contributions', async () => {
  const frames = [0x1010,0x1010,0x1011,0x1019,0x1021,0x1025,0x1029,0x8200000].map((rva,index) => ({rva,index}));
  // Includes a contribution split across chunks and the final row without a newline.
  const result = await classifyLinkerContributions([map.subarray(0, 100),map.subarray(100)], frames, map.length, digest);
  assert.deepEqual(result, ['libuv','mimalloc','libuv','unknown','unknown','jsc-heap','jsc-jit','unknown'].map((component,index) => ({index,component})));
  assert.deepEqual(await classifyLinkerContributions([map], [{rva:0x1010,index:4}], map.length, digest), [{index:4,component:'mimalloc'}]);
  assert.equal(bunFrameComponent('someSensitiveFunctionName'), 'unknown');
  assert.equal(bunFrameComponent({component:'libuv'}), 'unknown');
});

test('retracts all tentative matches on changed, truncated, oversized or malformed map bytes', async () => {
  const frames = [{rva:0x1001,index:0}];
  const changed = Buffer.from(map);
  changed[changed.length - 1] ^= 1;
  for (const data of [changed,map.subarray(0,-1),Buffer.concat([map, Buffer.from('\n')])]) {
    assert.deepEqual(await classifyLinkerContributions([data], frames, map.length, digest), []);
  }
  const long = Buffer.alloc(8193, 0x41);
  assert.deepEqual(await classifyLinkerContributions([long], frames, long.length, createHash('sha256').update(long).digest('hex')), []);
});

test('unverified PE identities, missing files and unbounded frame requests yield no labels', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bun-frame-test-'));
  try {
    const enginePath = join(root, 'engine.exe'), mapPath = join(root, 'map');
    const request = frames => classifyBunFrames({enginePath,mapPath,frames});
    assert.deepEqual(await request([{index:0,rva:0x1010}]), []);
    // Even an RSDS byte sequence in an ordinary file is not a PE debug-directory record.
    const image = Buffer.alloc(4096);
    Buffer.from('5253445393f643721a21caa14c4c44205044422e01000000','hex').copy(image, 300);
    await writeFile(enginePath, image);
    await writeFile(mapPath, map);
    assert.deepEqual(await request([{index:0,rva:0x1010}]), []);
    for (const frames of [null, [], Array.from({length:21},(_,index) => ({index,rva:0x1010})),
        [{index:0,rva:-1}], [{index:21,rva:0x1010}], [{index:0,rva:0x1010},{index:0,rva:0x1002}]]) {
      assert.deepEqual(await request(frames), []);
    }
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});
