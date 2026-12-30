/**
 * WP 1.3 parity: jsonc-parser@3.3.1 modify() + applyEdits() (write path of apps/server/src/jsonc.ts
 * and apps/desktop/electron/opencode-config-migration.mjs) vs lawoss-core::jsonc_edit.
 * Run under Node (V8 error messages): node lawoss/rust/parity/jsonc-edit.ts <core-jsonl> [cases]
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { modify, applyEdits, parse } = require("../../../apps/server/node_modules/jsonc-parser") as typeof import("jsonc-parser");

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: jsonc-edit.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 100_000);
let seed = 0xed17;
const rnd = () => { // mulberry32
  seed = (seed + 0x6d2b79f5) >>> 0; let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;

const keys = ["a", "b", "c", "model", "mcp", "0", "1", "__proto__", "lhůta", "😀", "x y", "q\"", ""];
const scalars = ["1", "-0", "1.5", "1e21", "1e-7", "true", "false", "null", "\"s\"", "\"ž\\n\"", "\"\\ud800\"", "\"😀\""];
function jsonValue(d: number): string {
  const r = rnd();
  if (d > 2 || r < 0.5) return pick(scalars);
  if (r < 0.7) return "[" + Array.from({ length: Math.floor(rnd() * 3) }, () => jsonValue(d + 1)).join(",") + "]";
  return "{" + Array.from({ length: Math.floor(rnd() * 3) }, () => `${JSON.stringify(pick(keys))}:${jsonValue(d + 1)}`).join(",") + "}";
}
const nl = () => pick(["\n", "\n", "\r\n", " ", ""]);
const ind = (n: number) => pick(["  ", "\t", "    ", ""]).repeat(n);
const cm = () => (rnd() < 0.8 ? "" : pick(["// c" + "\n", "/* c */ ", "/*\n*/"]));
function doc(d: number): string {
  const r = rnd();
  if (d > 3 || (d > 0 && r < 0.35) || (d === 0 && r < 0.03)) return pick(scalars);
  const n = Math.floor(rnd() * 4);
  if (r < 0.6) return "[" + Array.from({ length: n }, () => nl() + ind(d + 1) + cm() + doc(d + 1)).join(",") + (rnd() < 0.15 ? "," : "") + nl() + ind(d) + "]";
  return "{" + Array.from({ length: n }, () => `${nl()}${ind(d + 1)}${cm()}${JSON.stringify(pick(keys))}: ${doc(d + 1)}`).join(",") + (rnd() < 0.15 ? "," : "") + nl() + ind(d) + "}";
}
function mangle(s: string): string {
  const u = s.split("");
  const at = Math.floor(rnd() * (u.length + 1));
  const k = rnd();
  if (k < 0.4) u.splice(at, 0, pick(["{", "}", "[", "]", ",", ":", "\"", "/*", "x"]));
  else if (k < 0.7) u.splice(at, 1);
  else u.length = at;
  return u.join("");
}
const fmts = [
  { insertSpaces: true, tabSize: 2, eol: "\n" },
  { insertSpaces: true, tabSize: 2, eol: "\n" },
  { insertSpaces: false, tabSize: 4, eol: "\r\n" },
  { insertSpaces: true, tabSize: 0 },
  { insertSpaces: true, tabSize: 3, eol: "\n", insertFinalNewline: true },
  { insertSpaces: true, tabSize: 2, eol: "\n", keepLines: true },
  null,
];
type Seg = string | number;
function walk(v: unknown): Seg[] {
  const out: Seg[] = [];
  while (v !== null && typeof v === "object" && rnd() < 0.75) {
    if (Array.isArray(v)) {
      const i = rnd() < 0.8 && v.length ? Math.floor(rnd() * v.length) : pick([-1, v.length, v.length + 2]);
      out.push(i); v = v[i];
    } else {
      const ks = Object.keys(v);
      const k = rnd() < 0.8 && ks.length ? pick(ks) : pick(keys);
      out.push(k); v = (v as Record<string, unknown>)[k];
    }
  }
  if (!out.length || rnd() < 0.4) out.push(rnd() < 0.7 ? pick(keys) : pick([-1, 0, 1]));
  return out;
}
const cases: { text: string; path: Seg[]; value: string | null; formatting: object | null }[] = [
  { text: "", path: ["a"], value: null, formatting: fmts[0]! },
  { text: "", path: ["a"], value: "1", formatting: fmts[0]! },
  { text: "{}\n", path: ["a", "b", 0], value: "{\"x\":1}", formatting: fmts[0]! },
  { text: "[1,2]", path: [-1], value: null, formatting: null },
  { text: "[1,2,3]", path: [7], value: null, formatting: null },
  { text: "[1]", path: [-3], value: "1", formatting: null },
  { text: "\"s\"", path: ["a"], value: "1", formatting: null },
  { text: "{\"a\":[1]}", path: ["a", "k"], value: "1", formatting: null },
  { text: "{\"a\":{}}", path: ["a", 0], value: "1", formatting: null },
];
while (cases.length < count) {
  const base = cm() + doc(0) + nl();
  const text = rnd() < 0.2 ? mangle(base) : base;
  const path = rnd() < 0.6 ? walk(parse(text)) : Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => (rnd() < 0.7 ? pick(keys) : pick([-1, 0, 1, 2, 3, -2]))) as Seg[];
  cases.push({ text, path, value: rnd() < 0.2 ? null : jsonValue(0), formatting: pick(fmts) });
}
const units = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const expected = cases.map(c => {
  try {
    const value = c.value === null ? undefined : JSON.parse(c.value);
    const edits = modify(c.text, c.path, value, c.formatting ? { formattingOptions: c.formatting as never } : {});
    const result = applyEdits(c.text, edits);
    return { edits: edits.map(e => ({ offset: e.offset, length: e.length, content: units(e.content) })), result: units(result) };
  } catch (e) {
    return { thrown: (e as Error).message };
  }
});
const input = cases.map(c => JSON.stringify({ op: "jsoncModify", units: units(c.text), path: c.path.map(s => (typeof s === "string" ? units(s) : s)), value: c.value, formatting: c.formatting ? { ...c.formatting, eol: "eol" in c.formatting ? units((c.formatting as { eol: string }).eol) : undefined } : null })).join("\n") + "\n";
const run = spawnSync(binary, { input, maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(`binary failed: ${run.stderr}`);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => JSON.parse(l));
let differences = 0, thrown = 0;
for (let i = 0; i < cases.length; i++) {
  if ("thrown" in expected[i]!) thrown++;
  if (JSON.stringify(actual[i]) !== JSON.stringify(expected[i])) {
    if (differences++ < 5) console.error("DIFF", JSON.stringify(cases[i]), "\n ts=", JSON.stringify(expected[i]), "\n rust=", JSON.stringify(actual[i]));
  }
}
const hist: Record<string, number> = {}; for (const e of expected) if ("thrown" in e!) hist[(e as {thrown:string}).thrown] = (hist[(e as {thrown:string}).thrown] ?? 0) + 1; console.log(JSON.stringify(hist));
console.log(`cases=${cases.length} thrown=${thrown} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: jsonc modify()+applyEdits() edits, results and thrown messages identical to jsonc-parser 3.3.1.");
