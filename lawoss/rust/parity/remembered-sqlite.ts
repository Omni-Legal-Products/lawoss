/**
 * WP 1.4 file compatibility: `remembered-approvals.sqlite` written by TypeScript and read by
 * lawoss-governance::remembered (and back). Under bun the real `openRememberedApprovalStore` runs
 * (bun:sqlite) with `runtimeStorageDir` mocked to a temp dir; under Node 24 the node:sqlite branch
 * runs the exact SQL statements extracted from apps/server/src/remembered-approvals.ts.
 *   bun  lawoss/rust/parity/remembered-sqlite.ts <remembered-check binary>
 *   node lawoss/rust/parity/remembered-sqlite.ts <remembered-check binary>
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [binary] = process.argv.slice(2);
if (!binary) throw new Error("usage: remembered-sqlite.ts <remembered-check binary>");
const isBun = typeof (process.versions as Record<string, string>).bun === "string";
const dir = mkdtempSync(join(tmpdir(), "lawoss-remembered-"));
const source = readFileSync(new URL("../../../apps/server/src/remembered-approvals.ts", import.meta.url), "utf8");
const sql = (name: string) => new RegExp(`const ${name} = "([^"]+)"`).exec(source)![1]!;

type Store = { has(w: string, k: string): boolean; remember(w: string, k: string): void; forget(w?: string): void; close(): void };
async function openTs(): Promise<Store> {
  if (isBun) {
    const { mock } = await import("bun:test");
    mock.module("../../../apps/server/src/runtime-opencode-config-store.ts", () => ({ runtimeStorageDir: () => dir }));
    const { openRememberedApprovalStore } = await import("../../../apps/server/src/remembered-approvals.ts");
    return openRememberedApprovalStore({ configPath: join(dir, "config.json") } as never);
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dir, "remembered-approvals.sqlite"));
  db.exec(sql("schema"));
  const has = db.prepare(sql("lookup")), remember = db.prepare(sql("insert")), forget = db.prepare(sql("remove"));
  return {
    has: (w, k) => has.get(w, k) !== undefined,
    remember: (w, k) => { remember.run(w, k, Date.now()); },
    forget: w => { if (w === undefined) db.exec("DELETE FROM remembered_approvals"); else forget.run(w); },
    close: () => db.close(),
  };
}
const rust = (ops: object[]) => {
  const r = spawnSync(binary, [dir], { input: ops.map(o => JSON.stringify(o)).join("\n") + "\n" });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trimEnd().split("\n").map(l => JSON.parse(l));
};

const ws = ["w1", "w2", "é😀", ""];
const keys = Array.from({ length: 6 }, (_, i) => `${i}`.repeat(64).slice(0, 64));
let failures = 0;
const check = (label: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) { failures++; console.error("FAIL", label, "got", got, "want", want); } };

// 1. TypeScript writes, Rust reads.
let ts = await openTs();
const written: [string, string][] = [];
for (const w of ws) for (const k of keys.slice(0, 3)) { ts.remember(w, k); written.push([w, k]); }
ts.remember("w1", keys[0]!); // INSERT OR IGNORE duplicate
ts.close();
const mode = (statSync(join(dir, "remembered-approvals.sqlite")).mode & 0o777).toString(8);
const probes = ws.flatMap(w => keys.map(k => ({ op: "has", ws: w, key: k })));
check("rust reads TS file", rust(probes), probes.map(p => written.some(([w, k]) => w === p.ws && k === p.key)));

// 2. Rust writes and forgets, TypeScript reads.
rust([{ op: "remember", ws: "w3", key: keys[4] }, { op: "forget", ws: "w2" }, { op: "remember", ws: "w1", key: keys[5] }]);
ts = await openTs();
const expect = (w: string, k: string) => w === "w3" ? k === keys[4] : w === "w2" ? false : (w === "w1" && k === keys[5]) || (w !== "w3" && keys.slice(0, 3).includes(k));
for (const w of [...ws, "w3"]) for (const k of keys) check(`TS reads Rust change ${w}/${k.slice(0, 1)}`, ts.has(w, k), expect(w, k));

// 3. TypeScript forgets everything, Rust sees an empty table.
ts.forget(); ts.close();
check("rust after TS forget-all", rust(probes).some(Boolean), false);

rmSync(dir, { recursive: true, force: true });
console.log(`runtime=${isBun ? "bun:sqlite (real openRememberedApprovalStore)" : "node:sqlite (statements from source)"} fileMode=${mode} failures=${failures}`);
if (failures) process.exit(1);
console.log("COMPAT OK: remembered-approvals.sqlite is shared between TypeScript and Rust.");
