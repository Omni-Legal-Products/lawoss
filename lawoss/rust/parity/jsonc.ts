/**
 * WP 1.3 parity: jsonc-parser@3.3.1 parse()/printParseErrorCode (apps/server/src/jsonc.ts,
 * options { allowTrailingComma: true }) vs lawoss-core::jsonc.
 * Run from the repo root: bun lawoss/rust/parity/jsonc.ts <core-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { parse, printParseErrorCode } from "../../../apps/server/node_modules/jsonc-parser/lib/esm/main.js";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: jsonc.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 200_000);
let seed = 0x150c0de;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;

// Lossless mirror of JsValue::canonical (numbers as n(String(x)), -0 kept).
function canon(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") return `n(${Object.is(v, -0) ? "-0" : String(v)})`;
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  return `{${Object.keys(v as object).map(k => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`;
}

const keys = ["a", "b", "0", "1", "10", "01", "4294967294", "4294967295", "__proto__", "constructor", "length", "lhůta", "😀", "\\ud800", "\\u0041", "", "a\\nb"];
const scalars = ["1", "-1", "0", "-0", "01", "1.", "1.5", "1e5", "1E+5", "1e-7", "1e", "1e+", "-", "1e400", "-1e400", "123456789012345678901234", "0.1", "5e-324", "true", "false", "null", "tru", "nul", "NaN", "Infinity", "\"x\"", "\"\"", "\"\\\"\\\\\\/\\b\\f\\n\\r\\t\"", "\"\\u00e9\\uD83D\\uDE00\"", "\"\\uD800\"", "\"\\udfff x\"", "\"\\u12\"", "\"\\x\"", "\"tab\there\"", "\"a\u0001b\"", "\"ž😀\"", "\"unterminated", "'single'"];
const trivia = ["", "", " ", "\t", "\n", "\r\n", "\r", "// c\n", "/* c */", "/**/", "/* \r\n */", "\u00a0", "\ufeff"];
const t = () => (rnd() < 0.7 ? "" : pick(trivia));
function value(depth: number): string {
  const r = rnd();
  if (depth > 4 || r < 0.45) return pick(scalars);
  if (r < 0.7) {
    const n = Math.floor(rnd() * 4);
    return "[" + Array.from({ length: n }, () => t() + value(depth + 1) + t()).join(",") + (rnd() < 0.2 ? "," : "") + t() + "]";
  }
  const n = Math.floor(rnd() * 4);
  return "{" + Array.from({ length: n }, () => `${t()}"${pick(keys)}"${t()}:${t()}${value(depth + 1)}${t()}`).join(",") + (rnd() < 0.2 ? "," : "") + t() + "}";
}
const noise = ["{", "}", "[", "]", ",", ":", "\"", "/", "*", "/*", "//", "\\", "-", "x", "\n", "\r", "\u0000", "\ud800", "\udc00", "😀", " "];
function mutate(s: string): string {
  const units = s.split("");
  const ops = Math.floor(rnd() * 3);
  for (let i = 0; i < ops; i++) {
    const at = Math.floor(rnd() * (units.length + 1)), k = rnd();
    if (k < 0.4) units.splice(at, 0, pick(noise));
    else if (k < 0.7) units.splice(at, 1);
    else units.length = at; // truncate
  }
  return units.join("");
}
const fixed = ["", " ", "/*", "/* x", "//", "{", "[", "}", "]", ",", "1 2", "{}{}", "[1,]", "{\"a\":1,}", "[,]", "{,}", "{\"a\"}", "{\"a\":}", "{1:2}", "[1 2]", "\"\\", "-", "--1", "/*\r", "a/*", "{\"__proto__\":[1],\"x\":1}", "{\"__proto__\":1}", "[[[[[[[[[[1]]]]]]]]]]"];
const texts: string[] = [...fixed];
while (texts.length < count) {
  const base = t() + value(0) + t();
  texts.push(rnd() < 0.55 ? base : mutate(base));
}
const cases = texts.map(text => ({ op: "jsoncParse", units: Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)) }));
const expected = texts.map(text => {
  const errors: { error: number; offset: number; length: number }[] = [];
  const data = parse(text, errors, { allowTrailingComma: true });
  return { value: data === undefined ? null : canon(data), errors: errors.map(e => ({ code: printParseErrorCode(e.error), error: e.error, offset: e.offset, length: e.length })) };
});
const run = spawnSync(binary, { input: cases.map(c => JSON.stringify(c)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(`binary failed: ${run.stderr}`);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => JSON.parse(l));
let differences = 0, withErrors = 0;
for (let i = 0; i < texts.length; i++) {
  if (expected[i]!.errors.length) withErrors++;
  if (JSON.stringify(actual[i]) !== JSON.stringify(expected[i])) {
    if (differences++ < 5) console.error("DIFF", JSON.stringify(texts[i]), "ts=", JSON.stringify(expected[i]), "rust=", JSON.stringify(actual[i]));
  }
}
console.log(`cases=${texts.length} withErrors=${withErrors} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: jsonc parse() values, error codes, offsets and lengths identical to jsonc-parser 3.3.1.");
