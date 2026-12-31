/**
 * WP 1.3 parity: apps/server/src/wiki/properties.ts `patchWikiProperties` vs
 * lawoss-core::wiki_properties. Compares the patched text, or the ApiError status/code/message;
 * any other exception only has to be "internal" on both sides. `%YAML 1.1` pages are skipped
 * (Rust reports wiki_property_requires_source, a documented deviation).
 *   bun lawoss/rust/parity/wiki-properties.ts <core-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { patchWikiProperties } from "../../../apps/server/src/wiki/properties.ts";
import { ApiError } from "../../../apps/server/src/errors.ts";
import { rnd, pick, corpus, wrap, mutate, doc } from "./frontmatter-gen.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: wiki-properties.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 50_000);
const keys = ["title", "tags", "status", "date", "a", "b", "x y", "Název", "aliases", "", " ", "__proto__", "constructor", "<<", "k\u0001", "#c", "- d", "key: v", "'q'", "\"dq\"", "😀"];
const scalars: unknown[] = ["", "text", "multi\nline", " lead", "#hash", "a: b", "- x", "null", "true", "123", 0, -0, 1.5, 1e21, -7, true, false, null, "é", "😀", "'", "\"", "\\"];
const value = () => rnd() < 0.3 ? Array.from({ length: Math.floor(rnd() * 4) }, () => pick(scalars)) : rnd() < 0.03 ? { o: 1 } : pick(scalars);
const docKeys = (t: string) => [...t.matchAll(/^([A-Za-z_][\w ]*):/gm)].map(m => m[1]!);
function patchText(t: string): string {
  if (rnd() < 0.03) return pick(["null", "[]", "{\"x\":1}", "{\"set\":[]}", "{\"unset\":\"a\"}", "{\"set\":{\"__proto__\":1}}", JSON.stringify({ set: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, i])) }), "{\"unset\":[\"a\",\"a\"]}", "{\"set\":{\"a\":1},\"unset\":[\"a\"]}", "{}"]);
  const pool = [...docKeys(t), ...keys];
  const set: Record<string, unknown> = {}; const unset: string[] = [];
  const n = Math.floor(rnd() * 4);
  for (let i = 0; i < n; i++) { const k = pick(pool); if (rnd() < 0.6) set[k] = value(); else unset.push(k); }
  const p: Record<string, unknown> = {};
  if (Object.keys(set).length || rnd() < 0.2) p.set = set;
  if (unset.length || rnd() < 0.2) p.unset = unset;
  return JSON.stringify(p);
}
const extra = ["", "body only\n", "---\n---\n", "---\r\ntitle: A\r\n---\r\nbody", "\uFEFF---\ntitle: a\n...\nb", "---\ntags:\n  - a # c\n  - b\n---\n", "---\nbroken: [\n---\n", "--- \nx: 1\n---\n", "---\na: 1\n---", "\uFEFFno header\r\n"];
const contents: string[] = [...corpus, ...extra];
while (contents.length < count) { const r = rnd(); contents.push(r < 0.6 ? wrap(doc()) : r < 0.8 ? mutate(wrap(doc())) : pick(extra)); }
const cases = contents.filter(c => !c.includes("%YAML 1.1")).map(c => ({ c, p: patchText(c) }));

const ts = cases.map(({ c, p }) => {
  try { return JSON.stringify({ out: patchWikiProperties(c, JSON.parse(p)) }); }
  catch (e) { return JSON.stringify(e instanceof ApiError ? { status: (e as any).status, code: (e as any).code, message: e.message } : { internal: true }); }
});
const u = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const run = spawnSync(binary, { input: cases.map(({ c, p }) => JSON.stringify({ op: "wikiProperties", units: u(c), patch: p })).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const rust = run.stdout.toString("utf8").trimEnd().split("\n").map(l => { const v = JSON.parse(l); return JSON.stringify(v.out ? { out: String.fromCharCode(...v.out) } : v); });
let differences = 0; const kinds: Record<string, number> = {};
for (let i = 0; i < cases.length; i++) {
  const k = JSON.parse(ts[i]!); const kind = k.out !== undefined ? (k.out === cases[i]!.c ? "same" : "changed") : k.code ?? "internal"; kinds[kind] = (kinds[kind] ?? 0) + 1;
  if (ts[i] !== rust[i]) { if (++differences <= 5) console.error("DIFF", JSON.stringify(cases[i]).slice(0, 400), "\n ts=  ", ts[i]!.slice(0, 400), "\n rust=", rust[i]!.slice(0, 400)); }
}
console.log(`cases=${cases.length} ${JSON.stringify(kinds)} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: patchWikiProperties identical.");
