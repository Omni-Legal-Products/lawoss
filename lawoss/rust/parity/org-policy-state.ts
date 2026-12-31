/**
 * WP 1.4 parity: apps/server/src/org-policy.ts (stored row, state, applied/locked, release, view,
 * requireOrgPolicy*, secrets, syncOnce/pull/pullSecrets with ETags) vs
 * lawoss-governance::org_policy_state. The connection store, token refresh, runtime DB, fetch,
 * Back Office store and sync events are mocked with bun `mock.module`; `Date.now` is fixed.
 *   bun lawoss/rust/parity/org-policy-state.ts <org-policy-jsonl binary> [scenarios]
 */
import { mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rnd, pick } from "./frontmatter-gen.ts";

let conn: any = null; let token: string | null = null; let policy: any = null; let secrets: any = null; let switchConn: any;
let row: any[] | undefined; let log: unknown[] = [];
const src = "../../../apps/server/src";
mock.module(`${src}/eigenwelt-connection-store.ts`, () => ({ readEigenweltConnection: async () => ({ platformToken: conn?.platformToken ?? null, account: conn ? { orgId: conn.orgId ?? null } : null, platformURL: conn?.platformURL ?? null, dataAccess: conn?.dataAccess ?? null }) }));
mock.module(`${src}/eigenwelt-refresh.ts`, () => ({ ensureFreshPlatformToken: async () => { if (token === null) throw new Error("no token"); return token; } }));
mock.module(`${src}/app-sync-events.ts`, () => ({ announceSyncChange: () => {} }));
mock.module(`${src}/back-office/store.ts`, () => ({ existingBackOfficeStore: async () => ({ applyCachedPolicy: () => { log.push("backOffice"); } }) }));
const dbPath = join(tmpdir(), "lawoss-org-policy-parity", "runtime.sqlite");
mock.module(`${src}/runtime-db.ts`, () => ({
  runtimeDbPath: () => dbPath,
  openSqlite: async () => ({
    exec: () => {}, close: () => {},
    get: () => row ? { snapshot_json: row[0], released_json: row[1], restored_json: row[2] } : undefined,
    run: (_sql: string, p: any[]) => { row = [p[1], p[2], p[3], p[4]]; },
  }),
}));
const respond = async (r: any) => {
  if (r === "throw" || r === null) throw new Error("network");
  const ok = r.status >= 200 && r.status < 300;
  return new Response(ok ? r.body : null, { status: r.status });
};
globalThis.fetch = (async (url: string, init: any) => {
  const etag = init?.headers?.["If-None-Match"] ?? null;
  log.push({ fetch: url, etag });
  if (url.endsWith("/secrets")) return respond(secrets);
  if (switchConn !== undefined) { conn = switchConn; switchConn = undefined; }
  return respond(policy);
}) as typeof fetch;

const P = await import(`${src}/org-policy.ts`);
const { ApiError } = await import(`${src}/errors.ts`);
const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: org-policy-state.ts <org-policy-jsonl binary> [scenarios]");
const count = Number(countArg ?? 3000);
const NOW = 1767182400000;
const config = { configPath: join(tmpdir(), "lawoss-org-policy-parity", "config.json") } as never;

const entryPool: Record<string, unknown>[] = [
  { "recorder.allow": { mode: "enforced", value: false } }, { "language": { mode: "default", value: "de" } }, { "language": { mode: "enforced", value: "en" } },
  { "tools.permissions": { mode: "enforced", value: { bash: "ask", edit: { "*": "deny", "*.md": "allow" } } } }, { "connectors.allowCustom": { mode: "enforced", value: true } },
  { "backOffice.sync": { mode: "enforced", value: { enabled: true } } }, { "backOffice.sync": { mode: "enforced", value: { enabled: false, modelEditors: ["a"] } } },
  { "personalization.personality": { mode: "default", value: "candid" } }, { "branding": { mode: "default", value: { appName: " Firm " } } },
  { "ai.ocr.engines": { mode: "enforced", value: [{ id: "org-o", label: "OCR", kind: "paddleocr", model: "m", endpoint: "https://o.example", key: { by: "firm", secretRef: "k1" } }] } },
  { "ai.chat.providers": { mode: "enforced", value: [{ id: "org-c", name: "C", source: { type: "catalog", provider: "openai" }, models: "all", key: { by: "firm", secretRef: "k2" } }] } },
  { "language": { mode: "default", value: "cs" } }, { "unknown.key": { mode: "enforced", value: 1 } }, { "sandbox": { mode: "default", value: { enabled: true, networkMode: "block" } } },
];
const entries = () => Object.assign({}, ...Array.from({ length: Math.floor(rnd() * 5) }, () => pick(entryPool)));
const snapshot = (orgId: string) => {
  const s: Record<string, unknown> = { schemaVersion: 1, orgId, orgName: pick(["Firm", ""]), revision: pick([0, 1, 2, 3]), role: pick(["admin", "member"]), updatedAt: pick([null, "2026-12-01"]), entries: entries() };
  if (rnd() < 0.08) { const k = pick(Object.keys(s)); s[k] = pick([null, "x", -1, 1.5, 2]); }
  if (rnd() < 0.05) s.extra = true;
  if (rnd() < 0.05) delete s.entries;
  return s;
};
const orgs = ["org1", "org2"];
const connection = () => pick([null, { platformToken: "t", orgId: pick(orgs), platformURL: pick(["https://p.example", "https://p.example//"]) }, { platformToken: "t", orgId: pick(orgs), platformURL: "https://p.example", dataAccess: { url: "https://data.example/", token: "dt" } }, { platformToken: "", orgId: "org1", platformURL: "https://p.example" }, { platformToken: "t", orgId: null, platformURL: "https://p.example" }]);
const policyResponse = () => pick([{ status: 200, body: JSON.stringify(snapshot(pick(orgs))) }, { status: 200, body: JSON.stringify(snapshot(pick(orgs))) }, { status: 304 }, { status: 404 }, { status: 500 }, { status: 200, body: "{bad" }, "throw"]);
const secretsResponse = () => pick([{ status: 200, body: JSON.stringify({ schemaVersion: 1, revision: pick([1, 2]), secrets: pick([{ k1: "v1", k2: "v2" }, { k1: "v1" }, { K: "x" }, { k1: "" }, {}]) }) }, { status: 403 }, "throw", { status: 200, body: "{}" }]);
const keys = ["recorder.allow", "language", "tools.permissions", "connectors.allowCustom", "backOffice.sync", "personalization.personality", "branding", "sandbox", "nope"];
function scenario() {
  const steps: any[] = [];
  const n = 2 + Math.floor(rnd() * 14);
  for (let i = 0; i < n; i++) {
    const r = rnd();
    if (r < 0.15) steps.push({ op: "conn", conn: connection() });
    else if (r < 0.2) steps.push({ op: "token", value: pick(["tok", null]) });
    else if (r < 0.35) steps.push({ op: "respond", policy: policyResponse(), secrets: secretsResponse(), ...(rnd() < 0.15 ? { switchConn: connection() } : {}) });
    else if (r < 0.55) steps.push({ op: "sync" });
    else if (r < 0.6) steps.push({ op: "restart" });
    else steps.push(pick([{ op: "release", key: pick(keys) }, { op: "applied", key: pick(keys) }, { op: "view" }, { op: "state" }, { op: "unmanaged", key: pick(keys) }, { op: "allows", key: pick(keys) }, { op: "tools", tools: pick([["bash"], ["webfetch"], ["edit", "x"], []]) }, { op: "secret", ref: pick(["k1", "k2", "k3"]) }]));
  }
  const good = rnd() < 0.7;
  const first = good ? [{ op: "conn", conn: { platformToken: "t", orgId: "org1", platformURL: "https://p.example" } }, { op: "token", value: "tok" }, { op: "respond", policy: { status: 200, body: JSON.stringify({ ...snapshot("org1"), schemaVersion: 1, orgId: "org1", entries: { ...entries(), "recorder.allow": { mode: "enforced", value: false } } }) }, secrets: secretsResponse() }, { op: "sync" }]
    : [{ op: "conn", conn: connection() }, { op: "token", value: "tok" }, { op: "respond", policy: policyResponse(), secrets: secretsResponse() }];
  const sc: any = { now: NOW, steps: [...first, ...steps] };
  if (rnd() < 0.4) sc.row = [pick([JSON.stringify({ ...snapshot(pick(orgs)), entries: entries() }), "{", null, "[]"]), pick([JSON.stringify(["language", "recorder.allow", "language", "nope", 3]), "[]", "{}", null]), pick([null, JSON.stringify({ at: 5, count: 2 }), JSON.stringify({ at: "x", count: 1 }), "[]"])];
  return sc;
}

const err = async (f: () => Promise<void>) => { try { await f(); return "ok"; } catch (e) { return e instanceof ApiError ? { status: (e as any).status, code: (e as any).code, message: e.message, details: (e as any).details } : `throw:${(e as Error).message}`; } };
async function runTs(sc: any) {
  await P.closeOrgPolicyRuntime(config);
  conn = null; token = null; policy = null; secrets = null; switchConn = undefined; log = []; row = sc.row ? [...sc.row, 0] : undefined;
  let unsubscribe = P.onOrgPolicyChange(config, (scopes: Set<string>) => log.push({ notify: [...scopes] }));
  const out: unknown[] = [];
  for (const st of sc.steps) {
    switch (st.op) {
      case "conn": conn = st.conn; break;
      case "token": token = st.value; break;
      case "respond": policy = st.policy; secrets = st.secrets; switchConn = "switchConn" in st ? st.switchConn : undefined; break;
      case "sync": await P.scheduleOrgPolicySync(config, { force: true }); break;
      case "restart": unsubscribe(); await P.closeOrgPolicyRuntime(config); unsubscribe = P.onOrgPolicyChange(config, (scopes: Set<string>) => log.push({ notify: [...scopes] })); break;
      case "release": out.push(await err(() => P.releaseOrgPolicyKey(config, st.key))); break;
      case "applied": { const a = await P.appliedOrgPolicy(config, st.key); out.push(a ? JSON.stringify(a) : null); break; }
      case "view": out.push(JSON.stringify(await P.readOrgPolicyView(config))); break;
      case "state": out.push(await P.readOrgPolicyState(config)); break;
      case "unmanaged": out.push(await err(() => P.requireOrgPolicyUnmanaged(config, st.key))); break;
      case "allows": out.push(await err(() => P.requireOrgPolicyAllows(config, st.key))); break;
      case "tools": out.push(await err(() => P.requireOrgPolicyToolsUnmanaged(config, st.tools))); break;
      case "secret": out.push(await P.orgPolicySecret(config, st.ref)); break;
    }
  }
  unsubscribe();
  return JSON.stringify({ out, log, row: row ?? null });
}

const realNow = Date.now; Date.now = () => NOW;
const scenarios = Array.from({ length: count }, scenario);
const ts: string[] = [];
for (const sc of scenarios) ts.push(await runTs(sc));
Date.now = realNow;
const run = spawnSync(binary, { input: scenarios.map(s => JSON.stringify(s)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon((v as any)[k])}`).join(",")}}` : JSON.stringify(v);
const rust = run.stdout.toString("utf8").trimEnd().split("\n").map(l => canon(JSON.parse(l)));
let differences = 0; const seen: Record<string, number> = {};
for (let i = 0; i < scenarios.length; i++) {
  const t = JSON.parse(ts[i]!);
  for (const o of t.out) { const k = typeof o === "string" ? (o.startsWith("{") ? "json" : o.slice(0, 20)) : o === null ? "null" : o.code ?? "?"; seen[k] = (seen[k] ?? 0) + 1; }
  for (const l of t.log) { const k = typeof l === "string" ? l : l.notify ? `notify:${l.notify.join("+")}` : l.etag ? "etag" : "fetch"; seen[k] = (seen[k] ?? 0) + 1; }
  if (canon(t) !== rust[i]) { if (++differences <= 4) console.error("DIFF", JSON.stringify(scenarios[i]).slice(0, 1500), "\n ts=  ", ts[i]!.slice(0, 1500), "\n rust=", rust[i]!.slice(0, 1500)); }
}
console.log(`scenarios=${scenarios.length} differences=${differences}`, JSON.stringify(seen));
if (differences) process.exit(1);
console.log("PARITY OK: org policy state, applied entries, view, release and sync identical.");
