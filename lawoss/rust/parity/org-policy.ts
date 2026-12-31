/**
 * WP 1.4 parity: packages/types/src/org-policy.ts — parseOrgPolicyEntries (exact JSON incl. key
 * order, trimmed strings, defaults), orgPolicyIssues and orgPolicySecretRefs — vs
 * lawoss-governance::org_policy. Random policies mix valid entries for every key with mutations
 * (wrong modes, junk values, untrimmed strings, bad URLs, unknown and __proto__ keys).
 *   bun lawoss/rust/parity/org-policy.ts <governance-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { parseOrgPolicyEntries, orgPolicyIssues, orgPolicySecretRefs, ORG_POLICY_KEYS } from "../../../packages/types/src/org-policy.ts";
import { rnd, pick } from "./frontmatter-gen.ts";

const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: org-policy.ts <governance-jsonl binary> [cases]");
const count = Number(countArg ?? 50_000);

const urls = ["https://api.example.com/v1", " https://a.example/x ", "https://a.example/\tb", "https://u:p@a.example", "https://u@a.example", "https://a.example/#", "https://a.example/#f", "http://a.example", "https:/a.example", "https:a.example", "HTTPS://A.EXAMPLE", "https://[::1]:8443/x", "https://exa mple.com", "https://xn--nxasmq6b.example", "https://ä.example", "https://a.example:99999", "https://a..b", "https://%41.example", "https://a.example/\u00e9?q=1", "ftp://a.example", "", "https://", "https://1.2.3.4.5", "https://0x7f.1", "  ", "https://a.example\n"];
const strs = ["x", " x ", "", "  ", "\u00a0name\u2028", "é", "😀", "a".repeat(121), " " + "b".repeat(120) + " ", "a".repeat(201)];
const orgIds = ["org-a", "org-firm-1", "org-", "org-A", "org--", "org-" + "a".repeat(60), "org-" + "a".repeat(59), "a", "org-é"];
const junk = [null, true, false, 0, 0.5, 0.75, 1, 1.5, "", "x", [], {}, ["x"], { a: 1 }];
const ok = <T,>(good: T, bad: () => T): T => (rnd() < 0.85 ? good : bad());
const key = () => pick([{ by: "firm", secretRef: pick(["k1", "k2", "a:b_c-d", "K", "", "-x"]) }, { by: "member" }, { by: "oauth" }, { by: "firm" }, { by: "x" }, { by: "member", x: 1 }]);
const chat = () => ({ id: ok(pick(["org-a", "org-b", "org-c"]), () => pick(orgIds)), name: ok(pick(["Firm", " Firm "]), () => pick(strs)), source: pick([{ type: "catalog", provider: pick(["openai", "anthropic", "azure", "Open", "a.b_c-d", ""]), ...(rnd() < 0.3 ? { resourceName: pick(strs) } : {}) }, { type: "custom", baseURL: ok(pick(urls.slice(0, 3)), () => pick(urls)), apiType: ok("chat", () => pick(["responses", "x"])) }, { type: "custom", baseURL: pick(urls), apiType: "responses" }, ...(rnd() < 0.1 ? [{ type: "other" }] : [])]), models: ok(pick(["all", ["m1", " m2 "]]), () => pick([[pick(strs)], [], "some"])), key: ok(pick([{ by: "firm", secretRef: pick(["k1", "k2"]) }, { by: "member" }]), key) });
const s1 = () => ({ id: ok(pick(["org-a", "org-s"]), () => pick(orgIds)), name: "S1", endpoint: ok("https://s1.example/api", () => pick(urls)), models: ok([{ id: pick(["m1", " m1 "]), name: "M", questionTypes: ["noul"] }], () => pick([[{ id: pick(strs), name: pick(strs), questionTypes: pick([[], ["x"]]) }], []])), key: ok({ by: "firm", secretRef: pick(["k1", "k3"]) }, key) });
const ocr = () => ({ id: ok(pick(["org-o", "org-a"]), () => pick(orgIds)), label: "OCR", kind: ok(pick(["chat-completions", "mistral-ocr", "paddleocr"]), () => "x"), model: ok("ocr-1", () => pick(strs)), endpoint: ok("https://ocr.example/v1/ocr", () => pick(urls)), key: ok({ by: "member" }, key) });
const rule = () => pick(["allow", "ask", "deny", "maybe", { "*": "deny", "*.md": "allow" }, { "": "allow" }, { ["x".repeat(513)]: "ask" }, { "2": "ask", b: "deny", "1": "allow" }, { a: "no" }, {}]);
const valueFor = (k: string): unknown => {
  switch (k) {
    case "sandbox": return { enabled: pick([true, false]), networkMode: pick(["allow", "block", "approve", "x"]) };
    case "tools.permissions": { const o: Record<string, unknown> = {}; for (const t of ["edit", "bash", "webfetch", "external_directory", "other"]) if (rnd() < 0.4) o[t] = rule(); return o; }
    case "extensions.builtIn": return pick([{ ris: false }, { "computer-use": true, "open-computer-use": false }, { x: true }, {}]);
    case "backOffice.sync": return pick([{ enabled: true }, { enabled: false, modelEditors: ["a"] }, { enabled: true, billingMembers: [""] }, { modelEditors: [] }, { directoryEditors: ["d"], enabled: true }]);
    case "sharing.projects": return pick([{ allow: true }, { allow: 1 }]);
    case "hub.whoCanShare": return pick(["members", "admins", "all"]);
    case "updates.channel": return pick(["stable", "prerelease", "alpha", "beta"]);
    case "personalization.firmInstructions": return pick([...strs, "x".repeat(12_001), " " + "y".repeat(12_000) + " "]);
    case "personalization.personality": return pick(["pragmatic", "professional", "friendly", "candid", "rude"]);
    case "reviews.defaults": return pick([{ mode: "jev" }, { mode: "llm", llm: { providerId: "p", model: "m" }, minDecisionProbability: pick([0.5, 0.49, 1, 1.01, 0.75]) }, { ocr: "always", jev: { providerId: "", model: "m" } }, { mode: "x" }, {}]);
    case "branding": return pick([{ appName: " Firm " }, { sidebarBrandName: "a".repeat(61) }, { logoDataUrl: "data:image/png;base64,AAAA" }, { logoDataUrl: "data:image/gif;base64,AAAA" }, { logoDataUrl: "data:image/svg+xml;base64," }, { logoDataUrl: "data:image/webp;base64,AA==\n" }, {}]);
    case "language": return pick(["en", "de", "cs"]);
    case "notifications": return pick([{ arrivals: true, scope: "mine" }, { scope: "x" }, { system: false, appBadge: true, dueToday: false, overdue: true }, {}]);
    case "ai.chat.providers": return Array.from({ length: Math.floor(rnd() * 4) }, chat);
    case "ai.systemOne.providers": return Array.from({ length: Math.floor(rnd() * 3) }, s1);
    case "ai.ocr.engines": return Array.from({ length: Math.floor(rnd() * 3) }, ocr);
    case "ai.systemOne.model": return { providerId: pick(["org-a", "org-s", ...orgIds]), model: pick(["m1", " m1 ", "x", ""]) };
    case "ai.ocr.defaultEngine": return pick(["org-o", "org-a", ...orgIds]);
    default: return pick([true, false, true, false, "true", 0]);
  }
};
function policy(): string {
  if (rnd() < 0.02) return pick(["null", "[]", "1", "\"x\"", "{}"]);
  const o: Record<string, unknown> = {}; const parts: string[] = [];
  const n = Math.floor(rnd() * 12);
  for (let i = 0; i < n; i++) {
    const k = rnd() < 0.92 ? pick(ORG_POLICY_KEYS) : pick(["unknown.key", "__proto__", "toString", "1"]);
    const entry: Record<string, unknown> = { mode: rnd() < 0.95 ? (rnd() < 0.8 ? "enforced" : "default") : pick(["x", 1, undefined]), value: rnd() < 0.92 ? valueFor(k) : pick(junk) };
    if (rnd() < 0.05) delete entry.value;
    if (rnd() < 0.05) entry.extra = 1;
    o[k] = rnd() < 0.03 ? pick(junk) : entry;
    parts.push(`${JSON.stringify(k)}:${JSON.stringify(o[k]) ?? "null"}`);
  }
  return `{${parts.join(",")}}`;
}
const texts = Array.from({ length: count }, policy);
const expected = texts.map(t => { const v = JSON.parse(t); const entries = parseOrgPolicyEntries(v); return JSON.stringify({ entries: JSON.stringify(entries), issues: orgPolicyIssues(v), refs: orgPolicySecretRefs(entries) }); });
const run = spawnSync(binary, { input: texts.map(text => JSON.stringify({ op: "orgPolicy", text })).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const actual = run.stdout.toString("utf8").trimEnd().split("\n").map(l => JSON.stringify(JSON.parse(l)));
let differences = 0; let nonEmpty = 0; let withIssues = 0; const seen: Record<string, number> = {};
for (let i = 0; i < texts.length; i++) {
  const e = JSON.parse(expected[i]!); if (e.entries !== "{}") nonEmpty++; if (e.issues.length) withIssues++;
  for (const m of ["Provider and engine ids", "catalog provider twice"]) if (e.issues.some((x: string) => x.includes(m))) seen[m] = (seen[m] ?? 0) + 1;
  for (const m of ["baseURL", "endpoint", "secretRef", "resourceName", "logoDataUrl", "modelEditors", "\"*\"", "minDecisionProbability"]) if (e.entries.includes(m)) seen[m] = (seen[m] ?? 0) + 1;
  for (const m of e.issues) { const k = m.replace(/^[\w.]+ (has|cannot|needs)/, "* $1").slice(0, 40); seen[k] = (seen[k] ?? 0) + 1; }
  if (actual[i] !== JSON.stringify(e)) { if (++differences <= 5) console.error("DIFF", texts[i]!.slice(0, 700), "\n ts=  ", expected[i]!.slice(0, 900), "\n rust=", actual[i]!.slice(0, 900)); }
}
console.log(`cases=${texts.length} nonEmptyEntries=${nonEmpty} withIssues=${withIssues} differences=${differences}`, JSON.stringify(seen));
if (differences) process.exit(1);
console.log("PARITY OK: org policy parsing, issues and secret refs identical.");
