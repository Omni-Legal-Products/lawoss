// Run from the repository root with Bun or bundle for Node. Fixtures live only in a temporary SQLite database.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openSqlite } from "../src/runtime-db.js";
import { TaskStore } from "../src/task-store.js";

async function populate(path: string, tasks: number, projects: number) {
  const db = await openSqlite(path);
  try {
    db.exec(`BEGIN;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${tasks})
      INSERT INTO tasks(id,title,description,status,created_at,updated_at,priority,due_date)
      SELECT printf('task_%08d',i), 'Úloha '||i, 'Revízia podkladov k spisu '||i,
        CASE WHEN i%7=0 THEN 'done' ELSE 'open' END, 1700000000000+i, 1700000010000+i,
        i%5, '2026-12-30T00:00:00.000Z' FROM n;
      INSERT INTO task_projects(task_id,project_id)
      SELECT id, 'project_'||(rowid%${projects}) FROM tasks;
      COMMIT;`);
  } finally {
    db.close();
  }
}

async function measure(tasks: number, projects: number) {
  const dir = mkdtempSync(join(tmpdir(), "project-task-bench-"));
  const path = join(dir, "runtime.sqlite");
  try {
    const store = await TaskStore.open(path, join(dir, "files"));
    try {
      await populate(path, tasks, projects);
      const projectId = projects === 1 ? "project_0" : "project_1";
      const cursor = store.listTasks({ projectId, limit: 10 }, "firm").nextCursor ?? undefined;
      const probes = {
        projectList: () => store.listTasks({ projectId, limit: 50 }, "firm").tasks,
        projectNext: () => store.listTasks({ projectId, limit: 10, cursor }, "firm").tasks,
        projectDue: () => store.listTasks({ projectId, sort: "due", statuses: ["open", "in_progress"], limit: 20 }, "firm").tasks,
        projectSearch: () => store.searchTasks("revízia", "firm", projectId, true),
        emptyList: () => store.listTasks({ projectId: "missing", limit: 50 }, "firm").tasks,
        allList: () => store.listTasks({ limit: 50 }, "firm").tasks,
      };
      for (const [name, run] of Object.entries(probes)) {
        const sample = run();
        const digest = createHash("sha256").update(JSON.stringify(sample)).digest("hex").slice(0, 12);
        const times = [];
        for (let i = 0; i < 11; i++) {
          const start = performance.now();
          const rows = run();
          times.push(performance.now() - start);
          if (rows.length !== sample.length) throw new Error("Unstable count");
        }
        times.sort((a, b) => a - b);
        console.log(JSON.stringify({ tasks, projects, name, count: sample.length, digest,
          medianMs: +times[5].toFixed(4), p90Ms: +times[9].toFixed(4) }));
      }
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await measure(100, 5);
await measure(10_000, 500);
await measure(100_000, 4_000);
await measure(100_000, 1);
