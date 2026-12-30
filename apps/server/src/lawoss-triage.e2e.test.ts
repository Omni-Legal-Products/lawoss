import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyTriagePlan, inspectOnboardingRoot, prepareTriage } from "./lawoss/onboarding-runtime.js";
import { startServer } from "./server.js";
import { writeAiBoundaries } from "./lawoss/ai-boundaries.js";
import { localTriageJob, stopLocalTriage } from "./lawoss/triage-local-model.js";
import type { ServerConfig } from "./types.js";
import { removeTestDir } from "./lawoss/test-support/remove-test-dir.js";

const roots: string[] = [], stops: (() => void | Promise<void>)[] = [];
// Celý scenár zahŕňa štart servera, onboarding, viacero náhľadov, odolný zápis
// žurnálu a vrátenie. Windows CI ho nestihne za predvolených 5 s; limit patrí celému
// integračnému toku, nie jednej HTTP požiadavke (rovnako ako #138).
const transactionTimeout = process.platform === "win32" ? 20_000 : 5_000;
const originalData = process.env.LEGALWORK_DATA_DIR, originalTokens = process.env.LEGALWORK_TOKEN_STORE;
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const root of roots.splice(0)) await removeTestDir(root);
  if (originalData === undefined) delete process.env.LEGALWORK_DATA_DIR; else process.env.LEGALWORK_DATA_DIR = originalData;
  if (originalTokens === undefined) delete process.env.LEGALWORK_TOKEN_STORE; else process.env.LEGALWORK_TOKEN_STORE = originalTokens;
});
// Windows CI nestihne celý integračný scenár (štart servera, onboarding, náhľady,
// zápis žurnálu a vrátenie) za predvolených 5 s. Limit 20 s platí len na Windows a len
// v tomto súbore; test s vlastným limitom (transactionTimeout na #137) má prednosť.
if (process.platform === "win32") setDefaultTimeout(20_000);

/** Syntetický klient (vymyslené mená) a jeho skúšobný klon cez skutočný onboarding API. */
async function fixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lawoss-triage-api-"))); roots.push(base);
  const source = join(base, "Vymysleny klient"), clones = join(base, "klony"), data = join(base, "data");
  for (const dir of [source, clones, data]) await mkdir(dir);
  for (const [path, content] of Object.entries({ "odpoved.eml": "x", "Plnomocenstvo.pdf": "y", "Rozsudok 8C_1_2024.pdf": "z", "Zaloba 8C_1_2024.pdf": "w", "IMG_1.jpg": "v" })) await writeFile(join(source, path), content);
  process.env.LEGALWORK_DATA_DIR = data; process.env.LEGALWORK_TOKEN_STORE = join(data, "tokens.json");
  const config: ServerConfig = { host: "127.0.0.1", port: 0, configPath: join(data, "server.json"), token: "synthetic-client", hostToken: "synthetic-host", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false };
  const server = await startServer(config); stops.push(() => server.stop());
  const headers = { "X-LegalWork-Host-Token": "synthetic-host", "Content-Type": "application/json" };
  const call = (path: string, body: unknown, auth: Record<string, string> = headers) => fetch(`http://127.0.0.1:${server.port}/lawoss/${path}`, { method: "POST", headers: auth, body: JSON.stringify(body) });
  const success = async (path: string, body: unknown) => { const response = await call(path, body), result = await response.json(); expect({ status: response.status, error: result.error, message: result.message }).toEqual({ status: 200, error: undefined, message: undefined }); return result; };
  const preview = await success("onboarding/plan", { action: "existing", root: source, mode: "trial_clone", cloneParent: clones, title: "Vymyslený klient", clientType: "po", language: "sk", jurisdiction: "sk", date: "2026-10-05", confirmUnknownClient: true });
  const clone = await success("onboarding/apply", { id: preview.id, fingerprint: preview.fingerprint, confirm: true });
  const get = (path: string, auth: Record<string, string>) => fetch(`http://127.0.0.1:${server.port}/lawoss/${path}`, { headers: auth });
  return { source, clone: clone.root as string, call, get, success };
}
async function tree(root: string): Promise<string> {
  const inspection = await inspectOnboardingRoot(root);
  return createHash("sha256").update(JSON.stringify((inspection as unknown as { entries: { path: string }[] }).entries.filter(entry => !entry.path.startsWith(".lawoss")))).digest("hex");
}

test("triedenie je len pre hosta, len v klone a len po potvrdení odtlačku", async () => {
  const f = await fixture();
  expect((await f.call("triage/status", { root: f.clone }, { Authorization: "Bearer synthetic-client", "Content-Type": "application/json" })).status).toBe(401);
  expect(await f.success("triage/status", { root: f.source })).toMatchObject({ trial: false, runs: [] });
  expect((await f.call("triage/plan", { root: f.source })).status).toBe(403);
  expect(await f.success("triage/status", { root: f.clone })).toMatchObject({ trial: true, runs: [] });
  const original = await tree(f.clone), sourceBefore = await tree(f.source);

  const preview = await f.success("triage/plan", { root: f.clone });
  expect(preview.documents).toBe(5);
  expect(preview.matters).toEqual([expect.objectContaining({ caseNumber: "8C 1/2024", documents: 2 })]);
  expect(preview.moves.find((move: { from: string }) => move.from === "odpoved.eml").to).toBe("05_Komunikacia/odpoved.eml");
  expect(preview.moves[0].sha256).toBeUndefined();
  expect((await f.call("triage/plan", { root: f.clone, useModel: true })).status).toBe(409);

  const id = preview.moves.find((move: { from: string }) => move.from === "Plnomocenstvo.pdf").id;
  const kept = await f.success("triage/replan", { id: preview.id, keepInInbox: [id] });
  expect(kept.moves.find((move: { from: string }) => move.from === "Plnomocenstvo.pdf")).toMatchObject({ to: "00_Na_zatriedenie/Plnomocenstvo.pdf", source: "user" });
  expect((await f.call("triage/apply", { id: kept.id, fingerprint: preview.fingerprint, confirm: true })).status).toBe(409);
  expect((await f.call("triage/apply", { id: kept.id, fingerprint: kept.fingerprint, confirm: false })).status).toBe(400);
  expect(await tree(f.clone)).toBe(original);

  expect(await f.success("triage/apply", { id: kept.id, fingerprint: kept.fingerprint, confirm: true })).toMatchObject({ status: "applied", moved: 5 });
  expect(await readFile(join(f.clone, "00_Na_zatriedenie/Plnomocenstvo.pdf"), "utf8")).toBe("y");
  expect((await readdir(join(f.clone, "Spisy"))).filter(name => !name.startsWith("."))).toEqual(["2026-10 Konanie 8C 1-2024".replace("2026-10", new Date().toISOString().slice(0, 7))]);
  expect(await tree(f.source)).toBe(sourceBefore);
  expect((await f.success("triage/status", { root: f.clone })).runs[0]).toMatchObject({ runId: kept.runId, state: "applied" });

  expect((await f.call("triage/undo", { root: f.source, runId: kept.runId, confirm: true })).status).toBe(403);
  expect(await f.success("triage/undo", { root: f.clone, runId: kept.runId, confirm: true })).toMatchObject({ status: "undone", restored: 5 });
  expect(await tree(f.clone)).toBe(original);
}, 30_000);

/** Skutočný klient po „Nie, len pridaj OKF súbory“ (convert) a jeho registrácii, ako v novom onboardingu. */
async function convertedFixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lawoss-triage-in-place-"))); roots.push(base);
  const client = join(base, "Vymysleny klient"), data = join(base, "data");
  for (const dir of [client, data]) await mkdir(dir);
  for (const [path, content] of Object.entries({ "odpoved.eml": "x", "Plnomocenstvo.pdf": "y", "Rozsudok 8C_1_2024.pdf": "z", "Zaloba 8C_1_2024.pdf": "w" })) await writeFile(join(client, path), content);
  process.env.LEGALWORK_DATA_DIR = data; process.env.LEGALWORK_TOKEN_STORE = join(data, "tokens.json");
  const config: ServerConfig = { host: "127.0.0.1", port: 0, configPath: join(data, "server.json"), token: "synthetic-client", hostToken: "synthetic-host", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false };
  const server = await startServer(config); stops.push(() => server.stop());
  const headers = { "X-LegalWork-Host-Token": "synthetic-host", "Content-Type": "application/json" };
  const call = (path: string, body: unknown) => fetch(`http://127.0.0.1:${server.port}/lawoss/${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const success = async (path: string, body: unknown) => { const response = await call(path, body), result = await response.json(); expect({ status: response.status, error: result.error, message: result.message }).toEqual({ status: 200, error: undefined, message: undefined }); return result; };
  const preview = await success("onboarding/plan", { action: "existing", root: client, mode: "convert", title: "Vymyslený klient", clientType: "po", language: "sk", jurisdiction: "sk", date: "2026-10-08", confirmUnknownClient: true });
  await success("onboarding/apply", { id: preview.id, fingerprint: preview.fingerprint, confirm: true });
  // Registrácia existujúceho priečinka tou istou cestou ako appka (`POST /workspaces/local`).
  const register = (folderPath: string, extra: Record<string, unknown> = {}) => fetch(`http://127.0.0.1:${server.port}/workspaces/local`, { method: "POST", headers, body: JSON.stringify({ folderPath, name: "Vymyslený priečinok", preset: "starter", registerExisting: true, ...extra }) });
  return { base, client, config, call, success, register };
}

test("usporiadanie na mieste: len zaregistrovaný klient, len po grant, vrátenie hlási ponechané", async () => {
  const f = await convertedFixture();
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ trial: false });
  expect((await f.call("triage/plan", { root: f.client })).status).toBe(403);
  expect((await f.call("triage/grant", { root: f.client, confirm: false })).status).toBe(400);
  const stranger = join(f.base, "cudzí"); await mkdir(stranger);
  expect((await f.call("triage/grant", { root: stranger, confirm: true })).status).toBe(403);
  expect(await f.success("triage/grant", { root: f.client, confirm: true })).toEqual({ granted: true, root: f.client });
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ trial: true, mode: "in_place", runs: [] });
  const preview = await f.success("triage/plan", { root: f.client });
  expect(preview.moves.length).toBeGreaterThan(1);
  const applied = await f.success("triage/apply", { id: preview.id, fingerprint: preview.fingerprint, confirm: true });
  const changed = preview.moves[0].to as string;
  await writeFile(join(f.client, changed), "advokát to medzitým upravil");
  const undone = await f.success("triage/undo", { root: f.client, runId: applied.runId, confirm: true });
  expect(undone.kept).toContain(changed);
  expect(undone.restored).toBe(preview.moves.length - 1);
}, transactionTimeout);

const exists = (path: string) => lstat(path).then(() => true, () => false);

test("stav pri ceste k súboru alebo neexistujúcemu priečinku vráti trial: false, nie chybu", async () => {
  const f = await convertedFixture();
  const file = join(f.base, "dokument.pdf"); await writeFile(file, "x");
  expect(await f.success("triage/status", { root: file })).toMatchObject({ trial: false, runs: [] });
  expect(await f.success("triage/status", { root: join(f.base, "neexistuje") })).toMatchObject({ trial: false, runs: [] });
});

test("súhlas na mieste odmietne zaregistrovaný priečinok bez karty klienta aj klienta so súbormi appky mimo", async () => {
  const f = await convertedFixture();
  const plain = join(f.base, "Obycajny priecinok"); await mkdir(plain);
  await writeFile(join(plain, "zmluva.pdf"), "z");
  expect((await f.register(plain)).status).toBe(201);
  const refused = await f.call("triage/grant", { root: plain, confirm: true });
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(refused.status).toBeLessThan(500);
  expect(await exists(join(plain, ".lawoss"))).toBe(false);

  const outside = join(f.base, "Klient mimo"); await mkdir(outside);
  await writeFile(join(outside, "client.md"), "---\ntype: client\n---\n");
  expect((await f.register(outside, { appFiles: "outside" })).status).toBe(201);
  const forbidden = await f.call("triage/grant", { root: outside, confirm: true });
  expect({ status: forbidden.status, code: (await forbidden.json()).code }).toEqual({ status: 403, code: "not_registered_client" });
  expect(await exists(join(outside, ".lawoss"))).toBe(false);
});

test("routy roztriedenia odmietnu originál aj s platne vyzerajúcou značkou súhlasu", async () => {
  const f = await fixture();
  // Originál ako klient s kartou a ručne zapísanou značkou; tú vie zapísať aj agent.
  await writeFile(join(f.source, "client.md"), "---\ntype: client\ntitle: Vymyslený klient\n---\n");
  await mkdir(join(f.source, ".lawoss"));
  await writeFile(join(f.source, ".lawoss/reorganize.json"), JSON.stringify({ version: 1, root: f.source, grantedAt: new Date().toISOString() }));
  // Beh na mieste, ktorý by pripravil hostiteľ po overení súhlasu; server to robí len po `grant` pre pripojeného klienta.
  const { plan } = await prepareTriage(f.source, { allowInPlace: true });
  await applyTriagePlan(plan, { allowInPlace: true });
  const applied = await tree(f.source);

  expect(await f.success("triage/status", { root: f.source })).toMatchObject({ trial: false, runs: [] });
  const refused = await f.call("triage/plan", { root: f.source });
  expect({ status: refused.status, code: (await refused.json()).code }).toEqual({ status: 403, code: "not_trial_clone" });
  expect((await f.call("triage/undo", { root: f.source, runId: plan.runId, confirm: true })).status).toBe(403);
  expect(await tree(f.source)).toBe(applied);
});

test("pripojený klient s ručne zapísanou značkou bez grant sa v origináli neusporiada", async () => {
  const f = await convertedFixture();
  // Značku vie zapísať aj agent; súhlas je len záznam hostiteľa, ktorý zapisuje `grant`.
  await mkdir(join(f.client, ".lawoss"), { recursive: true });
  await writeFile(join(f.client, ".lawoss/reorganize.json"), JSON.stringify({ version: 1, root: f.client, grantedAt: new Date().toISOString() }));
  const before = await tree(f.client);
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ trial: false, runs: [] });
  const refused = await f.call("triage/plan", { root: f.client });
  expect({ status: refused.status, code: (await refused.json()).code }).toEqual({ status: 403, code: "not_trial_clone" });
  expect((await f.call("triage/undo", { root: f.client, runId: "triage-20261012-120000-abcdef", confirm: true })).status).toBe(403);
  expect(await tree(f.client)).toBe(before);
});

test("súhlas na mieste prestane platiť po odpojení klienta aj pri súboroch appky mimo", async () => {
  const f = await convertedFixture();
  await f.success("triage/grant", { root: f.client, confirm: true });
  const preview = await f.success("triage/plan", { root: f.client });
  const workspace = f.config.workspaces.find(item => item.path === f.client);
  if (!workspace) throw new Error("Klient nie je pripojený.");
  workspace.appFiles = "outside";
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ trial: false });
  expect((await f.call("triage/apply", { id: preview.id, fingerprint: preview.fingerprint, confirm: true })).status).toBe(403);
  workspace.appFiles = "inside";
  f.config.workspaces.splice(f.config.workspaces.indexOf(workspace), 1);
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ trial: false });
  expect((await f.call("triage/plan", { root: f.client })).status).toBe(403);
}, transactionTimeout);

test("usporiadanie na mieste použije návrh modelu z priečinka klienta (MČ 16. 12. 2026)", async () => {
  const f = await convertedFixture();
  await mkdir(join(f.client, "2 - Corporate Alfa"), { recursive: true });
  await writeFile(join(f.client, "2 - Corporate Alfa", "Zmluva o prevode.txt"), "Zmluva o prevode obchodného podielu.");
  await f.success("triage/grant", { root: f.client, confirm: true });
  const missing = await f.call("triage/plan", { root: f.client, useModel: true });
  expect({ status: missing.status, code: (await missing.json()).code }).toEqual({ status: 409, code: "triage_no_model_proposal" });
  const { inventory } = await prepareTriage(f.client, { allowInPlace: true });
  const folder = (inventory.matters as { id: string; implicit?: unknown }[]).find(matter => matter.implicit);
  const dir = join(f.client, ".lawoss/triage/classifications");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "20261216-120000.json"), JSON.stringify({ schema: "lawoss.triage.classification/v1", treeDigest: inventory.treeDigest, matters: [], documents: [], ...(folder ? { folders: [{ id: folder.id, decision: "keep", reason: "Tematický priečinok." }] } : {}) }));
  const preview = await f.success("triage/plan", { root: f.client, useModel: true });
  expect(preview.proposal).toMatchObject({ state: "ready" });
  expect(folder).toBeDefined();
  if (folder) expect(preview.matters.find((matter: { key: string }) => matter.key === folder.id)).toMatchObject({ left: true, reason: "Tematický priečinok." });
});

// NTFS riedky súbor cez truncate nevytvorí (4 GB by sa naozaj alokovali), preto len macOS a Linux.
test.skipIf(process.platform === "win32")("priveľký klient dostane 413 s kódom triage_too_large a hláškou pre advokáta (R7)", async () => {
  const f = await convertedFixture();
  await f.success("triage/grant", { root: f.client, confirm: true });
  // Nad 4 GB: limit sa prekročí už podľa veľkosti súboru, bez čítania obsahu.
  const big = join(f.client, "Sken spisu.pdf");
  await writeFile(big, ""); await truncate(big, 4 * 1024 ** 3 + 1);
  const refused = await f.call("triage/plan", { root: f.client });
  const body = await refused.json();
  expect({ status: refused.status, code: body.code, message: body.message }).toEqual({ status: 413, code: "triage_too_large", message: "Priečinok klienta je príliš veľký na usporiadanie naraz (viac ako 4 GB alebo 20 000 súborov). Zvoľte „Nie, nechaj ho tak, ako je“ alebo usporiadajte menší podpriečinok." });
});

test("súhlas na mieste platí na jedno usporiadanie a jeho vrátenie (rozhodnutie MČ 12. 10.)", async () => {
  const f = await convertedFixture();
  await f.success("triage/grant", { root: f.client, confirm: true });
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ trial: true, mode: "in_place", canPlan: true });
  const preview = await f.success("triage/plan", { root: f.client });
  const second = await f.success("triage/plan", { root: f.client });
  const applied = await f.success("triage/apply", { id: preview.id, fingerprint: preview.fingerprint, confirm: true });
  // Po zápise ostáva súhlas len na vrátenie tohto behu: nový náhľad ani starší potvrdený náhľad neprejdú.
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ trial: true, mode: "in_place", canPlan: false });
  expect((await f.call("triage/plan", { root: f.client })).status).toBe(403);
  expect((await f.call("triage/apply", { id: second.id, fingerprint: second.fingerprint, confirm: true })).status).toBe(403);
  expect((await f.call("triage/undo", { root: f.client, runId: "triage-20261012-120000-abcdef", confirm: true })).status).toBe(403);
  await f.success("triage/undo", { root: f.client, runId: applied.runId, confirm: true });
  // Po vrátení súhlas zanikne; ďalšie usporiadanie potrebuje nové potvrdenie advokáta.
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ trial: false });
  expect((await f.call("triage/plan", { root: f.client })).status).toBe(403);
  await f.success("triage/grant", { root: f.client, confirm: true });
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ trial: true, canPlan: true });
}, transactionTimeout);

test("token spolupracovníka ani požiadavka bez tokenu neprejdú žiadnou trasou onboardingu a roztriedenia", async () => {
  const f = await fixture();
  const client = { Authorization: "Bearer synthetic-client", "Content-Type": "application/json" }, none = { "Content-Type": "application/json" };
  const triage = ["status", "grant", "plan", "replan", "apply", "undo"].map(name => `triage/${name}`);
  const onboarding = ["profile", "classify", "suggest", "plan", "apply", "recover"].map(name => `onboarding/${name}`);
  const results: Record<string, number[]> = {};
  for (const path of [...triage, ...onboarding]) results[path] = [(await f.call(path, { root: f.source, confirm: true }, client)).status, (await f.call(path, { root: f.source, confirm: true }, none)).status];
  results["onboarding/status"] = [(await f.get("onboarding/status", client)).status, (await f.get("onboarding/status", none)).status];
  expect(results).toEqual(Object.fromEntries(Object.keys(results).map(path => [path, [401, 401]])));
  expect(await exists(join(f.source, ".lawoss"))).toBe(false);
}, transactionTimeout);

test("nový súhlas ruší vrátenie predošlého usporiadania na mieste a status to povie (rozhodnutie MČ 13. 10.)", async () => {
  const f = await convertedFixture();
  await f.success("triage/grant", { root: f.client, confirm: true });
  expect((await f.success("triage/status", { root: f.client })).undoRunId).toBeUndefined();
  const preview = await f.success("triage/plan", { root: f.client });
  const applied = await f.success("triage/apply", { id: preview.id, fingerprint: preview.fingerprint, confirm: true });
  expect(await f.success("triage/status", { root: f.client })).toMatchObject({ mode: "in_place", canPlan: false, undoRunId: applied.runId });
  await f.success("triage/grant", { root: f.client, confirm: true });
  const after = await f.success("triage/status", { root: f.client });
  expect(after).toMatchObject({ mode: "in_place", canPlan: true });
  expect(after.undoRunId).toBeUndefined();
  expect((await f.call("triage/undo", { root: f.client, runId: applied.runId, confirm: true })).status).toBe(403);
}, transactionTimeout);

test("odškrtnutý existujúci priečinok ostane po zápise nedotknutý (rozhodnutie 19. 10. 2026)", async () => {
  const f = await convertedFixture();
  await mkdir(join(f.client, "M004 Vyúčtovanie"));
  await writeFile(join(f.client, "M004 Vyúčtovanie", "zmluva.pdf"), "m");
  await f.success("triage/grant", { root: f.client, confirm: true });
  const preview = await f.success("triage/plan", { root: f.client });
  const folder = preview.matters.find((matter: { folder: string }) => matter.folder === "M004 Vyúčtovanie");
  expect(folder).toMatchObject({ source: "folder", documents: 1 });
  const left = await f.success("triage/replan", { id: preview.id, keepInInbox: [], leaveInPlace: [folder.key, "existing-000000000000"] });
  expect(left.leaveInPlace).toEqual([folder.key]);
  expect(left.matters.find((matter: { key: string }) => matter.key === folder.key)).toMatchObject({ left: true, documents: 0 });
  expect(left.moves.some((move: { from: string }) => move.from.startsWith("M004 Vyúčtovanie/"))).toBe(false);
  // Zmena inej voľby bez `leaveInPlace` odškrtnutie zachová.
  expect((await f.success("triage/replan", { id: left.id, keepInInbox: [] })).leaveInPlace).toEqual([folder.key]);
  await f.success("triage/apply", { id: left.id, fingerprint: left.fingerprint, confirm: true });
  expect(await readdir(join(f.client, "M004 Vyúčtovanie"))).toEqual(["zmluva.pdf"]);
}, transactionTimeout);

test("odškrtnutý priečinok neprijme dokumenty so spisovou značkou z koreňa; zápis aj vrátenie ho nezmenia (fix round 2)", async () => {
  const f = await convertedFixture();
  const spor = join(f.client, "Spor BETA 18Cb-47-2026");
  await mkdir(spor);
  await writeFile(join(spor, "zaloba.pdf"), "s");
  for (const name of ["Uznesenie 18Cb 47 2026.pdf", "Vyzva 18Cb_47_2026.pdf"]) await writeFile(join(f.client, name), name);
  await f.success("triage/grant", { root: f.client, confirm: true });
  const preview = await f.success("triage/plan", { root: f.client });
  const folder = preview.matters.find((matter: { folder: string }) => matter.folder === "Spor BETA 18Cb-47-2026");
  const left = await f.success("triage/replan", { id: preview.id, keepInInbox: [], leaveInPlace: [folder.key] });
  const touches = (path: string) => path.startsWith("Spor BETA 18Cb-47-2026/");
  expect(left.moves.filter((move: { from: string; to: string }) => touches(move.from) || touches(move.to))).toEqual([]);
  // Fix round 3: žiadny nový prípad v Spisy/ pre tú istú značku; voľné súbory idú na zatriedenie s poznámkou.
  expect(left.matters.filter((matter: { left?: boolean; caseNumber?: string }) => !matter.left && matter.caseNumber?.startsWith("18Cb"))).toEqual([]);
  const noted = left.moves.filter((move: { leftFolder?: string }) => move.leftFolder === "Spor BETA 18Cb-47-2026").map((move: { to: string }) => move.to).sort();
  expect(noted).toEqual(["00_Na_zatriedenie/Uznesenie 18Cb 47 2026.pdf", "00_Na_zatriedenie/Vyzva 18Cb_47_2026.pdf"]);
  const before = await tree(spor);
  const applied = await f.success("triage/apply", { id: left.id, fingerprint: left.fingerprint, confirm: true });
  expect(await tree(spor)).toBe(before);
  expect(await exists(join(f.client, "Spisy")) ? (await readdir(join(f.client, "Spisy"))).filter(name => name.includes("18Cb")) : []).toEqual([]);
  expect((await f.success("triage/undo", { root: f.client, runId: applied.runId, confirm: true })).status).toBe("undone");
  expect(await tree(spor)).toBe(before);
  // Prepínač modelu (nový /triage/plan) nesie odškrtnutie ďalej.
  await f.success("triage/grant", { root: f.client, confirm: true });
  const again = await f.success("triage/plan", { root: f.client, leaveInPlace: [folder.key] });
  expect(again.leaveInPlace).toEqual([folder.key]);
}, transactionTimeout);

test("archív je predvolene odškrtnutý a nad 100 zaškrtnutých prípadov apply vráti konkrétny kód (fix round 2)", async () => {
  const f = await convertedFixture();
  await mkdir(join(f.client, "Archív"));
  await writeFile(join(f.client, "Archív", "stary.pdf"), "a");
  for (let index = 0; index < 101; index++) { await mkdir(join(f.client, `Vec ${index}`)); await writeFile(join(f.client, `Vec ${index}`, "d.pdf"), String(index)); }
  await f.success("triage/grant", { root: f.client, confirm: true });
  const preview = await f.success("triage/plan", { root: f.client });
  const archive = preview.matters.find((matter: { folder: string }) => matter.folder === "Archív");
  expect(archive).toMatchObject({ left: true });
  expect(preview.leaveInPlace).toEqual([archive.key]);
  const refused = await f.call("triage/apply", { id: preview.id, fingerprint: preview.fingerprint, confirm: true });
  expect({ status: refused.status, code: (await refused.json()).code }).toEqual({ status: 400, code: "triage_too_many_matters" });
}, transactionTimeout);

test("N-A4-2: návrh onboardingu v usporiadanej kancelárii menuje klientov názvom z karty klienta", async () => {
  const f = await convertedFixture();
  const office = join(f.base, "kancelaria");
  for (const client of ["C001-syn-tatran-automatika-s-r-o", "C002-syn-hron"]) await mkdir(join(office, "Klienti", client, "Spisy", "M001-vec"), { recursive: true });
  await writeFile(join(office, "Klienti/C001-syn-tatran-automatika-s-r-o/client.md"), "---\ntype: klient\ntitle: \"SYN Tatran Automatika, s. r. o.\"\n---\n");
  await mkdir(join(office, "Office"));
  await writeFile(join(office, "Office/okf.config"), "client_path: Klienti/*\n");
  const suggestion = await f.success("onboarding/suggest", { root: office });
  const names = (list: { path: string; name: string; title?: string }[]) => list.map(({ path, name, title }) => ({ path, name, title }));
  const expected = [
    { path: "Klienti/C001-syn-tatran-automatika-s-r-o", name: "C001-syn-tatran-automatika-s-r-o", title: "SYN Tatran Automatika, s. r. o." },
    { path: "Klienti/C002-syn-hron", name: "C002-syn-hron", title: undefined },
  ];
  expect(names(suggestion.practiceCandidates)).toEqual(expected);
  expect(suggestion.level).toBe("practice");
  expect(names(suggestion.clients)).toEqual(expected);
  // Klient otvorený priamo.
  expect((await f.success("onboarding/suggest", { root: join(office, "Klienti/C001-syn-tatran-automatika-s-r-o") })).rootTitle).toBe("SYN Tatran Automatika, s. r. o.");
});

/** Zástupná Ollama na loopbacku; ostatné požiadavky idú skutočným `fetch`. */
function fakeOllama(answer: (content: string) => unknown) {
  const original = globalThis.fetch, asked: string[] = [], seen: string[] = [];
  const state = { hold: false };
  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("http://127.0.0.1:11434/")) return original(input, init);
    seen.push(new URL(url).pathname);
    if (url.endsWith("/api/tags")) return Response.json({ models: [{ name: "gemma4:12b-mlx", size: 8e9 }, { name: "velky:cloud", size: 1, remote_host: "https://ollama.com:443" }, { name: "iny-cloud", size: 1 }] });
    if (url.endsWith("/api/generate")) return Response.json({ done: true });
    if (state.hold) await new Promise((_, reject) => {
      const abort = () => reject(new DOMException("aborted", "AbortError"));
      if (init?.signal?.aborted) abort(); else init?.signal?.addEventListener("abort", abort, { once: true });
    });
    const content = String(JSON.parse(String(init?.body)).messages[1].content);
    asked.push(content);
    const value = answer(content);
    return value instanceof Response ? value : Response.json({ message: { content: typeof value === "string" ? value : JSON.stringify(value) } });
  }, { preconnect: original.preconnect });
  stops.push(() => { globalThis.fetch = original; });
  return { asked, seen, state };
}
async function localFixture() {
  const f = await convertedFixture();
  await writeFile(join(f.client, "a.txt"), "Mestský súd Vymyslené Mesto\nUznesenie o nariadení pojednávania zo dňa 1. 2. 2026.");
  await writeFile(join(f.client, "b.txt"), "Interný text bez zaradenia, ktorý model opíše nesprávne.");
  await writeFile(join(f.client, "Vyjadrenie 8C_1_2024.txt"), "Vyjadrenie žalovaného k žalobe vo veci samej, podané súdu.");
  await f.success("triage/grant", { root: f.client, confirm: true });
  const settled = async () => { for (;;) { const { job } = await f.success("triage/local-status", { root: f.client }); if (job?.state !== "running") return job; await Bun.sleep(20); } };
  return { ...f, settled };
}

test("lokálny model: návrh prejde do náhľadu, neoverenú vetu nahradia pravidlá a značka prípadu ostane", async () => {
  const f = await localFixture();
  const ollama = fakeOllama(content => content.includes("a.txt") ? { role: "important_mail", quote: "uznesenie o nariadení   pojednávania" }
    : content.includes("b.txt") ? { role: "research", quote: "Vymyslená veta so značkou 99C 1/2025" }
    : { role: "outputs", quote: "Vyjadrenie žalovaného k žalobe" });
  expect((await f.success("triage/local-models", { root: f.client })).models).toEqual([{ name: "gemma4:12b-mlx", size: 8e9 }]);
  expect((await f.call("triage/local-start", { root: f.client, model: "gemma4:12b-mlx" })).status).toBe(400);
  expect((await f.call("triage/local-start", { root: f.client, model: "velky:cloud", confirm: true })).status).toBe(409);
  expect(ollama.asked).toEqual([]);

  const rules = await f.success("triage/plan", { root: f.client });
  await f.success("triage/local-start", { root: f.client, model: "gemma4:12b-mlx", confirm: true });
  expect(await f.settled()).toMatchObject({ state: "done", classified: 2, total: rules.moves.filter((item: { confidence: string }) => item.confidence !== "high").length + rules.stays.length });
  expect(ollama.asked.some(content => content.includes("odpoved.eml"))).toBe(false);
  expect(ollama.seen.at(-1)).toBe("/api/generate");

  const preview = await f.success("triage/plan", { root: f.client, useModel: true });
  const move = (from: string) => preview.moves.find((item: { from: string }) => item.from === from);
  expect(move("a.txt")).toMatchObject({ role: "important_mail", source: "model", confidence: "medium", reason: "„Uznesenie o nariadení pojednávania“" });
  expect(move("b.txt") ?? { source: "rules" }).toMatchObject({ source: "rules" });
  expect(JSON.stringify(preview)).not.toContain("99C");
  // Prípad zo spisovej značky v názvoch ostáva a dokument zaradený modelom doň patrí.
  expect(preview.matters).toEqual([expect.objectContaining({ caseNumber: "8C 1/2024", documents: 3 })]);
  expect(move("Vyjadrenie 8C_1_2024.txt")).toMatchObject({ role: "outputs", source: "model", matter: preview.matters[0].key });
  // Nič sa nepresunulo, kým advokát nepotvrdí náhľad.
  expect(await exists(join(f.client, "a.txt"))).toBe(true);
}, transactionTimeout);

test("lokálny model: zrušenie, výpadok a AI hranice nič neuložia", async () => {
  const f = await localFixture();
  const ollama = fakeOllama(() => new Response("out of memory", { status: 500 }));
  await f.success("triage/local-start", { root: f.client, model: "gemma4:12b-mlx", confirm: true });
  expect(await f.settled()).toMatchObject({ state: "failed" });
  expect(ollama.asked.length).toBe(3);

  ollama.state.hold = true;
  await f.success("triage/local-start", { root: f.client, model: "gemma4:12b-mlx", confirm: true });
  expect((await f.call("triage/local-start", { root: f.client, model: "gemma4:12b-mlx", confirm: true })).status).toBe(409);
  expect((await f.success("triage/local-cancel", { root: f.client })).job).toMatchObject({ state: "cancelled" });

  await writeAiBoundaries(f.config, true);
  expect((await f.call("triage/local-start", { root: f.client, model: "gemma4:12b-mlx", confirm: true })).status).toBeGreaterThanOrEqual(400);
  expect(ollama.asked.length).toBe(3);
  expect((await f.call("triage/plan", { root: f.client, useModel: true })).status).toBe(409);
}, transactionTimeout);

test("lokálny model: zastavenie servera ukončí bežiaci návrh", async () => {
  const f = await localFixture();
  fakeOllama(() => ({})).state.hold = true;
  await f.success("triage/local-start", { root: f.client, model: "gemma4:12b-mlx", confirm: true });
  await stopLocalTriage(f.config);
  expect(localTriageJob(f.config, f.client)).toMatchObject({ state: "cancelled" });
  expect((await f.call("triage/local-start", { root: f.client, model: "gemma4:12b-mlx", confirm: true })).status).toBe(503);
}, transactionTimeout);
