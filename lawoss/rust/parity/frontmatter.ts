/**
 * WP 1.3 parity: apps/server/src/frontmatter.ts parseFrontmatter (gray-matter 4.0.3 + js-yaml 3.15.2
 * safeLoad + sanitize retry) vs lawoss-core::frontmatter. Corpus = every *.md with frontmatter in
 * the repo and in the local skill folders, plus randomised YAML documents and mutations.
 * Run from the repo root with TZ=UTC (see yaml.rs on Date keys):
 *   TZ=UTC bun lawoss/rust/parity/frontmatter.ts <core-jsonl binary> [fuzz cases]
 */
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseFrontmatter } from "../../../apps/server/src/frontmatter.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: frontmatter.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 100_000);
let seed = 0xf7a3;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) >>> 0; let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;

// --- corpus
const roots = [".", join(homedir(), ".codex/skills"), join(homedir(), ".claude/skills"), join(homedir(), ".agents/skills")].filter(existsSync);
const corpus: string[] = [];
for (const root of roots) {
  const r = spawnSync("rg", ["--files", "-g", "*.md", "--no-ignore-vcs", "-g", "!**/node_modules/**", root], { maxBuffer: 1 << 28 });
  for (const f of r.stdout.toString().split("\n").filter(Boolean)) {
    try { const t = readFileSync(f, "utf8"); if (t.startsWith("---") || t.startsWith("\ufeff---")) corpus.push(t); } catch { /* unreadable */ }
  }
}

// --- generator
const plain = ["a", "x y", "Use when: drafting", "lhůta § 204", "😀", "true", "False", "NULL", "~", "null", "0x1F", "0b101", "0o17", "017", "09", "1_000", "+12", "-0", "190:20:30", "1.5", ".5", "1e3", "1.0e+3", "6.8523015e+5", "685.230_15e+03", "190:20:30.15", ".inf", "-.Inf", ".NaN", "2001-12-14", "2001-12-14t21:59:43.10-05:00", "2001-12-14 21:59:43.10 -5", "2002-12-14", "2001-1-2 3:04:05Z", "0099-01-01", "<<", "a#b", "a #c", "-x", "?x", ":x", "http://x.cz/a:b", "a: b", "%x", "@x", "`x`"];
const quoted = ["'it''s'", "\"a\\tb\\u00e9\\U0001F600\\x41\"", "\"\\N\\_\\L\\P\\e\\0\"", "\"bad \\q\"", "'multi\n  line'", "\"fold\n\n  x\"", "''", "\"\""];
const tags = ["", "", "", "!!str ", "!!int ", "!!float ", "!!bool ", "!!null ", "!!timestamp ", "!!binary ", "!!seq ", "!!map ", "!!set ", "!!omap ", "!!pairs ", "!local ", "!<tag:yaml.org,2002:str> ", "! ", "!!merge "];
const keys = ["name", "description", "model", "tools", "0", "10", "__proto__", "x y", "? complex", "<<", "'q'", "[a, b]", "{k: v}", "1.5", "true", "null", "2001-01-01", "lhůta"];
let anchorN = 0;
const anchors: string[] = [];
function scalar(): string {
  const r = rnd();
  if (r < 0.6) return pick(plain);
  if (r < 0.8) return pick(quoted);
  if (r < 0.9 && anchors.length) return "*" + pick(anchors);
  return pick(["|\n  lit\n  text\n", ">-\n  folded\n\n  more\n", "|+\n  keep\n\n", "|2\n   x\n", "!!binary |\n  R0lGODlhDAAMAIQAAP//9/X17unp5WZmZgAAAOfn515eXvPz7Y6OjuDg4J+fn5\n", "\"\\u12\"", "!!binary aGVsbG8="]);
}
function flow(d: number): string {
  if (d > 2 || rnd() < 0.5) return scalar().split("\n")[0]!;
  return rnd() < 0.5 ? "[" + Array.from({ length: Math.floor(rnd() * 4) }, () => flow(d + 1)).join(", ") + "]"
    : "{" + Array.from({ length: Math.floor(rnd() * 3) }, () => `${pick(keys)}: ${flow(d + 1)}`).join(", ") + "}";
}
function block(ind: string, d: number): string {
  const n = 1 + Math.floor(rnd() * 4);
  const seq = d > 0 && rnd() < 0.3;
  let out = "";
  for (let i = 0; i < n; i++) {
    const anchor = rnd() < 0.1 ? `&a${++anchorN} ` : "";
    if (anchor) anchors.push(`a${anchorN}`);
    const r = rnd();
    let value: string;
    if (d < 3 && r < 0.25) value = (anchor + pick(tags)).trimEnd() + "\n" + block(ind + pick(["  ", "    ", " "]), d + 1);
    else if (r < 0.45) value = " " + anchor + pick(tags) + flow(0) + "\n";
    else { const s = scalar(); value = " " + anchor + pick(tags) + (s.includes("\n") ? s.replace(/\n(?=.)/g, "\n" + ind) : s + "\n"); }
    if (r > 0.97) value = " *" + (anchors.length ? pick(anchors) : "nope") + "\n";
    out += seq ? `${ind}-${value}` : `${ind}${pick(keys)}:${value}`;
    if (rnd() < 0.08) out += pick([`${ind}# comment\n`, "\n", `${ind}<<: *${anchors.length ? pick(anchors) : "x"}\n`]);
  }
  return out;
}
function doc(): string {
  anchors.length = 0;
  const pre = pick(["", "", "", "%YAML 1.2\n---\n", "%TAG !e! tag:example.com,2000:\n---\n", "--- !!map\n", "%FOO bar\n---\n"]);
  let body = pre + block("", 0);
  if (rnd() < 0.05) body += pick(["---\nsecond: doc\n", "...\n", "--- \n"]);
  return body;
}
function wrap(yaml: string): string {
  const open = pick(["---\n", "---\n", "---\n", "---\r\n", "---yaml\n", "--- \n", "---json\n", "---js\n", "---coffee\n", "---YAML\n", "---toml\n", "----\n", "\ufeff---\n"]);
  let y = yaml;
  if (open.includes("json")) y = JSON.stringify({ a: [1, -0, 1e21, "ž"], b: null, "0": true }, null, pick([0, 2]));
  const close = pick(["\n---\n", "\n---\r\n", "\n---", "\n--- x\n", ""]);
  const body = pick(["", "Body\n", "# Title\n\nText with --- inside\n---\nmore\n", "\r\nCRLF body\r\n"]);
  let s = open + y.replace(/\n$/, "") + close + body;
  if (open === "---\r\n") s = s.replace(/\n/g, "\r\n").replace(/\r\r\n/g, "\r\n");
  return s;
}
function mutate(s: string): string {
  const u = s.split("");
  const ops = 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < ops; i++) {
    const at = Math.floor(rnd() * (u.length + 1)), k = rnd();
    if (k < 0.45) u.splice(at, 0, pick([":", " ", "\n", "\t", "-", "#", "'", "\"", "[", "{", "&", "*", "!", "|", ">", "%", "\\", "\u00a0", "\u2028", "\u0085", "\u0001"]));
    else if (k < 0.85) u.splice(at, 1);
    else u.length = at;
  }
  return u.join("");
}
const fixed = ["", "---", "---\n---", "---\n", "--- \n# only\n---\nb", "---\n#\n---\n", "---\n\u00a0\n---\n", "---\nfoo\n---\n", "---\nname: a: b\n---\n", "---\n-\n---\n", "---json\n{\"a\":1}\n---\n", "---\na: &x\n  foo\nb: *x\n---\n", "---\na: &x [*x]\n---\n", "---\n? [1, {a: b}]\n: v\n---\n", "---\n2001-01-01: d\n---\n"];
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
