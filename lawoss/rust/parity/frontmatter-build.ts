/**
 * WP 1.3 parity: apps/server/src/frontmatter.ts buildFrontmatter (yaml 2.8.2 stringify) vs
 * lawoss-core::yaml_stringify. Input = parseFrontmatter data of the repo/skill corpus and of the
 * frontmatter fuzz documents (shared object identity → anchors/aliases), spread with new string
 * fields like the server callers do ({...data, name, description}). Extra strings are random and
 * cover quoting, folding (lineWidth 80), block scalars, control characters and lone surrogates.
 *   TZ=UTC bun lawoss/rust/parity/frontmatter-build.ts <core-jsonl binary> [fuzz cases]
 */
import { spawnSync } from "node:child_process";
import { buildFrontmatter, parseFrontmatter } from "../../../apps/server/src/frontmatter.ts";
import { rnd, pick, corpus, wrap, mutate, doc } from "./frontmatter-gen.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: frontmatter-build.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 100_000);

const atoms = ["a", "word", "lhůta", "§ 204", " ", " ", "  ", "\n", "\n\n", "\t", ":", ": ", " #", "#", "-", "- ", "? ", "'", "\"", "\\", "[", "]", "{", "}", ",", "&", "*", "!", "|", ">", "%", "@", "`", "---", "...", "\u0001", "\u0007", "\u001b", "\u007f", "\u0085", "\u00a0", "\u2028", "\ud800", "😀", "true", "null", "~", "1", "0x1F", "1e3", ".5", "-.inf", "0o7", "", "x".repeat(30), "http://example.com/a:b", "\r"];
function str(): string {
  const r = rnd();
  if (r < 0.15) return pick(["", "true", "False", "NULL", "~", "12", "-3", "1.5", ".inf", ".NaN", "0x1f", "0o17", "1e5", "+1.5e-3", "2001-01-01", "---", "- x", "a: b", "#x"]);
  const n = Math.floor(rnd() * (r < 0.7 ? 12 : 60));
  let s = "";
  for (let i = 0; i < n; i++) s += rnd() < 0.5 ? pick(atoms) : pick(["Lorem", "ipsum", "dolor", "sit", "amet", "consectetur"]) + " ";
  return s;
}

const keys = ["name", "description", "model", "source", "x y", "", "tools"];
const texts: string[] = [...corpus];
while (texts.length < corpus.length + count) {
  const base = wrap(doc());
  texts.push(rnd() < 0.2 ? mutate(base) : base);
}
function cyclic(v: unknown, stack: unknown[] = []): boolean {
  if (!v || typeof v !== "object" || v instanceof Date || v instanceof Uint8Array) return false;
  if (stack.includes(v)) return true;
  return Object.values(v as object).some(x => cyclic(x, [...stack, v]));
}
// Shared references: YAML anchors reused under several keys and inside sequences.
for (let i = 0; i < Math.min(count / 10, 5000); i++) {
  const v = pick(["[a, b]", "{k: v, n: 1}", "2001-12-14", "!!binary aGVsbG8=", "[]", "{}", "[x, {y: z}]", "{deep: {er: [1, 2]}}"]);
  texts.push(`---\nfirst: &x ${v}\nlist:\n  - *x\n  - &y [*x, ${pick(["q", "*x", "'z'"])}]\nsecond: *x\nthird: *y\n---\nbody\n`);
}
const cases: { text: string; extra: [string, string][] }[] = [];
for (const text of texts) {
  const extra: [string, string][] = [];
  const n = Math.floor(rnd() * 3);
  for (let i = 0; i < n; i++) extra.push([pick(keys), str()]);
  cases.push({ text, extra });
}

const units = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const expected = cases.map(({ text, extra }) => {
  let data: unknown;
  try { data = parseFrontmatter(text).data; } catch { return { skip: true }; }
  if (!data || typeof data !== "object" || cyclic(data)) return { skip: true }; // Rust rejects cyclic aliases (documented)
  const spread: Record<string, unknown> = { ...(data as Record<string, unknown>) };
  for (const [k, v] of extra) spread[k] = v;
  try { return { out: units(buildFrontmatter(spread)) }; } catch (e) { return { thrown: (e as Error).message }; }
});
const run = spawnSync(binary, { input: cases.map(c => JSON.stringify({ op: "buildFrontmatter", units: units(c.text), extra: c.extra.map(([k, v]) => [k, units(v)]) })).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(`binary failed: ${run.stderr}`);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => JSON.parse(l));
let differences = 0, built = 0, aliased = 0;
const str16 = (u: number[]) => String.fromCharCode(...u);
for (let i = 0; i < cases.length; i++) {
  const e = expected[i]!;
  if ("out" in e) { built++; if (/&a\d/.test(str16(e.out))) aliased++; }
  if (JSON.stringify(actual[i]) !== JSON.stringify(e)) {
    if (differences++ < 6) console.error("DIFF", JSON.stringify(cases[i]).slice(0, 400), "\n ts=  ", JSON.stringify("out" in e ? str16(e.out) : e).slice(0, 900), "\n rust=", JSON.stringify(actual[i].out ? str16(actual[i].out) : actual[i]).slice(0, 900));
  }
}
console.log(`cases=${cases.length} corpus=${corpus.length} built=${built} withAnchors=${aliased} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: buildFrontmatter output identical to yaml 2 stringify.");
