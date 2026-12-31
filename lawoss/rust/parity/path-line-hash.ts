/**
 * WP 1.3 parity (run under Node 24, whose node:path is the reference):
 * - `lineChanges` (packages/types/src/line-diff.ts) vs lawoss-core::line_diff
 * - `stripVerbatimPrefix`/`projectPathKey`/`pathKeyWithin` (apps/server/src/workspace-path-match.ts)
 *   and `path.posix.resolve`/`path.win32.resolve` vs lawoss-core::path_key
 * - SHA-256 hex (`hashFile`) vs lawoss-core::hash
 *   node lawoss/rust/parity/path-line-hash.ts <core-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";
import { lineChanges } from "../../../packages/types/src/line-diff.ts";
import { projectPathKey, pathKeyWithin } from "../../../apps/server/src/workspace-path-match.ts";
import { rnd, pick, corpus } from "./frontmatter-gen.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: path-line-hash.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 100_000);
const u = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const cwd = process.cwd();

const lineAtoms = ["a", "b", "c", "\n", "\r\n", "\r", "", " ", "x\n", "é", "\ud800"];
const text = () => { let s = ""; const n = Math.floor(rnd() * 12); for (let i = 0; i < n; i++) s += pick(lineAtoms); return s; };
const mutateLines = (s: string) => { const l = s.split("\n"); for (let k = Math.floor(rnd() * 3); k >= 0; k--) { const i = Math.floor(rnd() * (l.length + 1)); rnd() < 0.5 ? l.splice(i, 1) : l.splice(i, 0, pick(["new", "", "a", "b"])); } return l.join(rnd() < 0.2 ? "\r\n" : "\n"); };
const pathAtoms = ["\\", "/", "\\\\", "//", "?", "UNC", "unc", "C:", "c:", "z:", "1:", ".", "..", "a", "Server", "share", " ", "\t", "\\\\?\\", "//?/", "\\\\?\\UNC\\", "//?/UNC/", "\\\\.\\", "x.y", "...", "é", "ΣA", "İ", "Matters"];
const path = () => { let s = ""; const n = Math.floor(rnd() * 9); for (let i = 0; i < n; i++) s += pick(pathAtoms); return s; };

type Case = { op: string; [k: string]: unknown };
const cases: Case[] = []; const expected: string[] = [];
const big = (n: number) => Array.from({ length: n }, (_, i) => `l${i % 7 ? i : 0}\n`).join("");
for (const [b, a] of [[big(2100), big(2000).replace(/l/g, "m")], [big(1900), big(2000).replace(/l/g, "m")]]) {
  cases.push({ op: "lineChanges", before: u(b!), after: u(a!) }); expected.push(JSON.stringify(lineChanges(b!, a!)));
}
for (let i = 0; i < count; i++) {
  const r = rnd();
  if (r < 0.35) {
    const b = rnd() < 0.1 && corpus.length ? pick(corpus) : text();
    const a = rnd() < 0.5 ? mutateLines(b) : text();
    cases.push({ op: "lineChanges", before: u(b), after: u(a) }); expected.push(JSON.stringify(lineChanges(b, a)));
  } else if (r < 0.95) {
    const a = path(), b = rnd() < 0.3 ? a + pick(["/x", "\\x", "", "/"]) : path();
    for (const platform of ["win32", "posix"] as const) {
      const ka = projectPathKey(a, { platform }), kb = projectPathKey(b, { platform });
      cases.push({ op: "pathKey", a, b, cwd, platform });
      expected.push(JSON.stringify({ posix: posix.resolve(a, b), win32: win32.resolve(a, b), ka, kb, within: pathKeyWithin(ka, kb) }));
    }
  } else {
    const bytes = Array.from({ length: Math.floor(rnd() * 200) }, () => Math.floor(rnd() * 256));
    cases.push({ op: "sha256", bytes }); expected.push(JSON.stringify(createHash("sha256").update(Buffer.from(bytes)).digest("hex")));
  }
}
const run = spawnSync(binary, { input: cases.map(c => JSON.stringify(c)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => { const v = JSON.parse(l); if (v && typeof v === "object") delete v.strip; return JSON.stringify(v); });
let differences = 0; const kinds: Record<string, number> = {};
for (let i = 0; i < cases.length; i++) {
  kinds[cases[i]!.op] = (kinds[cases[i]!.op] ?? 0) + 1;
  if (actual[i] !== expected[i]) { if (++differences <= 8) console.error("DIFF", JSON.stringify({ ...cases[i], before: undefined, after: undefined }).slice(0, 300), "\n ts=  ", expected[i]!.slice(0, 400), "\n rust=", actual[i]!.slice(0, 400)); }
}
console.log(`cases=${cases.length} ${JSON.stringify(kinds)} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: lineChanges, path keys/resolve and SHA-256 identical.");
