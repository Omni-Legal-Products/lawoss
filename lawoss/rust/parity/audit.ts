/**
 * WP 1.4 parity: apps/server/src/audit.ts (recordAudit, readLastAudit, readAuditEntries, paths) vs
 * lawoss-core::audit. Every case runs in two mirrored temp trees (TS / Rust) with the same HOME,
 * LEGALWORK_DATA_DIR and pre-seeded log files; outputs and the final file trees must be identical.
 *   bun lawoss/rust/parity/audit.ts <core-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { recordAudit, readLastAudit, readAuditEntries, auditLogPath, legacyAuditLogPath } from "../../../apps/server/src/audit.ts";
import { rnd, pick } from "./frontmatter-gen.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: audit.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 3000);
const top = mkdtempSync(join(tmpdir(), "audit-parity-"));
const ids = ["w1", " w1 ", "w2", "", "  ", "a/b", "../esc", "x/../../../esc2", "é😀", "w1\u00a0"];
const strs = ["x", "", "é", "😀", "\u2028", "\"q\"", "\\", "\n", "\u0000", "\ud800", "\uFEFF"];
const entry = () => {
  const e: Record<string, unknown> = {};
  const r = rnd();
  if (r < 0.75) e.workspaceId = pick(ids); else if (r < 0.8) e.workspaceId = null; else if (r < 0.83) e.workspaceId = pick([5, true, []]);
  for (const k of ["id", "action", "target", "summary"]) if (rnd() < 0.8) e[k] = pick(strs) + pick(strs);
  if (rnd() < 0.8) e.actor = rnd() < 0.5 ? { type: "user", id: pick(strs) } : pick(strs);
  if (rnd() < 0.8) e.timestamp = pick([0, 1767180000000, -0, 1.5, 1e21]);
  return e;
};
const seedLines = ["", "\r", "{bad", "{\"a\":1}", "{\"a\":1}\r", "\uFEFF{\"b\":2}", "  {\"c\":3}  ", "[1]", "null", "\"s\""];
const tree = (d: string, base: string, out: Record<string, string> = {}) => {
  for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) tree(p, base, out); else out[p.slice(base.length)] = readFileSync(p, "latin1"); }
  return out;
};
// Always an absolute temp DATA dir: bun caches os.homedir(), so the HOME fallback and `~/` expansion
// would write into the real home directory (they are covered by Rust unit tests instead).
const envs: string[] = ["DATA", " DATA ", "\tDATA\n", "DATA/x/../y", "DATA/"];
type C = { base: [string, string]; env?: string; id: string; limit?: number; entries: string[] };
const cases: C[] = [];
const ts: string[] = [];
for (let i = 0; i < count; i++) {
  const base: [string, string] = [join(top, `${i}t`), join(top, `${i}r`)];
  const envT: string | undefined = pick(envs);
  const id = pick(ids.filter(x => x.trim()));
  const seed = rnd() < 0.5 ? Array.from({ length: Math.floor(rnd() * 5) }, () => pick(seedLines)).join(pick(["\n", "\r\n"])) + pick(["", "\n"]) : null;
  const where = pick(["primary", "legacy", "both"]);
  for (const b of base) {
    mkdirSync(join(b, "home"), { recursive: true }); mkdirSync(join(b, "root"), { recursive: true });
    if (seed !== null) {
      const env = envT?.replace("DATA", join(b, "data"));
      process.env.HOME = join(b, "home");
      if (env === undefined) delete process.env.LEGALWORK_DATA_DIR; else process.env.LEGALWORK_DATA_DIR = env;
      const files = where === "both" ? [auditLogPath(id), legacyAuditLogPath(join(b, "root"))] : [where === "primary" ? auditLogPath(id) : legacyAuditLogPath(join(b, "root"))];
      for (const f of files) if (f.startsWith(b)) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, seed); }
    }
  }
  const entries = Array.from({ length: Math.floor(rnd() * 5) }, () => JSON.stringify(entry()));
  const limit = pick([undefined, 1, 3, 0, -2, 2.5, NaN, 1000]);
  cases.push({ base, env: envT, id, limit, entries });
}
for (const c of cases) {
  const b = c.base[0];
  const env = c.env?.replace("DATA", join(b, "data"));
  process.env.HOME = join(b, "home");
  if (env === undefined) delete process.env.LEGALWORK_DATA_DIR; else process.env.LEGALWORK_DATA_DIR = env;
  const root = join(b, "root");
  if (!auditLogPath(c.id).startsWith(top)) throw new Error(`refusing to write outside the temp dir: ${auditLogPath(c.id)}`);
  const recorded: string[] = [];
  for (const e of c.entries) { try { await recordAudit(root, JSON.parse(e)); recorded.push("ok"); } catch (err) { recorded.push(err instanceof TypeError ? "type" : "io"); } }
  const last = await readLastAudit(root, c.id);
  const entries = await readAuditEntries(root, c.id, c.limit);
  ts.push(JSON.stringify({ path: auditLogPath(c.id).replaceAll(b, "B"), legacy: legacyAuditLogPath(root).replaceAll(b, "B"), recorded, last: last === null ? null : JSON.stringify(last), entries: entries.map(x => JSON.stringify(x)), tree: tree(b, b) }));
}
const input = cases.map(c => { const b = c.base[1]; return JSON.stringify({ op: "audit", home: join(b, "home"), root: join(b, "root"), id: c.id, entries: c.entries, ...(c.env === undefined ? {} : { env: c.env.replace("DATA", join(b, "data")) }), ...(Number.isNaN(c.limit) ? {} : { limit: c.limit ?? 50 }) }); }).join("\n") + "\n";
const run = spawnSync(binary, { input, maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const rust = run.stdout.toString("utf8").trimEnd().split("\n").map((l, i) => { const b = cases[i]!.base[1]; const v = JSON.parse(l); return JSON.stringify({ path: v.path.replaceAll(b, "B"), legacy: v.legacy.replaceAll(b, "B"), recorded: v.recorded, last: v.last, entries: v.entries, tree: tree(b, b) }); });
let differences = 0;
for (let i = 0; i < cases.length; i++) if (ts[i] !== rust[i]) { if (++differences <= 5) console.error("DIFF", JSON.stringify(cases[i]).slice(0, 400), "\n ts=  ", ts[i]!.slice(0, 600), "\n rust=", rust[i]!.slice(0, 600)); }
rmSync(top, { recursive: true, force: true });
console.log(`cases=${cases.length} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: audit log paths, records and reads identical.");
