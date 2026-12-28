/**
 * WP 2.2 parity: TS file-store boundary vs. Rust `store-jsonl` on a real tree with links.
 * Run from the repo root: bun lawoss/rust/parity/store.ts lawoss/rust/target/release/store-jsonl [cases]
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSensitiveWorkspacePath, recheckWorkspaceFilePath, resolveReadableWorkspaceFilePath, resolveWorkspaceFilePath } from "../../../apps/server/src/lawoss/filesystem-boundary.js";
import { isPathWithin } from "../../../apps/server/src/lawoss/path-within.js";
import { resolveWorkspaceFile } from "../../../apps/server/src/project-storage-paths.js";

const [bin, countArg] = process.argv.slice(2);
const count = Number(countArg ?? 20000);
let seed = 0x2f6e2b1;
const rnd = (n: number) => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed % n; };
const pick = <T>(a: readonly T[]) => a[rnd(a.length)]!;

const base = realpathSync(mkdtempSync(join(tmpdir(), "lawoss-store-")));
const root = join(base, "root"), outside = join(base, "outside");
for (const d of ["docs/sub", ".opencode/legalwork/inbox", ".opencode/legalwork/outbox", ".opencode/private", "Klient Novák/spis", "content/x", ".legalwork"]) mkdirSync(join(root, d), { recursive: true });
mkdirSync(outside, { recursive: true });
for (const f of ["docs/a.txt", ".opencode/opencode.json", ".opencode/legalwork.json", ".opencode/legalwork/inbox/m.eml", ".env", ".env.local", "auth.json", "Smlouva č.1.pdf", "content/x/f.txt", "opencode.json::$DATA"]) writeFileSync(join(root, f), "x");
writeFileSync(join(outside, "secret.txt"), "s");
symlinkSync(join(root, "docs"), join(root, "link-in"));
symlinkSync(outside, join(root, "link-out"));
symlinkSync(join(root, "nowhere"), join(root, "dangling"));
symlinkSync(join(root, "loop2"), join(root, "loop1")); symlinkSync(join(root, "loop1"), join(root, "loop2"));
symlinkSync(join(root, ".opencode"), join(root, "cfg-alias"));
symlinkSync(join(root, ".opencode/opencode.json"), join(root, "innocent.txt"));
symlinkSync(join(root, "docs/a.txt"), join(root, "docs/sub/a-link"));
symlinkSync(root, join(base, "root-alias"));

const tokens = ["docs", "sub", "a.txt", "..", ".", "", "link-in", "link-out", "dangling", "loop1", "cfg-alias", "innocent.txt", ".opencode", "legalwork", "inbox", "outbox", "opencode.json", "legalwork.json", "private", ".env", ".env.local", "auth.json", "Klient Novák", "spis", "Smlouva č.1.pdf", "missing", "new.md", "a-link", "OpenCode.JSON ", "opencode.json.", "opencode.json::$DATA", ".npmrc", "content", "x", "f.txt", "secret.txt", "root"];
const child = () => {
  const n = 1 + rnd(5), parts = Array.from({ length: n }, () => pick(tokens)).join(rnd(8) === 0 ? "//" : "/");
  const r = rnd(10);
  return r === 0 ? `${pick([root, outside, base, join(base, "root-alias")])}/${parts}` : r === 1 ? `${parts}/` : parts;
};
const sens = () => { const chars = ["a", "/", "\\", ":", ".", " ", "\n", "\u2028", "env", ".env", "opencode.json", ".opencode", "legalwork", "inbox", "AUTH.JSON", "Σ", "İ", "x:y"]; return Array.from({ length: 1 + rnd(8) }, () => pick(chars)).join(""); };

const outcome = async (run: () => unknown) => {
  try { const v = await run(); return { ok: v === undefined ? null : v }; }
  catch (e) { const x = e as { status?: number; code?: string }; return { err: typeof x.status === "number" ? { status: x.status, code: x.code } : { io: x.code } }; }
};

const cases: Record<string, unknown>[] = [];
for (let i = 0; i < count; i++) {
  const r = rnd(10), rt = rnd(4) === 0 ? join(base, "root-alias") : root;
  const o = { allowRoot: rnd(3) === 0, preserveLeaf: rnd(3) === 0 };
  if (r < 4) cases.push({ op: "resolve", root: rt, child: child(), ...o });
  else if (r < 6) cases.push({ op: "readable", root: rt, child: child(), scope: pick(["viewer", "collaborator"]), ...o });
  else if (r < 7) cases.push({ op: "recheck", root: rt, child: child(), approved: pick([join(root, "docs/a.txt"), join(root, "docs"), join(root, "missing")]) });
  else if (r < 8) cases.push({ op: "sensitive", path: sens() });
  else if (r < 9) cases.push({ op: "within", root: pick([root, `${root}/`, "/", join(root, "docs")]), path: child().startsWith("/") ? child() : join(root, child()) });
  else cases.push({ op: "workspaceFile", workspace: pick([{ path: root }, { path: root, contentPath: join(root, "content") }, { path: root, contentPath: join(root, "content"), previousPath: outside }, { path: root, contentPath: "" }]), file: rnd(2) ? child() : pick(["./.opencode/x", ".legalwork", "a\0b", "", ".opencodex/y"]), allowRoot: rnd(2) === 0 });
}

const expected: unknown[] = [];
for (const c of cases) {
  const s = (k: string) => c[k] as string, opts = { allowRoot: c.allowRoot as boolean, preserveLeaf: c.preserveLeaf as boolean };
  expected.push(await outcome(() => {
    switch (c.op) {
      case "resolve": return resolveWorkspaceFilePath(s("root"), s("child"), opts);
      case "readable": return resolveReadableWorkspaceFilePath(s("root"), s("child"), c.scope as "viewer", opts);
      case "recheck": return recheckWorkspaceFilePath(s("root"), s("child"), s("approved"));
      case "sensitive": return isSensitiveWorkspacePath(s("path"));
      case "within": return isPathWithin(s("root"), s("path"));
      default: { const f = resolveWorkspaceFile(c.workspace as never, s("file"), { allowRoot: c.allowRoot as boolean }); return { path: f.path, root: f.root, relativePath: f.relativePath, reference: f.reference }; }
    }
  }));
}
const proc = Bun.spawn([bin!], { stdin: "pipe", stdout: "pipe" });
proc.stdin.write(cases.map(c => JSON.stringify(c)).join("\n") + "\n"); proc.stdin.end();
const actual = (await new Response(proc.stdout).text()).trim().split("\n").map(l => JSON.parse(l));
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
let diffs = 0; const tally: Record<string, number> = {};
cases.forEach((c, i) => {
  const e = canon(expected[i]), a = canon(actual[i]);
  const key = `${c.op}:${e.startsWith('{"ok"') ? "ok" : "err"}`; tally[key] = (tally[key] ?? 0) + 1;
  if (e !== a && diffs++ < 15) console.error(JSON.stringify(c), "\n  ts  ", e, "\n  rust", a);
});
rmSync(base, { recursive: true, force: true });
console.log(`cases=${cases.length} ${JSON.stringify(tally)}`);
if (diffs) { console.error(`STORE PARITY FAILED: ${diffs} differences`); process.exit(1); }
console.log("STORE PARITY OK: Rust file-store boundary is identical to TypeScript for every case.");
