// Bun 1.4.4's Windows x64 crash_handler::encode_trace_string (38afee6).
// The engine's compile.execArgv selects AutoCommand ("a"). Only its release
// segfault format is accepted. Only the main image's RVAs can reach the
// local resolver. No address or binary name appears in the public receipt.
// boot_standalone -> init(AutoCommand) -> Tag::char('a'). OpenIssue emits
// the bare trace, while the separate ViewTrace mode appends "/view".
const prefix = ' https://bun.report/1.4.4/wa138afee6';
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const windowsModules = new Set(['ntdll.dll','kernel32.dll','kernelbase.dll','ucrtbase.dll']);

function moduleCategory(name) {
  // @parcel/watcher-win32-x64@2.5.1's locked watcher.node has SHA-256
  // a8199cf7b6c5102267a5889f80321a4cc92e631d7504c474d32a35b4d440f315.
  // Bun's resolve_embedded_file_to_buf names it using user_unique_id (u32)
  // and Wyhash(seed=0) of those exact DLL bytes. Scratch filenames stay other.
  const parcel = /^\.bun-(0|[1-9]\d{0,9})-3cba9b8dc4fa4e45\.node$/.exec(name);
  if (parcel && Number(parcel[1]) <= 0xffffffff) return 'parcel-watcher';
  return windowsModules.has(name.toLowerCase()) ? 'windows' : 'other';
}

function parseSegfaultFrames(line, address) {
  if (!line.startsWith(prefix) || line.length > 2000) return null;
  let cursor = prefix.length;
  function readWord() {
    let value = 0;
    for (let group = 0; group < 7 && cursor < line.length; group++) {
      const digit = alphabet.indexOf(line[cursor++]);
      if (digit < 0 || (group === 6 && digit > 3)) return null;
      value += (digit & 31) * 2 ** (5 * group);
      if (digit < 32) {
        if (group > 0 && digit === 0) return null; // Noncanonical encoding.
        if (value === 1) return -0x80000000;
        return value % 2 ? -(value - 1) / 2 : value / 2;
      }
    }
    return null;
  }
  if (readWord() === null || readWord() === null) return null; // Feature words.
  const modules = [], mainFrames = [];
  while (cursor < line.length) {
    if (line[cursor] === '_') {
      cursor++;
      modules.push('unknown');
    } else {
      const word = readWord();
      if (word === null) return null;
      if (word === 0) break;
      if (word === 1) {
        const length = readWord();
        if (length === null || length < 1 || length > 255) return null;
        const name = line.slice(cursor, cursor + length);
        // The pinned Windows producer writes a basename, measured in UTF-8 bytes.
        if (name.length !== length || !/^[\x20-\x7e]+$/.test(name) || /[<>:"/\\|?*]/.test(name)) return null;
        cursor += length;
        if (readWord() === null) return null; // Image-relative frame offset.
        modules.push(moduleCategory(name));
      } else {
        mainFrames.push({index:modules.length,rva:word >>> 0});
        modules.push('runtime');
      }
    }
    if (modules.length > 20) return null; // Producer's addr_buf has 20 entries.
  }
  if (!modules.length || line[cursor++] !== '2') return null;
  const high = readWord(), low = readWord();
  if (high === null || low === null || cursor !== line.length) return null;
  if ((BigInt(high >>> 0) << 32n | BigInt(low >>> 0)) !== address) return null;
  return {modules,mainFrames};
}

// Exact contiguous lines emitted by the release crash handler into the managed
// child's stderr. Each parser belongs to one unexpected Windows exit (code 3).
const preamble = [
  'oh no: Bun has crashed. This indicates a bug in Bun, not your code.',
  '',
  "To send a redacted crash report to Bun's team,",
  'please file a GitHub issue using the link below:',
  '',
];

export function pinnedWindowsSegfault() {
  let stage = -1, thread = null, address = null, actionSeen = false;
  return line => {
    if (stage === -1) {
      const panic = /^panic\(([^()\x00-\x1f]{1,64})\): Segmentation fault at address 0x(0|[1-9A-F][0-9A-F]{0,15})$/.exec(line);
      if (!panic) return null;
      const numbered = /^thread ([1-9]\d{0,9})$/.exec(panic[1]);
      thread = 'other';
      if (panic[1] === 'main thread') thread = 'main';
      else if (numbered && Number(numbered[1]) <= 0xffffffff) thread = 'numbered';
      address = BigInt('0x'+panic[2]);
      actionSeen = false;
      stage = 0;
      return {status:'no-complete-trace'};
    } else if (stage === 0 && !actionSeen && (line === 'Crashed while resolving a module' ||
      /^Crashed while (?:parsing|visiting|printing|loading native module:) [^\x00-\x1f]+$/.test(line))) {
      actionSeen = true; // Optional producer context may contain a private path.
    } else if (stage < preamble.length && line === preamble[stage]) {
      stage++;
    } else {
      const atTrace = stage === preamble.length;
      stage = -1;
      const trace = atTrace ? parseSegfaultFrames(line, address) : null;
      address = null;
      if (trace) return {status:'captured',thread,...trace};
      if (atTrace && line.startsWith(prefix)) return {status:'invalid-trace'};
      // Only a documented release header at the pinned producer's literal
      // origin can distinguish a different build from a missing trace.
      const header = atTrace && /^ https:\/\/bun\.report\/(\d{1,3}\.\d{1,3}\.\d{1,3})\/([A-Za-z])([A-Za-z_])([12])([a-f0-9]{7})/.exec(line);
      if (header) {
        const [,version,platform,command,format,revision] = header;
        if (version !== '1.4.4' || platform !== 'w' || format !== '1' || revision !== '38afee6') return {status:'pin-mismatch'};
        if (command !== 'a') return {status:'invalid-trace'};
      }
    }
    return null;
  };
}
