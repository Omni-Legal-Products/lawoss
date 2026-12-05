// Local symbol projection for Bun v1.4.4 (38afee6), Windows x64 only.
// The ordinary release and profile PDB have this same CodeView GUID and age.
// The linker map in the official profile ZIP describes their identical .text.
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

const codeView = Buffer.from('5253445393f643721a21caa14c4c44205044422e01000000', 'hex');
const textRva = 0x1000;
const textSize = 0x543b83b;
const textRawSize = 0x543ba00;
const textHash = '14ee41e12c2b48469b2bddbccf89494b04f5e2c8fd1a1c7db36eb426eab3889d';
const mapSize = 92_667_757;
const mapHash = 'a6815b1daf60953159a94405a57b82bcd4c7d7b1bdba44497f08ca731786d72a';
const components = [
  ['mimalloc', /^obj\/vendor\/mimalloc\//],
  ['bmalloc', /\.lto\.bmalloc\.lib/],
  ['libuv', /^obj\/vendor\/libuv\/|\.lto\.libbun_libuv_sys-/],
  ['usockets', /^obj\/packages\/bun-usockets\//],
  ['sqlite', /^obj\/src\/jsc\/bindings\/sqlite\//],
  ['bun-watcher', /\.lto\.libbun_watcher-/],
  ['bun-spawn', /\.lto\.libbun_spawn_sys-/],
  ['bun-io', /\.lto\.libbun_io-/],
  ['bun-event-loop', /\.lto\.libbun_event_loop-/],
  ['bun-http', /\.lto\.libbun_http-/],
  ['bun-runtime', /\.lto\.libbun_runtime-/],
  ['bun-jsc-bindings', /^obj\/src\/jsc\/bindings\/|\.lto\.libbun_jsc-/],
  ['jsc-heap', /\.JavaScriptCore\.libUnifiedSource-heap-/],
  ['jsc-jit', /\.JavaScriptCore\.lib(?:UnifiedSource-(?:jit|dfg|ftl)-|DFG|FTL)/],
  ['javascriptcore', /\.JavaScriptCore\.lib/],
];

export function bunFrameComponent(value) {
  return components.some(([label]) => label === value) ? value : 'unknown';
}

async function readAt(file, start, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, start);
  if (bytesRead !== length) throw new Error('Incomplete PE data');
  return buffer;
}

async function verifiedImage(file) {
  if (!(await file.stat()).isFile()) return false;
  const header = await readAt(file, 0, 4096);
  if (header.toString('ascii', 0, 2) !== 'MZ') return false;
  const pe = header.readUInt32LE(60);
  const optional = pe + 24;
  if (optional + 168 > header.length || header.readUInt32LE(pe) !== 0x4550 || header.readUInt16LE(pe + 4) !== 0x8664 ||
      header.readUInt16LE(optional) !== 0x20b || header.readUInt32LE(optional + 108) < 7) return false;
  const count = header.readUInt16LE(pe + 6);
  const optionalSize = header.readUInt16LE(pe + 20);
  const sectionsAt = optional + optionalSize;
  if (optionalSize < 168 || count > 96 || sectionsAt + 40 * count > header.length) return false;
  const sections = [];
  for (let i = 0; i < count; i++) {
    const at = sectionsAt + i * 40;
    sections.push({ name: header.toString('latin1', at, at + 8), size: header.readUInt32LE(at + 8),
      rva: header.readUInt32LE(at + 12), rawSize: header.readUInt32LE(at + 16), raw: header.readUInt32LE(at + 20),
      flags: header.readUInt32LE(at + 36) });
  }
  const text = sections.find(s => s.name === '.text\0\0\0');
  if (!text || text.rva !== textRva || text.size !== textSize || text.rawSize !== textRawSize || !(text.flags & 0x20000000)) return false;
  function offsetOf(rva, length) {
    const section = sections.find(s => rva >= s.rva && rva + length <= s.rva + Math.min(s.size, s.rawSize));
    return section ? section.raw + rva - section.rva : -1;
  }
  // The target has a single IMAGE_DEBUG_DIRECTORY entry of type CodeView.
  const debugAt = offsetOf(header.readUInt32LE(optional + 160), 28);
  if (debugAt < 0 || header.readUInt32LE(optional + 164) !== 28) return false;
  const debug = await readAt(file, debugAt, 28);
  const length = debug.readUInt32LE(16);
  const recordAt = offsetOf(debug.readUInt32LE(20), length);
  if (debug.readUInt32LE(12) !== 2 || length < codeView.length || length > 1024 ||
      recordAt < 0 || recordAt !== debug.readUInt32LE(24) || !(await readAt(file, recordAt, codeView.length)).equals(codeView)) return false;
  const hash = createHash('sha256');
  for await (const chunk of file.createReadStream({start: text.raw, end: text.raw + text.rawSize - 1, autoClose: false})) hash.update(chunk);
  return hash.digest('hex') === textHash;
}

// A section contribution's half-open interval identifies its object file. Symbol
// alias rows have zero size; padding and unrelated contributions stay unknown.
export async function classifyLinkerContributions(chunks, frames, expectedSize, expectedHash) {
  const hash = createHash('sha256');
  const results = frames.map(({index}) => ({index, component: 'unknown'}));
  // Windows encodes the faulting PC at index zero, then raw return addresses.
  const positions = frames.map(({index, rva}, slot) => ({ slot, pc: index === 0 ? rva : rva - 1 }))
    .filter(({pc}) => pc >= textRva && pc < textRva + textSize).sort((a,b) => a.pc - b.pc);
  let next = 0, carry = '', bytes = 0;
  function readLine(line) {
    if (next === positions.length || !line.includes(':(.text')) return;
    const row = /^([\da-f]{8}) ([\da-f]{8}) +\d+ +(.+):\(\.text[^()\s]*\)\r?$/.exec(line);
    if (!row) return;
    const start = Number.parseInt(row[1], 16), end = start + Number.parseInt(row[2], 16);
    if (start >= end || start < textRva || end > textRva + textSize) return;
    while (next < positions.length && positions[next].pc < end) {
      const {slot, pc} = positions[next++];
      if (pc >= start) results[slot].component = components.find(([, pattern]) => pattern.test(row[3]))?.[0] ?? 'unknown';
    }
  }
  for await (const chunk of chunks) {
    bytes += chunk.length;
    if (bytes > expectedSize) return [];
    hash.update(chunk);
    const lines = (carry + chunk.toString('latin1')).split('\n');
    carry = lines.pop();
    if (carry.length > 8192) return []; // Longest line of the pinned map is 7672 bytes.
    for (const line of lines) {
      if (line.length > 8192) return [];
      readLine(line);
    }
  }
  if (carry) readLine(carry);
  return bytes === expectedSize && hash.digest('hex') === expectedHash ? results : [];
}

export async function classifyBunFrames({enginePath, mapPath, frames}) {
  if (!Array.isArray(frames) || !frames.length || frames.length > 20 || frames.some((frame, i) =>
    !Number.isInteger(frame?.index) || frame.index < 0 || frame.index > 19 || (i > 0 && frame.index <= frames[i-1].index) ||
    !Number.isInteger(frame.rva) || frame.rva < 0 || frame.rva > 0x7fffffff)) return [];
  let image, map;
  try {
    image = await open(enginePath, 'r');
    if (!(await verifiedImage(image))) return [];
    map = await open(mapPath, 'r');
    const stat = await map.stat();
    if (!stat.isFile() || stat.size !== mapSize) return [];
    const chunks = map.createReadStream({start: 0, end: mapSize - 1, autoClose: false});
    return await classifyLinkerContributions(chunks, frames, mapSize, mapHash);
  } catch {
    return [];
  } finally {
    await Promise.allSettled([image?.close(), map?.close()]);
  }
}
