/**
 * WP 1.4 parity: AI governance policy evaluation — governedEngineTransfer, readAiBoundaries /
 * requireAiBoundariesAdmission / requireGovernedEngineDispatch / readGovernedCapabilities,
 * GovernanceProfileSchema (+ Date.parse of expiresAt), TransferIntentSchema,
 * eligibleGovernanceProfiles and evaluateTransfer — vs lawoss-governance::ai_governance.
 * Storage reads are replaced with bun `mock.module`, `Date.now` is fixed per case.
 *   bun lawoss/rust/parity/ai-governance.ts <governance-jsonl binary> [cases]
 */
import { mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { rnd, pick } from "./frontmatter-gen.ts";

let storedRow: string | null = null; let storedProfiles: unknown[] = [];
mock.module("../../../apps/server/src/runtime-opencode-config-store.ts", () => ({
  readRuntimeOpencodeConfigText: async () => storedRow,
  repairApplicationRuntimeConfig: async () => {}, writeRuntimeOpencodeConfig: async () => {},
}));
mock.module("../../../apps/server/src/lawoss/ai-governance-store.ts", () => ({ readGovernanceProfiles: async () => storedProfiles }));
const { governedEngineTransfer, requireAiBoundariesAdmission, requireGovernedEngineDispatch } = await import("../../../apps/server/src/lawoss/ai-governance-engine.ts");
const { eligibleGovernanceProfiles, evaluateTransfer, readGovernedCapabilities } = await import("../../../apps/server/src/lawoss/ai-governance.ts");
const { readAiBoundaries } = await import("../../../apps/server/src/lawoss/ai-boundaries.ts");
const { GovernanceProfileSchema, TransferIntentSchema, TRANSFER_KINDS } = await import("../../../packages/types/src/ai-governance.ts");
const { ApiError } = await import("../../../apps/server/src/errors.ts");

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: ai-governance.ts <governance-jsonl binary> [cases]");
const count = Number(countArg ?? 50_000);
const config = {} as never;
const realNow = Date.now;

const methods = ["post", "POST", "Post", "PATCH", "patch", "put", "GET", "poſt", "DELETE", ""];
const atoms = ["/api", "/experimental", "/session/", "abc", "/message", "/prompt_async", "/prompt", "/shell", "/summarize", "/compact", "/permissions/", "/permission/", "/form/", "x", "/reply", "/inbox/", "/tui", "/question", "/rpc/legalwork.legalmemory/reply", "/rpc/legalworkXlegalmemory/reply", "/experimental/generate", "/experimental/project/p/copy/generate-name", "/experimental/voice/session", "/websearch", "/interrupt", "/", "?resume=true", "?resume=TRUE", "?resume=1", "?resume=%74rue", "?a=1&resume=yes", "?resume=+1", "?resume", "?resume=1&resume=0", "?x=%zz&resume=True", "%", "\\", "//", "é", "\n"];
const target = () => { let s = ""; const n = Math.floor(rnd() * 7); for (let i = 0; i < n; i++) s += pick(atoms); return s; };
const rows = [null, "", "{", "null", "[]", "2", "{\"configurationVersion\":2}", "{\"configurationVersion\":2,\"aiBoundaries\":{\"enforced\":true}}", "{\"configurationVersion\":2,\"aiBoundaries\":{\"enforced\":false}}", "{\"configurationVersion\":2.0,\"aiBoundaries\":{\"enforced\":false}}", "{\"configurationVersion\":\"2\"}", "{\"configurationVersion\":1}", "{\"configurationVersion\":2,\"aiBoundaries\":{\"enforced\":1}}", "{\"configurationVersion\":2,\"aiBoundaries\":{\"enforced\":true,\"x\":1}}", "{\"configurationVersion\":2,\"aiBoundaries\":null}", "{\"configurationVersion\":2,\"aiBoundaries\":[]}", "{\"configurationVersion\":2,\"aiBoundaries\":{\"__proto__\":1}}", "{\"configurationVersion\":2,\"aiBoundaries\":{\"enforced\":true,\"enforced\":false}}", " {\"configurationVersion\":2} ", "{\"configurationVersion\":2,}"];
const hex = (n = 64) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(rnd() * 16)]).join("");
const fps = ["a".repeat(64), "b".repeat(64)];
const dates = ["2026-12-31T12:00:00Z", "2026-12-31T12:00:00.123456Z", "2026-12-31T12:00:00.5Z", "2024-02-29T00:00:00Z", "2023-02-29T00:00:00Z", "2026-12-31T12:00Z", "2026-12-31T12:00:00+01:00", "2026-12-31 12:00:00Z", "0000-01-01T00:00:00Z", "9999-12-31T23:59:59.999Z", "2027-01-01T00:00:00.000Z", "2026-13-01T00:00:00Z", "2026-12-31T24:00:00Z", "1900-02-29T00:00:00Z", "2000-02-29T00:00:00Z"];
const NOW = Date.parse("2026-12-31T12:00:00.200Z");
const scope = () => ({ workspaceId: pick(["w1", "w2", null, ""]), matterId: pick(["m1", null, "m2"]), jurisdictions: pick([["CZ"], ["SK"], ["CZ", "SK"], ["SK", "SK"], [], ["CZ", "SK", "CZ"], ["DE"]]) });
const mutate = (o: Record<string, unknown>, extra: unknown[]) => {
  if (rnd() < 0.6) return o;
  const k = pick(Object.keys(o)); const r = rnd();
  if (r < 0.3) delete o[k]; else if (r < 0.4) o.extra = 1; else o[k] = pick(extra);
  return o;
};
const junk = [null, 0, 1, -1, 1.5, "", "x", true, [], {}, "a".repeat(129), 2 ** 53, 9007199254740991];
const profile = (valid = false) => {
  const p: Record<string, unknown> = { id: pick(["p1", "p2", "p3"]), revision: pick([1, 2]), state: pick(["approved", "approved", "draft", "rejected", "suspended", "reassessment-required"]),
    scope: { workspaceId: pick(["w1", "w2"]), matterId: pick(["m1", "m2"]), jurisdictions: pick([["CZ"], ["SK"], ["CZ", "SK"]]) }, targetFingerprint: pick(fps),
    legalProfileId: "lp", legalProfileVersion: "1", evidenceRefs: pick([[], [`sha256:${hex()}`]]), expiresAt: pick([null, null, "2026-12-31T12:00:00.200Z", "2026-12-31T12:00:00.2009Z", "2026-12-31T12:00:00.1999Z", "2027-01-01T00:00:00Z", "2025-01-01T00:00:00Z"]),
    decidedBy: "native-host", decidedAt: "2026-12-01T00:00:00Z" };
  return valid ? p : mutate(p, [...junk, ...dates, `sha256:${hex()}`, hex(), hex().toUpperCase(), [`sha256:${hex(63)}`], Array.from({ length: 51 }, () => `sha256:${hex()}`)]);
};
const goodScope = () => ({ workspaceId: pick(["w1", "w2"]), matterId: pick(["m1", "m2"]), jurisdictions: pick([["CZ"], ["SK"], ["CZ", "SK"]]) });
const intent = () => mutate({ operationId: rnd() < 0.9 ? "op" : "", kind: pick([...TRANSFER_KINDS, ...(rnd() < 0.1 ? ["nope"] : [])]), scope: rnd() < 0.75 ? goodScope() : scope(), targetFingerprint: pick([...fps, ...fps, "", "x"]), dataClasses: rnd() < 0.85 ? ["protected"] : pick([[], [""], ["a", "b"]]), purpose: rnd() < 0.9 ? "p" : "" }, [...junk, scope()]);

const cases: any[] = []; const expected: string[] = [];
const denial = async (f: () => Promise<void>) => { try { await f(); return "ok"; } catch (e) { return e instanceof ApiError ? { status: (e as any).status, code: (e as any).code, message: e.message, details: (e as any).details } : `throw:${(e as Error).message}`; } };
for (let i = 0; i < count; i++) {
  const r = rnd();
  if (r < 0.35) {
    const c = { op: "route", method: pick(methods), target: target() };
    cases.push(c); expected.push(JSON.stringify(governedEngineTransfer(c.method, c.target)));
  } else if (r < 0.55) {
    const env = pick([undefined, "1", " 1 ", "0", "\u00a01", "", "11"]);
    const c: any = { op: "boundaries", stored: pick(rows), kind: pick(TRANSFER_KINDS), ws: pick([null, "w"]), method: pick(methods), target: target() };
    if (env !== undefined) c.env = env;
    if (env === undefined) delete process.env.LAWOSS_AI_BOUNDARIES_ENFORCED; else process.env.LAWOSS_AI_BOUNDARIES_ENFORCED = env;
    storedRow = c.stored;
    const b = await readAiBoundaries(config);
    expected.push(JSON.stringify({ b, admission: await denial(() => requireAiBoundariesAdmission(config, c.kind, c.ws)), dispatch: await denial(() => requireGovernedEngineDispatch(config, c.ws, c.method, c.target)), capabilities: await readGovernedCapabilities(config, {} as never) }));
    if (c.stored === null) delete c.stored;
    if (c.ws === null) delete c.ws;
    cases.push(c);
  } else if (r < 0.7) {
    const value = profile();
    if (rnd() < 0.3) value.expiresAt = pick(dates);
    if (rnd() < 0.15) value.decidedAt = pick(dates);
    const valid = GovernanceProfileSchema.safeParse(value).success;
    const exp = typeof value.expiresAt === "string" && GovernanceProfileSchema.shape.expiresAt.safeParse(value.expiresAt).success ? Date.parse(value.expiresAt as string) : null;
    cases.push({ op: "profile", value }); expected.push(JSON.stringify({ valid, exp }));
  } else {
    const it = intent(); const profiles = Array.from({ length: Math.floor(rnd() * 6) }, () => profile(true));
    storedProfiles = profiles; Date.now = () => NOW;
    const elig = await eligibleGovernanceProfiles(config, it as never); const decision = await evaluateTransfer(config, it as never);
    Date.now = realNow;
    cases.push({ op: "evaluate", intent: it, profiles, now: NOW });
    expected.push(JSON.stringify({ valid: TransferIntentSchema.safeParse(it).success, eligible: elig, decision }));
  }
}
const run = spawnSync(binary, { input: cases.map(c => JSON.stringify(c)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon((v as any)[k])}`).join(",")}}` : JSON.stringify(v);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => canon(JSON.parse(l)));
let differences = 0; const kinds: Record<string, number> = {};
for (let i = 0; i < cases.length; i++) {
  const x = JSON.parse(expected[i]!);
  const outcome = `${cases[i].op}:${cases[i].op === "route" ? x : cases[i].op === "boundaries" ? x.b.source + (x.dispatch === "ok" ? "" : "+denied") : cases[i].op === "profile" ? x.valid : x.decision.reason}`;
  kinds[outcome] = (kinds[outcome] ?? 0) + 1;
  const e = canon(x);
  if (actual[i] !== e) { if (++differences <= 6) console.error("DIFF", JSON.stringify(cases[i]).slice(0, 600), "\n ts=  ", e.slice(0, 600), "\n rust=", actual[i]!.slice(0, 600)); }
}
console.log(`cases=${cases.length} ${JSON.stringify(kinds)} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: AI governance evaluation identical.");
