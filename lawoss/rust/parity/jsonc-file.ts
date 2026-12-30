/**
 * WP 1.3 parity: apps/server/src/jsonc.ts file helpers (readJsoncFile, updateJsoncTopLevel,
 * updateJsoncPath, writeJsoncFile) vs lawoss-core::jsonc_file. Each case runs on two fresh temp
 * files with the same initial bytes; results and resulting bytes must be identical.
 * Run from the repo root: bun lawoss/rust/parity/jsonc-file.ts <core-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJsoncFile, updateJsoncTopLevel, updateJsoncPath, writeJsoncFile } from "../../../apps/server/src/jsonc.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: jsonc-file.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 5_000);
let seed = 0xf11e;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) >>> 0; let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
const keys = ["model", "mcp", "plugin", "$schema", "0", "2", "10", "__proto__", "lhůta", "😀", ""];
const scalars = ["1", "-0", "1e21", "true", "null", "\"s\"", "\"ž\\n\"", "\"\\ud800\"", "[]", "{}"];
function jv(d: number): string {
  const r = rnd();
  if (d > 2 || r < 0.5) return pick(scalars);
  if (r < 0.7) return "[" + Array.from({ length: Math.floor(rnd() * 3) }, () => jv(d + 1)).join(",") + "]";
  return "{" + Array.from({ length: Math.floor(rnd() * 3) }, () => `${JSON.stringify(pick(keys))}:${jv(d + 1)}`).join(",") + "}";
}
const initial = (): Buffer | null => {
  const r = rnd();
  if (r < 0.15) return null;
  if (r < 0.25) return Buffer.from(pick(["", "{", "{\"a\":}", "// only\n", "{\"a\":1}{}", "[1,]"]));
  if (r < 0.3) return Buffer.concat([Buffer.from("{\"a\":\""), Buffer.from([0xff, 0xc3]), Buffer.from("\"}")]);
  let text = pick(["{}\n", "{\n  // c\n  \"model\": \"x\",\n}\n", "{\r\n  \"mcp\": {\"a\": 1}\r\n}", "\ufeff{\"a\":1}", "{\"plugin\": [1, 2]}"]);
  if (rnd() < 0.5) text = JSON.stringify(JSON.parse(jv(0).startsWith("{") ? jv(0) : "{}"), null, pick([0, 2, "\t"])) as string;
  return Buffer.from(text);
};

const dir = mkdtempSync(join(tmpdir(), "jsonc-file-parity-"));
type Case = Record<string, unknown> & { kind: string };
const cases: { c: Case; init: Buffer | null }[] = [];
for (let i = 0; i < count; i++) {
  const kind = pick(["read", "read", "updateTop", "updateTop", "updatePath", "write"]);
  const c: Case = { kind };
  if (kind === "read") c.allowInvalid = rnd() < 0.5;
  if (kind === "updateTop") c.updates = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => [pick(keys), rnd() < 0.2 ? null : jv(0)]);
  if (kind === "updatePath") { c.jsonPath = Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => pick(keys)); c.value = rnd() < 0.15 ? null : jv(0); }
  if (kind === "write") c.value = jv(0);
  cases.push({ c, init: initial() });
}
const prep = (tag: string, i: number, init: Buffer | null) => {
  const p = join(dir, `${tag}-${i}`, "sub", "f.jsonc");
  if (init) { spawnSync("mkdir", ["-p", join(dir, `${tag}-${i}`, "sub")]); writeFileSync(p, init); }
  return p;
};
const units = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
function canon(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") return `n(${Object.is(v, -0) ? "-0" : String(v)})`;
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  return `{${Object.keys(v as object).map(k => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`;
}
const NONE = Symbol("fallback");
const expected: unknown[] = [];
for (let i = 0; i < cases.length; i++) {
  const { c, init } = cases[i]!;
  const p = prep("ts", i, init);
  try {
    if (c.kind === "read") {
      const r = await readJsoncFile<unknown>(p, NONE, { allowInvalid: c.allowInvalid as boolean });
      expected.push({ data: r.data === NONE || r.data === undefined ? null : canon(r.data), raw: r.raw, invalid: r.invalid === true });
      continue;
    }
    if (c.kind === "updateTop") await updateJsoncTopLevel(p, Object.fromEntries((c.updates as [string, string | null][]).map(([k, v]) => [k, v === null ? undefined : JSON.parse(v)])));
    if (c.kind === "updatePath") await updateJsoncPath(p, c.jsonPath as string[], c.value === null ? undefined : JSON.parse(c.value as string));
    if (c.kind === "write") await writeJsoncFile(p, JSON.parse(c.value as string));
    expected.push({ ok: true });
  } catch (e) {
    const err = e as { status?: number; code?: string; details?: unknown; message: string };
    expected.push(err.status === 422 ? { status: 422, code: err.code, details: err.details } : { thrown: err.message });
  }
}
const input = cases.map(({ c, init }, i) => JSON.stringify({
  op: "jsoncFile", ...c, path: prep("rs", i, init),
  updates: c.updates ? (c.updates as [string, string | null][]).map(([k, v]) => [units(k), v]) : undefined,
  jsonPath: c.jsonPath ? (c.jsonPath as string[]).map(units) : undefined,
})).join("\n") + "\n";
const run = spawnSync(binary, { input, maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(`binary failed: ${run.stderr}`);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => JSON.parse(l));
let differences = 0;
const bytes = (tag: string, i: number) => { const p = join(dir, `${tag}-${i}`, "sub", "f.jsonc"); return existsSync(p) ? readFileSync(p).toString("hex") : null; };
for (let i = 0; i < cases.length; i++) {
  const a = JSON.stringify(actual[i]), e = JSON.stringify(expected[i]);
  const fa = bytes("rs", i), fe = bytes("ts", i);
  if (a !== e || fa !== fe) {
    if (differences++ < 5) console.error("DIFF", JSON.stringify(cases[i]!.c), cases[i]!.init?.toString("hex"), "\n ts=", e, fe, "\n rust=", a, fa);
  }
}
rmSync(dir, { recursive: true, force: true });
const kinds = expected.reduce<Record<string, number>>((m, e) => { const k = Object.keys(e as object)[0]!; m[k] = (m[k] ?? 0) + 1; return m; }, {});
console.log(`cases=${cases.length} ${JSON.stringify(kinds)} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: jsonc file helpers return the same results and write identical bytes.");
