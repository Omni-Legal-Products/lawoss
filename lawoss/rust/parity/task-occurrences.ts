/**
 * WP 2.3 parity: the task part of GET …/calendar/occurrences. TypeScript runs the real
 * calendarOccurrences (task store, project-sync store, localeCompare sort) on a real
 * runtime.sqlite with random task rows and no calendar items; Rust runs lawoss-store::tasks.
 * Rust may defer; whenever it answers, the JSON must be identical (and TS must not throw).
 *   bun lawoss/rust/parity/task-occurrences.ts <task-occurrences binary> [cases]
 */
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rnd, pick } from "./frontmatter-gen.ts";

delete process.env.LAWOSS_EIGENWELT_ACCOUNT; delete process.env.LAWOSS_EIGENWELT_FIRM_SERVICES;
const dir = mkdtempSync(join(tmpdir(), "lawoss-task-occurrences-"));
if (!dir.startsWith(tmpdir())) throw new Error("refusing to run outside the temp dir");
const dbPath = join(dir, "runtime.sqlite");
process.env.LEGALWORK_RUNTIME_DB = dbPath;
const src = "../../../apps/server/src";
const { calendarOccurrences } = await import(`${src}/calendar/service.ts`);
const { acquireRuntimeDbLifetime } = await import(`${src}/runtime-db-lifecycle.ts`);
const { taskStore } = await import(`${src}/task-store.ts`);
const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: task-occurrences.ts <task-occurrences binary> [cases]");
const count = Number(countArg ?? 2000);
const config = { configPath: join(dir, "server.json"), workspaces: [], authorizedRoots: [] } as any;
const lifetime = acquireRuntimeDbLifetime(config);
await taskStore(config);
await calendarOccurrences(config, { id: "ws_a", name: "A", path: dir } as any, "2027-01-01", "2027-02-01");
const db = new Database(dbPath);
const due = () => pick([null, "", 5, "2027-01-15", "2027-01-31", "2027-02-01", "2026-12-31", "abcdefghij", "2027-1-5", "2027-01-31T23:30:00Z", "2027-01-31T22:59:59.999Z",
  "2027-01-31T23:00:00.000Z", "2027-01-15T10:00:00+05:00", "2027-01-15T10:00Z", "2027-01-15T10:00:00", "2027-01-15T10:00:00.5Z", "2027-01-15T10:00:00.123456Z",
  "2027-02-30T10:00:00Z", "2027-01-15T24:00:00Z", "2027-01-15 10:00:00Z", "2027-01-15T10:00:00+0100", "2027-01-15t10:00:00z", "Lhůta 2027", "2027-03-29T00:30:00Z"]);
const canon = (v: unknown) => JSON.stringify(v);
let wrong = 0, answered = 0, tsThrows = 0; const shapes: Record<string, number> = {};
try {
  for (let i = 0; i < count; i++) {
    db.run("DELETE FROM tasks"); db.run("DELETE FROM task_projects");
    const n = Math.floor(rnd() * 12);
    for (let k = 0; k < n; k++) {
      const id = pick(["t1", "t2", "t3", "T4", "t5", "ü6", "t7", "t8"]) + k;
      db.run("INSERT INTO tasks (id, title, status, due_date, assignee_user_id, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?,?,?)",
        [id, pick(["Úkol", "", "A \"q\""]), pick(["open", "in_progress", "done", "cancelled", "junk", 7 as any]), due(), pick([null, "", "u1"]),
         pick([1, 2, 2, 3]), 0, rnd() < 0.15 ? 5 : null]);
      if (rnd() < 0.85) db.run("INSERT INTO task_projects (task_id, project_id) VALUES (?, ?)", [id, pick(["ws_a", "ws_a", "ws_b"])]);
    }
    const [from, to] = pick([["2027-01-01", "2027-02-01"], ["2027-01-15", "2027-01-16"], ["2026-12-31", "2027-12-31"]]);
    const name = pick(["A", "Spis Novák"]);
    let ts: string;
    try { ts = canon(await calendarOccurrences(config, { id: "ws_a", name, path: dir } as any, from, to)); } catch (e) { ts = `throw:${(e as Error).message}`; tsThrows++; }
    const run = spawnSync(binary, [dbPath, "ws_a", name, from, to], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr);
    const rust = run.stdout.trim();
    if (rust === "\"defer\"") { shapes.defer = (shapes.defer ?? 0) + 1; continue; }
    answered++; shapes[JSON.parse(rust).length ? "items" : "empty"] = (shapes[JSON.parse(rust).length ? "items" : "empty"] ?? 0) + 1;
    if (rust !== ts && ++wrong <= 4) console.error("DIFF\n ts=  ", ts.slice(0, 900), "\n rust=", rust.slice(0, 900));
  }
} finally {
  db.close(); lifetime.release?.(); rmSync(dir, { recursive: true, force: true });
}
console.log(`cases=${count} answered=${answered} tsThrows=${tsThrows} wrong=${wrong}`, JSON.stringify(shapes));
if (wrong) process.exit(1);
