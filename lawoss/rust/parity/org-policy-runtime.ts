/**
 * WP 2.2 parity: the real org-policy Host. Random `org_policy` rows (valid, damaged, foreign
 * schema) are written into a real runtime.sqlite; TypeScript reads them through the unmocked
 * runtime-db and Eigenwelt connection store (LAWOSS defaults: account disabled), Rust through
 * lawoss-governance::runtime_host::RuntimeHost. State, view and applied values must match.
 *   bun lawoss/rust/parity/org-policy-runtime.ts <runtime-host-check binary> [cases]
 */
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rnd, pick } from "./frontmatter-gen.ts";

delete process.env.LAWOSS_EIGENWELT_ACCOUNT;
const dir = mkdtempSync(join(tmpdir(), "lawoss-org-policy-runtime-"));
if (!dir.startsWith(tmpdir())) throw new Error("refusing to run outside the temp dir");
process.env.LEGALWORK_RUNTIME_DB = join(dir, "runtime.sqlite");
const src = "../../../apps/server/src";
const P = await import(`${src}/org-policy.ts`);
const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: org-policy-runtime.ts <runtime-host-check binary> [cases]");
const count = Number(countArg ?? 300);
const config = { configPath: join(dir, "server.json") } as never;

const entryPool: Record<string, unknown>[] = [
  { "recorder.allow": { mode: "enforced", value: false } }, { "language": { mode: "default", value: "de" } }, { "language": { mode: "enforced", value: "en" } },
  { "tools.permissions": { mode: "enforced", value: { bash: "ask", edit: { "*": "deny", "*.md": "allow" } } } }, { "connectors.allowCustom": { mode: "enforced", value: true } },
  { "backOffice.sync": { mode: "enforced", value: { enabled: true } } }, { "personalization.personality": { mode: "default", value: "candid" } },
  { "branding": { mode: "default", value: { appName: " Firm " } } }, { "unknown.key": { mode: "enforced", value: 1 } }, { "sandbox": { mode: "default", value: { enabled: true, networkMode: "block" } } },
];
const entries = () => Object.assign({}, ...Array.from({ length: Math.floor(rnd() * 5) }, () => pick(entryPool)));
const snapshot = () => {
  const s: Record<string, unknown> = { schemaVersion: 1, orgId: pick(["org1", "org2"]), orgName: pick(["Firm", ""]), revision: pick([0, 1, 2, 3]), role: pick(["admin", "member"]), updatedAt: pick([null, "2026-12-01"]), entries: entries() };
  if (rnd() < 0.08) { const k = pick(Object.keys(s)); s[k] = pick([null, "x", -1, 1.5, 2]); }
  if (rnd() < 0.05) s.extra = true;
  return s;
};
const keys = ["recorder.allow", "language", "tools.permissions", "connectors.allowCustom", "backOffice.sync", "personalization.personality", "branding", "sandbox", "nope"];
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon((v as any)[k])}`).join(",")}}` : JSON.stringify(v);

// Node's own DDL and first open; then rows are replaced between cases.
await P.readOrgPolicyState(config);
const db = new Database(process.env.LEGALWORK_RUNTIME_DB!);
let differences = 0; const seen: Record<string, number> = {};
try {
  for (let i = 0; i < count; i++) {
    db.run("DELETE FROM org_policy");
    if (rnd() < 0.9) {
      db.run("INSERT INTO org_policy (id, snapshot_json, released_json, restored_json, updated_at) VALUES ('current', ?, ?, ?, ?)", [
        pick([JSON.stringify(snapshot()), JSON.stringify(snapshot()), "{", "[]", "null"]),
        pick([JSON.stringify(["language", "recorder.allow", "language", "nope", 3]), "[]", "{}", "x"]),
        pick([null, JSON.stringify({ at: 5, count: 2 }), "{}", "{"]),
        pick([0, 1767182400000]),
      ]);
    }
    await P.closeOrgPolicyRuntime(config);
    const state = await P.readOrgPolicyState(config);
    const view = await P.readOrgPolicyView(config);
    const applied: Record<string, unknown> = {};
    for (const k of keys) applied[k] = (await P.appliedOrgPolicy(config, k)) ?? null;
    const ts = { state, view, applied, writes: 0, readFailed: false };
    const run = spawnSync(binary, [process.env.LEGALWORK_RUNTIME_DB!, ...keys], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr);
    const rust = JSON.parse(run.stdout);
    seen[`${state}:${Object.values(applied).filter(Boolean).length > 0 ? "applied" : "none"}`] = (seen[`${state}:${Object.values(applied).filter(Boolean).length > 0 ? "applied" : "none"}`] ?? 0) + 1;
    if (canon(ts) !== canon(rust) && ++differences <= 3) console.error("DIFF\n ts=  ", canon(ts).slice(0, 1200), "\n rust=", canon(rust).slice(0, 1200));
  }
} finally {
  db.close();
  await P.closeOrgPolicyRuntime(config);
  rmSync(dir, { recursive: true, force: true });
}
console.log(`cases=${count} differences=${differences}`, JSON.stringify(seen));
if (differences) process.exit(1);
console.log("PARITY OK: org policy read through the real runtime.sqlite host.");
