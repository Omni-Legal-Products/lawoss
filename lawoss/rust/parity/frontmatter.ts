/**
 * WP 1.3 parity: apps/server/src/frontmatter.ts parseFrontmatter (gray-matter 4.0.3 + js-yaml 3.15.2
 * safeLoad + sanitize retry) vs lawoss-core::frontmatter. Corpus = every *.md with frontmatter in
 * the repo and in the local skill folders, plus randomised YAML documents and mutations.
 * Run from the repo root with TZ=UTC (see yaml.rs on Date keys):
 *   TZ=UTC bun lawoss/rust/parity/frontmatter.ts <core-jsonl binary> [fuzz cases]
 */
import { spawnSync } from "node:child_process";
import { parseFrontmatter } from "../../../apps/server/src/frontmatter.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: frontmatter.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 100_000);
import { rnd, pick, corpus, wrap, mutate, doc } from "./frontmatter-gen.ts";
const fixed = ["", "---", "---\n---", "---\n", "--- \n# only\n---\nb", "---\n#\n---\n", "---\n\u00a0\n---\n", "---\nfoo\n---\n", "---\nname: a: b\n---\n", "---\n-\n---\n", "---json\n{\"a\":1}\n---\n", "---\na: &x\n  foo\nb: *x\n---\n", "---\na: &x [*x]\n---\n", "---\n? [1, {a: b}]\n: v\n---\n", "---\n2001-01-01: d\n---\n", "---\na: !!null\n 1_000\n---\n"];
const texts = [...fixed, ...corpus];
while (texts.length < corpus.length + fixed.length + count) {
  const base = wrap(doc());
  texts.push(rnd() < 0.5 ? base : mutate(base));
}

// --- compare
const units = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
function canon(v: unknown, stack: unknown[] = []): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") return `n(${Object.is(v, -0) ? "-0" : String(v)})`;
  if (typeof v === "string") return JSON.stringify(v);
  if (v instanceof Date) return `d(${isNaN(v.getTime()) ? "NaN" : v.toISOString()})`;
  if (v instanceof Uint8Array) return `b(${Buffer.from(v).toString("hex")})`;
  if (stack.includes(v)) throw new Error("cyclic");
  const next = [...stack, v];
  if (Array.isArray(v)) return `[${v.map(x => canon(x, next)).join(",")}]`;
  return `{${Object.keys(v as object).map(k => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k], next)}`).join(",")}}`;
}
const expected = texts.map(t => {
  try {
    const r = parseFrontmatter(t);
    try { return { data: canon(r.data), body: units(r.body) }; } catch { return { other: "Limit(\"cyclic aliases\")" }; }
  } catch (e) {
    const err = e as { name?: string; code?: string; message: string };
    if (err.name === "YAMLException") return { yaml: err.message.toWellFormed() }; // Rust messages are String (lone surrogates → U+FFFD)
    if (err.code === "invalid_frontmatter") return { api: err.code };
    if (e instanceof SyntaxError) return { json: true };
    return { thrown: err.message };
  }
});
const run = spawnSync(binary, { input: texts.map(t => JSON.stringify({ op: "frontmatter", units: units(t) })).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(`binary failed: ${run.stderr}`);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => JSON.parse(l));
let differences = 0;
const kinds: Record<string, number> = {};
for (let i = 0; i < texts.length; i++) {
  const k = Object.keys(expected[i]!)[0]!; kinds[k] = (kinds[k] ?? 0) + 1;
  if (JSON.stringify(actual[i]) !== JSON.stringify(expected[i])) {
    if (differences++ < 6) console.error("DIFF", i < fixed.length + corpus.length ? "(corpus)" : "", JSON.stringify(texts[i]).slice(0, 600), "\n ts=  ", JSON.stringify(expected[i]).slice(0, 600), "\n rust=", JSON.stringify(actual[i]).slice(0, 600));
  }
}
console.log(`cases=${texts.length} corpus=${corpus.length} ${JSON.stringify(kinds)} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: parseFrontmatter data, body and error messages identical to gray-matter + js-yaml.");
