/**
 * WP 1.3 parity: yaml 2.8.2 `new Parser().parse(src)` (lexer + CST) vs lawoss-core::yaml2::cst.
 * Inputs: frontmatter YAML of the corpus, whole corpus files, the frontmatter fuzz documents and
 * mutations, plus random character soup over YAML indicators.
 *   bun lawoss/rust/parity/yaml2-cst.ts <core-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { Parser } from "../../../apps/server/node_modules/yaml/dist/index.js";
import { rnd, pick, corpus, mutate, doc } from "./frontmatter-gen.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: yaml2-cst.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 100_000);
const soupAtoms = [" ", "  ", "\t", "\n", "\r\n", "\r", "-", "- ", "? ", ": ", ":", ",", "[", "]", "{", "}", "#", " #c", "&a ", "*a", "!t ", "!!str ", "!<x> ", "'", "\"", "\\\"", "|", "|-\n", ">+\n", "|2\n", "%YAML 1.2\n", "---\n", "...\n", "--- ", "a", "key", "value", "x y", "\ufeff", "\u00e9", "😀", "\ud800", "0", "1.5"];
function soup(): string { let s = ""; const n = Math.floor(rnd() * 40); for (let i = 0; i < n; i++) s += pick(soupAtoms); return s; }

const texts: string[] = [];
for (const t of corpus) {
  texts.push(t);
  const m = /^\uFEFF?---\r?\n([\s\S]*?)^---/m.exec(t);
  if (m) texts.push(m[1]!);
}
while (texts.length < count) {
  const r = rnd();
  texts.push(r < 0.4 ? doc() : r < 0.6 ? mutate(doc()) : soup());
}

const units = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter(k => (v as Record<string, unknown>)[k] !== undefined).map(k => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return typeof v === "string" ? JSON.stringify(v.toWellFormed()) : JSON.stringify(v);
}
const expected = texts.map(t => canon(JSON.parse(JSON.stringify(Array.from(new Parser().parse(t))))));
const run = spawnSync(binary, { input: texts.map(t => JSON.stringify({ op: "yaml2Cst", units: units(t) })).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(`binary failed: ${run.stderr}`);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => canon(JSON.parse(l)));
let differences = 0;
for (let i = 0; i < texts.length; i++) {
  if (actual[i] !== expected[i]) {
    if (differences++ < 4) {
      let p = 0; while (actual[i]![p] === expected[i]![p]) p++;
      console.error("DIFF", JSON.stringify(texts[i]).slice(0, 300), "\n ts=  ", expected[i]!.slice(Math.max(0, p - 200), p + 200), "\n rust=", actual[i]!.slice(Math.max(0, p - 200), p + 200));
    }
  }
}
console.log(`cases=${texts.length} corpus=${corpus.length} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: CST identical to yaml 2 Parser.");
