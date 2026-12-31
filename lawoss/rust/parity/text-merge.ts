/**
 * WP 1.3 parity: apps/server/src/text-merge.ts (node-diff3) vs lawoss-core::text_merge.
 * Run from the repo root: bun lawoss/rust/parity/text-merge.ts <core-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { mergeText, mergeableText } from "../../../apps/server/src/text-merge.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: text-merge.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 200_000);
let seed = 0x5eed1234;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
const vocab = ["a", "b", "c", "lhůta", "§", "204", "Žalovaný", "x", "😀", "ab", "\u00a0", "\ufeff", "\u0085", "\u2028", "\r", "\t", " ", "  ", "\n", "\n\n"];
const word = () => pick(vocab);
const line = () => Array.from({ length: Math.floor(rnd() * 6) }, word).join(pick(["", " ", " "])) + (rnd() < 0.85 ? "\n" : "");
const text = () => Array.from({ length: Math.floor(rnd() * 8) }, line).join("");
function mutate(base: string): string {
  const parts = base.match(/\n|[^\S\n]+|\S+/g) ?? [];
  const ops = Math.floor(rnd() * 4);
  for (let i = 0; i < ops; i++) {
    const at = Math.floor(rnd() * (parts.length + 1)), kind = rnd();
    if (kind < 0.33) parts.splice(at, 0, word());
    else if (kind < 0.66) parts.splice(at, 1);
    else parts[at] = word();
  }
  return parts.join("");
}
const cases: unknown[] = [], expected: unknown[] = [];
for (let i = 0; i < count; i++) {
  const base = rnd() < 0.1 ? "" : text();
  const mine = rnd() < 0.15 ? base : mutate(base), theirs = rnd() < 0.15 ? base : rnd() < 0.1 ? mine : mutate(base);
  cases.push({ op: "mergeText", base, mine, theirs }); expected.push(mergeText(base, mine, theirs));
}
for (const path of ["a.md", "A.MD", "x.Markdown", "n.txt", "n.TXT", "n.txt.bak", "n.docx", ".md", "md", "a.mD", "ſ.md", "a.ṁd"]) {
  cases.push({ op: "mergeableText", path }); expected.push(mergeableText(path));
}
const run = spawnSync(binary, { input: cases.map(c => JSON.stringify(c)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(`binary failed: ${run.stderr}`);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => JSON.parse(l));
let differences = 0, conflicts = 0, merged = 0;
for (let i = 0; i < cases.length; i++) {
  if (JSON.stringify(actual[i]) !== JSON.stringify(expected[i])) { if (differences++ < 5) console.error("DIFF", JSON.stringify(cases[i]), "ts=", JSON.stringify(expected[i]), "rust=", JSON.stringify(actual[i])); }
  if ((cases[i] as { op: string }).op === "mergeText") expected[i] === null ? conflicts++ : merged++;
}
console.log(`cases=${cases.length} merged=${merged} conflicts=${conflicts} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: text merge (diff3 by lines, then words) identical to TypeScript/node-diff3.");
