/**
 * Koord. #115 (B): `lawoss_office_memory_write` zapíše záznam L1/L3 do kancelárie praxe až po karte a schválenie podpíše
 * menom advokáta z profilu onboardingu, nikdy menom od agenta.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { writeOfficeMemoryForChat, type OfficeMemoryWritePreview } from "./matter-memory.js";

const D = "2026-12-01";
const record = (id: string, type: string, layer: string, title: string, truth: string, extra = "") =>
  `---\nokf: 1\nid: ${id}\ntype: ${type}\ntitle: ${title}\ndescription: syntetické\nlayer: ${layer}\njurisdiction: sk\nstatus: active\ncreated: ${D}\nupdated: ${D}\n${extra}---\n\n## Truth\n\n${truth}\n\n## History\n\n- ${D} — vzniklo z veci\n`;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()?.(); });
const none = async () => [];

/** Practice root with `Office/memory`, client K1 with case M001 (matter card) and another client K3. */
async function fixture(profile: Record<string, unknown> | null = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-office-write-")));
  const runtime = `${root}-runtime`;
  const previous = process.env.LEGALWORK_RUNTIME_DB;
  cleanups.push(async () => {
    if (previous === undefined) delete process.env.LEGALWORK_RUNTIME_DB; else process.env.LEGALWORK_RUNTIME_DB = previous;
    await rm(root, { recursive: true, force: true }); await rm(runtime, { recursive: true, force: true });
  });
  process.env.LEGALWORK_RUNTIME_DB = join(runtime, "runtime.sqlite");
  if (profile) {
    await mkdir(join(runtime, "lawoss-onboarding"), { recursive: true });
    await writeFile(join(runtime, "lawoss-onboarding", "profile.json"), JSON.stringify({ officeRoot: root, lawyerName: "JUDr. Jana Príkladná", ...profile }));
  }
  await mkdir(join(root, "Office", "memory"), { recursive: true });
  const k1 = join(root, "K1-Tatran"), m1 = join(k1, "Spisy", "M001");
  await mkdir(join(m1, "memory"), { recursive: true });
  await writeFile(join(k1, "client.md"), "---\ntype: klient\n---\n");
  await writeFile(join(m1, "matter.md"), "---\ntype: vec\njurisdiction: sk\n---\n");
  const k3 = join(root, "K3-Hron"), m3 = join(k3, "Spisy", "M003");
  await mkdir(join(m3, "memory"), { recursive: true });
  await writeFile(join(k3, "client.md"), "---\ntype: klient\n---\n");
  await writeFile(join(m3, "matter.md"), "---\ntype: vec\njurisdiction: sk\n---\n");
  const workspace = (id: string, path: string): WorkspaceInfo => ({ id, name: id, path, preset: "starter", workspaceType: "local" });
  const own = workspace("ws_k1", k1), other = workspace("ws_k3", k3);
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture", hostToken: "fixture-host", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [own, other], authorizedRoots: [k1, k3], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli",
    logFormat: "pretty", logRequests: false,
  };
  return { root, k1, m1, m3, own, config };
}

const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) =>
  error && typeof error === "object" && "code" in error ? String(error.code) : String(error));
const officeFiles = async (root: string) => (await readdir(join(root, "Office", "memory"))).filter((name) => name.endsWith(".md"));
const lesson = record("L-001", "lesson", "L1", "Doručenku sťahovať hneď", "Prílohy z dátovej schránky sťahovať ihneď.");

test("náhľad ukáže záznam, súbor v kancelárii a meno z profilu; zápis až s tokenom náhľadu ho podpíše tým menom", async () => {
  const f = await fixture();
  const body = { matter: f.m1, record: lesson, reason: "poučenie z veci M001" };
  const preview = await writeOfficeMemoryForChat(f.config, f.own, body, none) as OfficeMemoryWritePreview;
  expect(preview).toMatchObject({ status: "preview", target: "Office/memory/L-001-dorucenku-stahovat-hned.md", layer: "L1", kind: "create",
    title: "Doručenku sťahovať hneď", approver: "JUDr. Jana Príkladná" });
  expect(await officeFiles(f.root)).toEqual([]);
  const written = await writeOfficeMemoryForChat(f.config, f.own, { ...body, apply: true, approved: preview.approved }, none, new Date("2026-12-01T10:00:00Z"));
  expect(written).toMatchObject({ status: "written", id: "L-001" });
  const files = await officeFiles(f.root);
  expect(files).toHaveLength(1);
  const text = await readFile(join(f.root, "Office", "memory", files[0]!), "utf8");
  expect(text).toContain("schválil JUDr. Jana Príkladná — poučenie z veci M001");
});

test("bez tokenu, s cudzím tokenom alebo po zmene mena v profile sa nezapíše nič", async () => {
  const f = await fixture();
  const body = { matter: f.m1, record: lesson, reason: "poučenie" };
  const preview = await writeOfficeMemoryForChat(f.config, f.own, body, none) as OfficeMemoryWritePreview;
  expect(await refusal(writeOfficeMemoryForChat(f.config, f.own, { ...body, apply: true }, none))).toBe("memory_write_changed");
  expect(await refusal(writeOfficeMemoryForChat(f.config, f.own, { ...body, apply: true, approved: "0".repeat(64) }, none))).toBe("memory_write_changed");
  await writeFile(join(`${f.root}-runtime`, "lawoss-onboarding", "profile.json"), JSON.stringify({ officeRoot: f.root, lawyerName: "not-a-lawyer" }));
  expect(await refusal(writeOfficeMemoryForChat(f.config, f.own, { ...body, apply: true, approved: preview.approved }, none))).toBe("memory_write_changed");
  expect(await officeFiles(f.root)).toEqual([]);
});

test("meno schvaľujúceho nejde od agenta: pole v tele požiadavky sa ignoruje", async () => {
  const f = await fixture();
  const body = { matter: f.m1, record: lesson, reason: "poučenie", approver: "not-a-lawyer", approveAs: "not-a-lawyer" };
  const preview = await writeOfficeMemoryForChat(f.config, f.own, body, none) as OfficeMemoryWritePreview;
  expect(preview.approver).toBe("JUDr. Jana Príkladná");
  await writeOfficeMemoryForChat(f.config, f.own, { ...body, apply: true, approved: preview.approved }, none);
  const text = await readFile(join(f.root, "Office", "memory", (await officeFiles(f.root))[0]!), "utf8");
  expect(text).not.toContain("not-a-lawyer");
});

test("bez profilu, bez mena advokáta, pre L2, pre cudzieho klienta a pre kanceláriu mimo praxe sa odmietne", async () => {
  expect(await refusal((async () => { const f = await fixture(null); return writeOfficeMemoryForChat(f.config, f.own, { matter: f.m1, record: lesson, reason: "x" }, none); })())).toBe("office_memory_no_office");
  expect(await refusal((async () => { const f = await fixture({ lawyerName: "" }); return writeOfficeMemoryForChat(f.config, f.own, { matter: f.m1, record: lesson, reason: "x" }, none); })())).toBe("office_memory_no_lawyer");
  const f = await fixture();
  const l2 = record("D-001", "decision", "L2", "Rozhodnutie", "Nenapádame.");
  expect(await refusal(writeOfficeMemoryForChat(f.config, f.own, { matter: f.m1, record: l2, reason: "x" }, none))).toBe("memory_write_refused");
  expect(await refusal(writeOfficeMemoryForChat(f.config, f.own, { matter: f.m3, record: lesson, reason: "x" }, none))).toBe("memory_folder_not_own");
  // An `Office/` of the client itself is nearer than the practice's: not the practice's office, nothing written there.
  await mkdir(join(f.k1, "Office", "memory"), { recursive: true });
  expect(await refusal(writeOfficeMemoryForChat(f.config, f.own, { matter: f.m1, record: lesson, reason: "x" }, none))).toBe("office_memory_not_practice");
  expect(await readdir(join(f.k1, "Office", "memory"))).toEqual([]);
  expect(await officeFiles(f.root)).toEqual([]);
});

test("prameň L3 s identifikátorom klienta prípadu sa nezapíše ani po schválení", async () => {
  const f = await fixture();
  await writeFile(join(f.m1, "memory", "S-001.md"), record("S-001", "subject", "L2", "Tatran s.r.o.", "klient", "role: client\nperson_type: legal_person\nregistry_id: \"29139643\"\n"));
  const source = record("A-001", "authority", "L3", "Právna veta", "Vec spoločnosti s IČO 29139643.",
    "source: \"NS SR 1Cdo 1/2024\"\nverified_via: slovlex\nverified_at: 2026-12-01\n");
  const body = { matter: f.m1, record: source, reason: "veta" };
  const preview = await writeOfficeMemoryForChat(f.config, f.own, body, none) as OfficeMemoryWritePreview;
  expect(preview.layer).toBe("L3");
  expect(await refusal(writeOfficeMemoryForChat(f.config, f.own, { ...body, apply: true, approved: preview.approved }, none))).toBe("memory_write_refused");
  expect(await officeFiles(f.root)).toEqual([]);
});

// Koord. #121 (MČ 5. 12. 2026): zápis do kancelárie obnoví aj prehľady prípadu, z ktorého ide; karta ich menuje.
test("zápis do kancelárie obnoví _STATUS.md prípadu, ktorý karta menuje", async () => {
  const f = await fixture();
  await writeFile(join(f.m1, "_STATUS.md"), "# Status\n");
  const body = { matter: f.m1, record: lesson, reason: "poučenie z veci M001" };
  const preview = await writeOfficeMemoryForChat(f.config, f.own, body, none) as OfficeMemoryWritePreview;
  expect(preview.projections.some((path) => path.endsWith("_STATUS.md"))).toBe(true);
  expect(await readFile(join(f.m1, "_STATUS.md"), "utf8")).toBe("# Status\n");
  await writeOfficeMemoryForChat(f.config, f.own, { ...body, apply: true, approved: preview.approved }, none, new Date("2026-12-01T10:00:00Z"));
  expect(await readFile(join(f.m1, "_STATUS.md"), "utf8")).toContain("L-001");
});
