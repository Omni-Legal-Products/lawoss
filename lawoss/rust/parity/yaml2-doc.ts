/**
 * WP 1.3 parity: yaml 2.8.2 `parseDocument(src, { keepSourceTokens: true })` vs
 * lawoss-core::yaml2::compose::parse_document. Compares error/warning codes and positions, the node
 * tree (values, scalar types, anchors, tags, ranges, comments, spaceBefore, srcToken type/indent)
 * and pair srcTokens. A thrown exception only has to be thrown on both sides; `%YAML 1.1`
 * documents are reported as unsupported by Rust.
 *   bun lawoss/rust/parity/yaml2-doc.ts <core-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { parseDocument, isAlias, isMap, isPair, isScalar, isSeq } from "../../../apps/server/node_modules/yaml/dist/index.js";
import { rnd, pick, corpus, mutate, doc } from "./frontmatter-gen.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: yaml2-doc.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 100_000);
const soupAtoms = [" ", "  ", "\t", "\n", "\r\n", "-", "- ", "? ", ": ", ":", ",", "[", "]", "{", "}", "#", " #c", "&a ", "*a", "!t ", "!!str ", "!!int ", "!!float ", "!!null ", "!!bool ", "!!binary ", "!!timestamp ", "!!set\n", "!!omap\n", "!!pairs\n", "!!map ", "!!seq ", "!!merge ", "!<x> ", "!e!x ", "%TAG !e! tag:e,2000:\n", "'", "\"", "\\\"", "\\x4", "\\u00e9", "\\U0001F600", "\\UFFFFFFFF", "\\q", "|", "|-\n", ">+\n", "|2\n", "%YAML 1.2\n", "%YAML 1.1\n", "%FOO\n", "---\n", "...\n", "--- ", "a", "key", "value", "x y", "\ufeff", "é", "😀", "0", "1.5", "0x1F", "0o7", ".inf", "~", "null", "true", "2001-12-14", "2001-12-14t21:59:43.10-05:00", "<<"];
function soup(): string { let s = ""; const n = Math.floor(rnd() * 40); for (let i = 0; i < n; i++) s += pick(soupAtoms); return s; }

const texts: string[] = [];
for (const t of corpus) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)^---/m.exec(t);
  if (m) texts.push(m[1]!);
  texts.push(t);
}
while (texts.length < count) {
  const r = rnd();
  texts.push(r < 0.4 ? doc() : r < 0.6 ? mutate(doc()) : soup());
}

const sv = (v: unknown): unknown => {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean" || typeof v === "string") return v;
  if (typeof v === "number") return `n(${Object.is(v, -0) ? "-0" : String(v)})`;
  if (v instanceof Uint8Array) return "o(Buffer)";
  if (v instanceof Date) return "o(Date)";
  if (typeof v === "symbol") return "o(Symbol)";
  return `?(${typeof v})`;
};
const plainCst = (x: unknown) => x === undefined ? null : JSON.parse(JSON.stringify(x));
function pairJ(p: any): unknown { return { key: nodeJ(p.key), value: p.value == null ? null : nodeJ(p.value), src: plainCst(p.srcToken) }; }
function nodeJ(n: any): unknown {
  const base: any = {};
  if (isScalar(n)) Object.assign(base, { k: "scalar", v: sv(n.value), t: n.type ?? null });
  else if (isMap(n)) Object.assign(base, { k: "map", flow: !!n.flow, items: n.items.map(pairJ) });
  else if (isSeq(n)) Object.assign(base, { k: "seq", flow: !!n.flow, items: n.items.map((x: any) => isPair(x) ? pairJ(x) : nodeJ(x)) });
  else if (isAlias(n)) Object.assign(base, { k: "alias", source: n.source });
  else return { k: "?" };
  return Object.assign(base, {
    anchor: n.anchor || (n.anchor === "" ? "" : null), tag: n.tag ?? null, range: n.range ?? [0, 0, 0],
    comment: n.comment || null, commentBefore: n.commentBefore || null, spaceBefore: !!n.spaceBefore,
    src: n.srcToken ? [n.srcToken.type, n.srcToken.indent ?? null] : null,
  });
}
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter(k => (v as Record<string, unknown>)[k] !== undefined).map(k => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return typeof v === "string" ? JSON.stringify(v.toWellFormed()) : JSON.stringify(v);
}
const expected = texts.map(t => {
  try {
    const d = parseDocument(t, { keepSourceTokens: true });
    if (d.directives?.yaml.explicit && d.directives.yaml.version === "1.1") return canon({ yaml11: true });
    return canon({
      errors: d.errors.map(e => [e.code, e.pos[0], e.pos[1]]),
      warnings: d.warnings.map(e => [e.code, e.pos[0], e.pos[1]]),
      contents: d.contents == null ? null : nodeJ(d.contents), range: d.range,
    });
  } catch { return canon({ thrown: true }); }
});
const run = spawnSync(binary, { input: texts.map(t => JSON.stringify({ op: "yaml2Doc", units: Array.from({ length: t.length }, (_, i) => t.charCodeAt(i)) })).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(`binary failed: ${run.stderr}`);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => { const v = JSON.parse(l); return canon(v.thrown !== undefined ? { thrown: true } : v); });
let differences = 0;
const kinds: Record<string, number> = {};
for (let i = 0; i < texts.length; i++) {
  const k = expected[i]!.startsWith('{"thrown"') ? "thrown" : expected[i]!.startsWith('{"yaml11"') ? "yaml11" : expected[i]!.includes('"errors":[]') ? "ok" : "errors";
  kinds[k] = (kinds[k] ?? 0) + 1;
  if (actual[i] !== expected[i]) {
    if (differences++ < 4) {
      let p = 0; while (actual[i]![p] === expected[i]![p]) p++;
      console.error("DIFF", JSON.stringify(texts[i]).slice(0, 300), "\n ts=  ", expected[i]!.slice(Math.max(0, p - 250), p + 250), "\n rust=", actual[i]!.slice(Math.max(0, p - 250), p + 250));
    }
  }
}
console.log(`cases=${texts.length} corpus=${corpus.length} ${JSON.stringify(kinds)} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: parseDocument errors and node tree identical to yaml 2.");
