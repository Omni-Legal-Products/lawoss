/** Shared generator and corpus for the frontmatter parity scripts (deterministic seed). */
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

let seed = 0xf7a3;
export const reseed = (s: number) => { seed = s >>> 0; };
export const rnd = () => {
  seed = (seed + 0x6d2b79f5) >>> 0; let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
export const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;

// --- corpus
const roots = [".", join(homedir(), ".codex/skills"), join(homedir(), ".claude/skills"), join(homedir(), ".agents/skills")].filter(existsSync);
export const corpus: string[] = [];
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
export function doc(): string {
  anchors.length = 0;
  const pre = pick(["", "", "", "%YAML 1.2\n---\n", "%TAG !e! tag:example.com,2000:\n---\n", "--- !!map\n", "%FOO bar\n---\n"]);
  let body = pre + block("", 0);
  if (rnd() < 0.05) body += pick(["---\nsecond: doc\n", "...\n", "--- \n"]);
  return body;
}
export function wrap(yaml: string): string {
  const open = pick(["---\n", "---\n", "---\n", "---\r\n", "---yaml\n", "--- \n", "---json\n", "---js\n", "---coffee\n", "---YAML\n", "---toml\n", "----\n", "\ufeff---\n"]);
  let y = yaml;
  if (open.includes("json")) y = JSON.stringify({ a: [1, -0, 1e21, "ž"], b: null, "0": true }, null, pick([0, 2]));
  const close = pick(["\n---\n", "\n---\r\n", "\n---", "\n--- x\n", ""]);
  const body = pick(["", "Body\n", "# Title\n\nText with --- inside\n---\nmore\n", "\r\nCRLF body\r\n"]);
  let s = open + y.replace(/\n$/, "") + close + body;
  if (open === "---\r\n") s = s.replace(/\n/g, "\r\n").replace(/\r\r\n/g, "\r\n");
  return s;
}
export function mutate(s: string): string {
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
