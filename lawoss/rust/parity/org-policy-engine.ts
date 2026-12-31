/**
 * WP 1.4 parity: org-policy-engine.ts (orgPolicyPermissions, buildOrgPolicyEngineLayer and the
 * exact file text of writeOrgPolicyEngineLayer), org-policy-ai.ts (engine ids, model selection,
 * enabled providers, OCR view), org-policy-items.ts (connectors, hub kinds) and
 * agent-sandbox/permissions.ts (permissionPatternMatches, permissionAction) vs
 * lawoss-governance::org_policy_engine. Applied entries come from a mocked `appliedOrgPolicy`.
 *   bun lawoss/rust/parity/org-policy-engine.ts <governance-jsonl binary> [cases]
 */
import { mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { parseOrgPolicyEntries } from "../../../packages/types/src/org-policy.ts";
import { rnd, pick } from "./frontmatter-gen.ts";

const src = "../../../apps/server/src";
let applied: Record<string, unknown> = {}; let connectors: Record<string, unknown> = {}; let written = ""; let allowsKey: string | null = null;
mock.module(`${src}/org-policy.ts`, () => ({
  appliedOrgPolicy: async (_c: unknown, key: string) => (key in applied ? { mode: "enforced", value: applied[key], locked: true } : null),
  orgPolicySecret: async (_c: unknown, ref: string) => (ref === "k1" ? "sk-1" : null),
  requireOrgPolicyAllows: async (_c: unknown, key: string) => { allowsKey = key; },
}));
mock.module(`${src}/firm-hub.ts`, () => ({ firmHubConnectorBlocks: async () => connectors }));
mock.module(`${src}/engine-storage.ts`, () => ({ engineStorageDir: () => "/tmp/lawoss-org-policy-engine-parity" }));
mock.module(`${src}/generated-config-file.ts`, () => ({ writeGeneratedConfigFile: async (_p: string, text: string) => { written = text; } }));
mock.module(`${src}/custom-provider-model-refresh.ts`, () => ({ readStoredProviderApiKey: async () => "member-key" }));
mock.module(`${src}/provider-model-discovery.ts`, () => ({ discoverProviderModels: async () => ["d1", "d2"] }));
mock.module(`${src}/opencode-model-config.ts`, () => ({ nativeProviderDefinition: (d: unknown) => d }));
mock.module(`${src}/ocr/manager.ts`, () => ({ memberKeyRef: (id: string) => `member:${id}` }));
mock.module(`${src}/eigenwelt-paid-manifest.ts`, () => ({ EIGENWELT_PROVIDER_ID: "eigenwelt" }));
mock.module("node:fs/promises", () => ({ ...require("node:fs/promises"), mkdir: async () => {} }));
const E = await import(`${src}/org-policy-engine.ts`);
const AI = await import(`${src}/org-policy-ai.ts`);
const I = await import(`${src}/org-policy-items.ts`);
const PERM = await import(`${src}/agent-sandbox/permissions.ts`);

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: org-policy-engine.ts <governance-jsonl binary> [cases]");
const count = Number(countArg ?? 20_000);
const config = {} as never;
const actions = ["allow", "ask", "deny"];
const rule = () => pick([...actions, { "*": pick(actions), "*.md": pick(actions) }, { "/a/**": "deny", "2": "ask", "1": "allow" }, { "x y *": pick(actions) }]);
const tools = () => { const o: Record<string, unknown> = {}; for (const t of ["edit", "bash", "webfetch", "external_directory"]) if (rnd() < 0.4) o[t] = rule(); return o; };
const own = () => Array.from({ length: Math.floor(rnd() * 4) }, () => rnd() < 0.05 ? pick([null, { action: 1 }, { action: "x", resource: "*", effect: "maybe" }]) : { action: pick(["*", "edit", "shell", "bash", "web*", "e?it"]), resource: pick(["*", "/a/*", "x"]), effect: pick(actions) });
const chat = () => ({ id: pick(["org-a", "org-b"]), name: "N", source: pick([{ type: "catalog", provider: pick(["openai", "anthropic"]) }, { type: "custom", baseURL: "https://c.example/v1", apiType: pick(["chat", "responses"]) }]), models: pick(["all", ["m1"], ["m1", "m2"], ["m3"]]), key: pick([{ by: "firm", secretRef: pick(["k1", "k2"]) }, { by: "member" }]) });
const ocrEngine = () => ({ id: pick(["org-o", "org-p"]), label: "L", kind: "paddleocr", model: "m", endpoint: "https://o.example", key: pick([{ by: "firm", secretRef: "k1" }, { by: "member" }]) });
const patterns = ["*", "*.md", "a?c", "/a/**", "x y *", "a.b", "(x)", "[ab]", "a+b", "^$", "{x}", "a|b", "C:\\dir\\*", "é*", "", "* *"];
const inputs = ["a.md", "abc", "/a/b/c", "x y", "x y z", "a.b", "axb", "(x)", "[ab]", "a", "C:/dir/f", "C:\\dir\\f", "é\nx", "", "a+b"];

const cases: any[] = []; const expected: string[] = [];
for (let i = 0; i < count; i++) {
  const raw: Record<string, unknown> = {};
  if (rnd() < 0.6) raw["tools.permissions"] = { mode: "enforced", value: tools() };
  if (rnd() < 0.4) raw["ai.chat.allowCustom"] = { mode: "enforced", value: rnd() < 0.6 ? false : true };
  if (rnd() < 0.5) raw["ai.chat.providers"] = { mode: "enforced", value: Array.from({ length: Math.floor(rnd() * 3) }, chat) };
  if (rnd() < 0.4) raw["ai.ocr.engines"] = { mode: "enforced", value: Array.from({ length: Math.floor(rnd() * 3) }, ocrEngine) };
  if (rnd() < 0.3) raw["ai.ocr.defaultEngine"] = { mode: "default", value: "org-o" };
  if (rnd() < 0.3) raw["ai.ocr.allowCustom"] = { mode: "enforced", value: rnd() < 0.5 };
  if (rnd() < 0.4) raw["connectors.allowCustom"] = { mode: "enforced", value: rnd() < 0.5 };
  if (rnd() < 0.4) raw["extensions.builtIn"] = { mode: "enforced", value: pick([{ "computer-use": false }, { "open-computer-use": true, "computer-use": false }, { "legalwork-ui": false }, {}]) };
  const parsed = parseOrgPolicyEntries(raw) as Record<string, { value: unknown }>;
  applied = Object.fromEntries(Object.entries(parsed).map(([k, e]) => [k, e.value]));
  connectors = rnd() < 0.3 ? { firm: { type: "remote", url: "https://m.example" } } : {};
  const ownPerms = own();
  const mcp = Object.fromEntries(pick([["open-computer-use", "legalwork-ui", "mine"], ["mine"], [], ["legalwork-ui"]]).map(n => [n, { n }]));
  const ownSelection = pick([{}, { openai: ["m1", "m2"] }, { "org-a": ["m2"] }]);
  const providers = await AI.orgChatProviderBlocks(config);
  let permissions: unknown; let layer: string | null = null;
  try {
    const p = await E.orgPolicyPermissions(config, ownPerms as never); permissions = [JSON.stringify(p.permission), JSON.stringify(p.enforced)];
    written = ""; await E.writeOrgPolicyEngineLayer(config, await E.buildOrgPolicyEngineLayer(config, { permissions: ownPerms as never })); layer = written;
  } catch (e) { permissions = `throw:${(e as Error).message}`; }
  const connector = pick(["open-computer-use", "legalwork-ui", "mine"]);
  let connectorOut: unknown; allowsKey = null;
  try { await I.requireConnectorAllowed(config, connector); connectorOut = { allows: allowsKey }; } catch (e: any) { connectorOut = { status: e.status, code: e.code, message: e.message, details: e.details }; }
  const hub = pick(["mcp", "integration", "plugin", "skill", "workflow", "other"]); allowsKey = null; await I.requireHubInstallAllowed(config, hub);
  const { resolveFirmKey: _r, ...ocr } = await AI.orgOcr(config);
  const pattern = pick(patterns), input = pick(inputs), tool = pick(["edit", "bash", "shell", "webfetch"]);
  const rules = rnd() < 0.1 ? pick([null, "x", [null]]) : own();
  cases.push({ op: "engine", hub, connector, pattern, input, tool, text: JSON.stringify({ applied, own: ownPerms, providers, connectors, mcp, ownSelection, rules }) });
  expected.push(JSON.stringify({
    permissions, layer, engineIds: await AI.orgChatEngineIds(config), selection: JSON.stringify(await AI.orgChatModelSelection(config, ownSelection)), ocr: JSON.stringify(ocr),
    connectors: Object.keys(await I.allowedMemberConnectors(config, mcp)), connector: connectorOut, hub: allowsKey,
    match: PERM.permissionPatternMatches(input, pattern, false), action: PERM.permissionAction(rules as never, tool, input),
  }));
}
const run = spawnSync(binary, { input: cases.map(c => JSON.stringify(c)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon((v as any)[k])}`).join(",")}}` : JSON.stringify(v);
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => canon(JSON.parse(l)));
let differences = 0; let layers = 0; let matches = 0;
for (let i = 0; i < cases.length; i++) {
  const e = JSON.parse(expected[i]!); if (e.layer && e.layer.length > 50) layers++; if (e.match) matches++;
  if (canon(e) !== actual[i]) { if (++differences <= 4) console.error("DIFF", JSON.stringify(cases[i]).slice(0, 1200), "\n ts=  ", canon(e).slice(0, 1500), "\n rust=", actual[i]!.slice(0, 1500)); }
}
console.log(`cases=${cases.length} nonEmptyLayers=${layers} patternMatches=${matches} differences=${differences}`);
if (differences) process.exit(1);
console.log("PARITY OK: org policy engine layer, AI providers, items and permission matching identical.");
