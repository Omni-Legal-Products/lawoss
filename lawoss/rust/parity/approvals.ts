/**
 * WP 1.4 parity: apps/server/src/approvals.ts `ApprovalService` vs lawoss-governance::approvals.
 * Random step scenarios (request with remember/chat keys and abort signals, respond/always,
 * respondNative, forget with failing storage, dispose, list, timeouts, host handlers) run against
 * both with an in-memory remembered store; ids are renumbered, createdAt dropped, decidedAt
 * checked for ISO form. Outputs, final results, onChange counts and stored hashes must match.
 *   bun lawoss/rust/parity/approvals.ts <approvals-jsonl binary> [scenarios]
 */
import { spawnSync } from "node:child_process";
import { ApprovalService } from "../../../apps/server/src/approvals.ts";
import { ApiError } from "../../../apps/server/src/errors.ts";
import { rnd, pick } from "./frontmatter-gen.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: approvals.ts <approvals-jsonl binary> [scenarios]");
const count = Number(countArg ?? 1000);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const wss = ["w1", "w2", "é😀", ""];
const sessions = [undefined, "", "s1", "s2", "\"q\""];
const keys = [undefined, "", "k1", "k2", "\u2028", "\u0001"];

function scenario() {
  const steps: any[] = []; let requests = 0;
  const n = 1 + Math.floor(rnd() * 10);
  for (let i = 0; i < n; i++) {
    const r = rnd();
    if (r < 0.4 || !requests) {
      const input: Record<string, unknown> = { workspaceId: pick(wss), action: "a", summary: "s", paths: [], actor: { type: "remote" } };
      const sid = pick(sessions); if (sid !== undefined) input.sessionID = sid;
      if (rnd() < 0.2) input.nativeOnly = pick([true, false, 1, ""]);
      const step: any = { op: "request", input };
      const key = pick(keys); if (key !== undefined) step.key = key;
      if (rnd() < 0.3) step.chat = [pick(["p1", "p2"]), pick(["c1", "c2"])];
      if (rnd() < 0.2) step.force = true;
      if (rnd() < 0.3) step.abortable = true;
      steps.push(step); requests++;
    } else {
      const k = Math.floor(rnd() * requests);
      steps.push(pick([
        { op: "respond", n: k, reply: pick(["allow", "deny", "always", "always"]) },
        { op: "respondNative", n: k, reply: pick(["allow", "deny", "always"]) },
        { op: "abort", n: k },
        { op: "forget", ...(rnd() < 0.5 ? { ws: pick(wss) } : {}) },
        { op: "storeFail", on: rnd() < 0.5 },
        { op: "list" },
        { op: "wait", ms: 40 },
        ...(rnd() < 0.2 ? [{ op: "dispose" }] : []),
      ]));
    }
  }
  return { config: { mode: rnd() < 0.15 ? "auto" : "manual", timeoutMs: rnd() < 0.2 ? 1000 : 60_000 }, host: pick(["none", "none", "allow", "deny", "throw", "never"]), store: rnd() < 0.7 ? "mem" : "none", steps };
}

// `--sqlite`: real remembered-approvals.sqlite files (bun:sqlite via openRememberedApprovalStore vs
// rusqlite), one temp dir per side and scenario; scenarios without storage failures.
const sqliteMode = process.argv.includes("--sqlite");
const { mock } = await import("bun:test");
let sqliteDir = "";
mock.module("../../../apps/server/src/runtime-opencode-config-store.ts", () => ({ runtimeStorageDir: () => sqliteDir }));
const { openRememberedApprovalStore } = await import("../../../apps/server/src/remembered-approvals.ts");
const { Database } = await import("bun:sqlite");
const { mkdtempSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const top = sqliteMode ? mkdtempSync(join(tmpdir(), "lawoss-approvals-sqlite-")) : "";
async function runTs(sc: any) {
  if (sc.tsDir) {
    sqliteDir = sc.tsDir;
    const dir: string = sc.tsDir;
    const real = await openRememberedApprovalStore({ configPath: join(sqliteDir, "c.json") } as never);
    let changes = 0;
    const svc = new ApprovalService(sc.config, undefined, () => { changes++; }, real);
    const r = await runSteps(sc, svc, () => {}, () => changes);
    const db = new Database(join(dir, "remembered-approvals.sqlite"));
    r.store = db.query("SELECT workspace_id AS w, key_hash AS k FROM remembered_approvals ORDER BY workspace_id, key_hash").all().map((x: any) => [x.w, x.k]);
    db.close();
    return JSON.parse(JSON.stringify(r));
  }
  return runTsMem(sc);
}
async function runSteps(sc: any, svc: ApprovalService, setFail: (on: boolean) => void, changes: () => number) {
  const results: unknown[] = []; const signals: (AbortController | undefined)[] = []; const ids: (string | null)[] = []; const outputs: unknown[] = [];
  for (const step of sc.steps) {
    const id = ids[step.n ?? 0] ?? "missing";
    switch (step.op) {
      case "request": {
        const k = ids.length; const ctl = step.abortable ? new AbortController() : undefined; signals.push(ctl); results.push("pending");
        const before = new Set(svc.list().map(r => r.id));
        svc.requestApproval(step.input, ctl?.signal, step.force ?? false, step.key, step.chat ? { sessionID: step.chat[0], key: step.chat[1] } : undefined)
          .then(r => { results[k] = r; }, () => { results[k] = "rejected"; });
        let found: string | undefined;
        for (let t = 0; t < 50 && !found && results[k] === "pending"; t++) { await sleep(2); found = svc.list().map(r => r.id).find(i => !before.has(i)); }
        ids.push(found ?? null);
        break;
      }
      case "abort": signals[step.n]?.abort(); break;
      case "respond": outputs.push(svc.respond(id, step.reply)); break;
      case "respondNative": outputs.push(svc.respondNative(id, step.reply)); break;
      case "forget": try { svc.forgetRemembered(step.ws); outputs.push("ok"); } catch (e) { outputs.push(e instanceof ApiError ? [(e as any).status, (e as any).code, e.message] : "throw"); } break;
      case "storeFail": setFail(step.on); break;
      case "dispose": svc.dispose(); break;
      case "list": outputs.push(svc.list()); break;
      case "wait": await sleep(step.ms); break;
    }
    await sleep(10);
  }
  await sleep(sc.config.timeoutMs < 60_000 ? sc.config.timeoutMs + 100 : 20);
  return { ids, outputs, results, changes: changes(), store: [] as unknown[] };
}
async function runTsMem(sc: any) {
  const rows = new Set<string>(); let fail = false, closed = false;
  const check = () => { if (fail || closed) throw new Error("fail"); };
  const store = {
    has: (w: string, k: string) => { check(); return rows.has(JSON.stringify([w, k])); },
    remember: (w: string, k: string) => { check(); rows.add(JSON.stringify([w, k])); },
    forget: (w?: string) => { check(); for (const r of [...rows]) if (w === undefined || JSON.parse(r)[0] === w) rows.delete(r); },
    close: () => { closed = true; },
  };
  const host = sc.host === "none" ? undefined : async (_req: unknown, signal: AbortSignal) => {
    if (sc.host === "allow") return "allow" as const;
    if (sc.host === "deny") return "deny" as const;
    if (sc.host === "throw") throw new Error("x");
    await new Promise(r => signal.addEventListener("abort", r, { once: true })); return "deny" as const;
  };
  let changes = 0;
  const svc = new ApprovalService(sc.config, host, () => { changes++; }, sc.store === "mem" ? store : undefined);
  const results: unknown[] = []; const signals: (AbortController | undefined)[] = []; const ids: (string | null)[] = []; const outputs: unknown[] = [];
  for (const step of sc.steps) {
    const id = ids[step.n ?? 0] ?? "missing";
    switch (step.op) {
      case "request": {
        const k = ids.length; const ctl = step.abortable ? new AbortController() : undefined; signals.push(ctl); results.push("pending");
        const before = new Set(svc.list().map(r => r.id));
        svc.requestApproval(step.input, ctl?.signal, step.force ?? false, step.key, step.chat ? { sessionID: step.chat[0], key: step.chat[1] } : undefined)
          .then(r => { results[k] = r; }, () => { results[k] = "rejected"; });
        let found: string | undefined;
        for (let t = 0; t < 50 && !found && results[k] === "pending"; t++) { await sleep(2); found = svc.list().map(r => r.id).find(i => !before.has(i)); }
        ids.push(found ?? null);
        break;
      }
      case "abort": signals[step.n]?.abort(); break;
      case "respond": outputs.push(svc.respond(id, step.reply)); break;
      case "respondNative": outputs.push(svc.respondNative(id, step.reply)); break;
      case "forget": try { svc.forgetRemembered(step.ws); outputs.push("ok"); } catch (e) { outputs.push(e instanceof ApiError ? [(e as any).status, (e as any).code, e.message] : "throw"); } break;
      case "storeFail": fail = step.on; break;
      case "dispose": svc.dispose(); break;
      case "list": outputs.push(svc.list()); break;
      case "wait": await sleep(step.ms); break;
    }
    await sleep(10);
  }
  // Short-timeout scenarios end after every pending request has timed out.
  await sleep(sc.config.timeoutMs < 60_000 ? sc.config.timeoutMs + 100 : 20);
  // Snapshot now: later timers of this scenario must not change what is compared.
  return JSON.parse(JSON.stringify({ ids, outputs, results, changes, store: [...rows].map(r => JSON.parse(r)).sort((a, b) => (a[0] + "\0" + a[1] < b[0] + "\0" + b[1] ? -1 : 1)) }));
}

function norm(o: any): string {
  // Ordinals come from the observed pending ids and from each request's own final result, so a
  // request the host settled before the harness listed it still gets its number.
  const ids: (string | null)[] = o.ids.map((id: string | null, k: number) => id ?? (typeof o.results[k] === "object" ? o.results[k].id : null));
  const map = (v: any): any => {
    if (typeof v === "string") { const i = ids.indexOf(v); return i >= 0 ? `#${i}` : /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v) ? "uuid" : v; }
    if (Array.isArray(v)) return v.map(map);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) {
        if (v[k] === undefined || k === "createdAt") continue;
        out[k] = k === "decidedAt" ? (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v[k]) ? "ISO" : v[k]) : map(v[k]);
      }
      return out;
    }
    return v;
  };
  const { ids: _ignored, ...rest } = o;
  return JSON.stringify(map(rest));
}

const scenarios = Array.from({ length: count }, scenario);
if (sqliteMode) scenarios.forEach((sc, i) => {
  sc.host = "none"; sc.store = "sqlite"; sc.steps = sc.steps.filter((s: any) => s.op !== "storeFail" && s.op !== "dispose");
  sc.tsDir = join(top, `${i}t`); sc.sqliteDir = join(top, `${i}r`);
});
const ts: string[] = [];
for (let i = 0; i < scenarios.length; i += 64) ts.push(...(await Promise.all(scenarios.slice(i, i + 64).map(runTs))).map(norm));
const run = spawnSync(binary, { input: scenarios.map(s => JSON.stringify(s)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const rust = run.stdout.toString("utf8").trimEnd().split("\n").map(l => norm(JSON.parse(l)));
let differences = 0;
for (let i = 0; i < scenarios.length; i++) if (ts[i] !== rust[i]) { if (++differences <= 4) console.error("DIFF", JSON.stringify(scenarios[i]).slice(0, 900), "\n ts=  ", ts[i]!.slice(0, 900), "\n rust=", rust[i]!.slice(0, 900)); }
const stored = ts.filter(t => JSON.parse(t).store.length > 0).length;
console.log(`scenarios=${scenarios.length} withStoredKeys=${stored} storage=${sqliteMode ? "sqlite files" : "memory"} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: ApprovalService behaviour identical.");
