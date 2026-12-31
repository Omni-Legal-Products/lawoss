/**
 * WP 2.2 parity, writes: one scripted session runs through TypeScript on tree A and through Rust
 * `store-jsonl` on tree B (in lockstep); afterwards both trees must be byte-identical
 * (paths, types, contents, permission bits, link targets). Run from the repo root:
 *   bun lawoss/rust/parity/store-write.ts lawoss/rust/target/release/store-jsonl [ops]
 * TS reference for the two route protocols mirrors routes/files.ts (file-session write and
 * POST /files/raw) using the real helpers; writeConditionalText is called directly.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { withFileWriteLock } from "../../../apps/server/src/file-write-lock.js";
import { statWithAdvancedMtime } from "../../../apps/server/src/lawoss/advance-mtime.js";
import { atomicWrite } from "../../../apps/server/src/lawoss/atomic-write.js";
import { writeConditionalText } from "../../../apps/server/src/lawoss/conditional-text-write.js";
import { recheckWorkspaceFilePath, resolveWorkspaceFilePath } from "../../../apps/server/src/lawoss/filesystem-boundary.js";

const [bin, countArg] = process.argv.slice(2);
const count = Number(countArg ?? 3000);
let seed = 0x51ab3e7;
const rnd = (n: number) => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed % n; };
const pick = <T>(a: readonly T[]) => a[rnd(a.length)]!;
const revision = (i: { mtimeMs: number; size: number }) => `${Math.floor(i.mtimeMs)}:${i.size}`;

const base = realpathSync(mkdtempSync(join(tmpdir(), "lawoss-store-write-")));
const outside = join(base, "outside"); mkdirSync(outside); writeFileSync(join(outside, "secret.txt"), "s");
function makeTree(name: string): string {
  const root = join(base, name);
  for (const d of ["spis/podani", "spis/prilohy", ".opencode/legalwork/inbox", "dir-target"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "spis/zaloba.md"), "# Žaloba\n"); writeFileSync(join(root, "okf.config"), "a=1\n");
  writeFileSync(join(root, "spis/shared.md"), "shared"); chmodSync(join(root, "spis/shared.md"), 0o640);
  symlinkSync(join(root, "spis"), join(root, "link-in")); symlinkSync(outside, join(root, "link-out"));
  symlinkSync(join(root, "spis/zaloba.md"), join(root, "zaloba-alias.md"));
  return root;
}
const A = makeTree("ts"), B = makeTree("rust");

const files = ["spis/zaloba.md", "spis/new.md", "spis/podani/1.md", "spis/prilohy/a.txt", "nove/hluboko/x.md", "okf.config", "spis/shared.md", "link-in/via-link.md", "link-out/secret.txt", "zaloba-alias.md", "dir-target", "spis/../spis/norm.md", "../escape.md", ".opencode/legalwork/inbox/m.eml", "spis/zaloba.md/child"];
const texts = ["", "a", "Příliš žluťoučký kůň\n", "x".repeat(5000), "\u{1F4C4} spis", "a=2\n"];
function script(root: string): Record<string, unknown>[] {
  const ops: Record<string, unknown>[] = [];
  for (let i = 0; i < count; i++) {
    const r = rnd(3), child = pick(files), content = pick(texts), force = rnd(6) === 0;
    if (r === 0) ops.push({ op: "sessionWrite", root, child, content, force, ifMatch: pick(["$current", "$current", "", "1:1"]) });
    else if (r === 1) ops.push({ op: "contentWrite", root, child, content, force, createOnly: rnd(5) === 0, baseUpdatedAt: pick(["$current", "$current", null, 12345]) });
    else ops.push({ op: "conditionalText", root, child, content, expected: pick(["$current", "$current", "$undefined", "$null", "stale"]) });
  }
  return ops;
}

const errOf = (e: unknown) => { const x = e as { status?: number; code?: string }; return { err: typeof x.status === "number" ? { status: x.status, code: x.code } : { io: x.code } }; };
async function tsOp(c: Record<string, unknown>): Promise<unknown> {
  const root = c.root as string, child = c.child as string, bytes = Buffer.from(c.content as string);
  try {
    if (c.op === "conditionalText") {
      const requested = `${root}/${child}`;
      const current = await resolveWorkspaceFilePath(root, requested).then(p => readFileSync(p, "utf8")).catch(() => null);
      const expected = c.expected === "$undefined" ? undefined : c.expected === "$null" ? null : c.expected === "$current" ? current : c.expected as string;
      await writeConditionalText(root, requested, c.content as string, expected);
      return { ok: null };
    }
    const absPath = await resolveWorkspaceFilePath(root, child);
    const current = existsSync(absPath) ? await stat(absPath) : null;
    const save = async (before: number | null) => {
      await mkdir(dirname(absPath), { recursive: true });
      await atomicWrite(absPath, file => file.writeFile(bytes));
      const after = await statWithAdvancedMtime(absPath, before);
      const actual = await stat(absPath);
      if (after.mtimeMs !== actual.mtimeMs || revision(actual) !== revision(after)
          || (before !== null && Math.floor(after.mtimeMs) <= Math.floor(before))) {
        throw new Error("Write returned a stale revision or timestamp");
      }
      return { ok: { written: after.size } };
    };
    if (c.op === "sessionWrite") {
      const ifMatch = c.ifMatch === "$current" ? (current ? revision(current) : null) : (c.ifMatch as string) || null;
      return await withFileWriteLock(absPath, async () => {
        await recheckWorkspaceFilePath(root, child, absPath);
        const before = existsSync(absPath) ? await stat(absPath) : null;
        const currentRevision = before ? revision(before) : null;
        if (!c.force && ifMatch && currentRevision !== ifMatch) return { ok: { conflict: currentRevision !== null } };
        return save(before?.mtimeMs ?? null);
      });
    }
    const baseUpdatedAt = c.baseUpdatedAt === "$current" ? (current ? current.mtimeMs : null) : c.baseUpdatedAt as number | null;
    return await withFileWriteLock(absPath, async () => {
      await recheckWorkspaceFilePath(root, child, absPath);
      const before = existsSync(absPath) ? await stat(absPath) : null;
      if (before && !before.isFile()) throw Object.assign(new Error(), { status: 400, code: "invalid_path" });
      if (c.createOnly === true && before) throw Object.assign(new Error(), { status: 409, code: "file_exists" });
      const beforeUpdatedAt = before ? before.mtimeMs : null;
      if (!c.force && beforeUpdatedAt !== null && baseUpdatedAt !== null && beforeUpdatedAt !== baseUpdatedAt) throw Object.assign(new Error(), { status: 409, code: "conflict" });
      return save(beforeUpdatedAt);
    });
  } catch (e) { return errOf(e); }
}

const proc = Bun.spawn([bin!], { stdin: "pipe", stdout: "pipe" });
const reader = proc.stdout.getReader(); let buffered = "";
async function rustOp(c: Record<string, unknown>): Promise<unknown> {
  proc.stdin.write(JSON.stringify({ ...c, flush: true }) + "\n"); await proc.stdin.flush();
  for (;;) {
    const nl = buffered.indexOf("\n");
    if (nl >= 0) { const line = buffered.slice(0, nl); buffered = buffered.slice(nl + 1); return JSON.parse(line); }
    const { value, done } = await reader.read(); if (done) throw new Error("rust exited");
    buffered += new TextDecoder().decode(value);
  }
}

function snapshot(root: string, tsLeftovers: string[]) {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name), rel = relative(root, p), info = lstatSync(p);
      if (/\.tmp-/.test(name)) { tsLeftovers.push(rel); continue; }
      if (info.isSymbolicLink()) out.push(`L ${rel} -> ${relative(root, readlinkSync(p))}`);
      else if (info.isDirectory()) { out.push(`D ${rel} ${(info.mode & 0o777).toString(8)}`); walk(p); }
      else out.push(`F ${rel} ${(info.mode & 0o777).toString(8)} ${readFileSync(p).toString("base64")}`);
    }
  };
  walk(root); return out;
}

const opsA = script(A); seed = 0x51ab3e7; const opsB = script(B);
let diffs = 0; const tally: Record<string, number> = {};
const canon = (v: unknown) => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
for (let i = 0; i < opsA.length; i++) {
  const ts = canon(await tsOp(opsA[i]!)), rust = canon(await rustOp(opsB[i]!));
  const key = `${opsA[i]!.op}:${ts.replace(/[^a-z_A-Z:]/g, "").slice(0, 40)}`; tally[key] = (tally[key] ?? 0) + 1;
  if (ts !== rust && diffs++ < 10) console.error(JSON.stringify(opsA[i]), "\n  ts  ", ts, "\n  rust", rust);
}
proc.stdin.end();
const leftA: string[] = [], leftB: string[] = [];
const snapA = snapshot(A, leftA), snapB = snapshot(B, leftB);
const treeEqual = JSON.stringify(snapA) === JSON.stringify(snapB);
if (!treeEqual) { diffs++; const sa = new Set(snapA), sb = new Set(snapB); console.error("tree differs:", snapA.filter(x => !sb.has(x)).slice(0, 5).map(x => x.slice(0, 120)), snapB.filter(x => !sa.has(x)).slice(0, 5).map(x => x.slice(0, 120))); }
rmSync(base, { recursive: true, force: true });
console.log(`ops=${opsA.length} entries=${snapA.length} tmp-leftovers ts=${leftA.length} rust=${leftB.length}`);
console.log(JSON.stringify(tally));
if (leftA.length || leftB.length) { console.error("Temporary files left behind", { ts: leftA, rust: leftB }); process.exit(1); }
if (diffs) { console.error(`STORE WRITE PARITY FAILED: ${diffs} differences`); process.exit(1); }
console.log("STORE WRITE PARITY OK: outcomes identical and both trees byte-identical after the session.");
