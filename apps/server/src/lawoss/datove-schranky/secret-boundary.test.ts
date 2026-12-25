// LAWOSS: heslo datovej schránky neopustí proces servera. Po celej ceste (pridanie, zoznam, import, odoslanie,
// zamietnutie, chyby) sa syntetické heslo nesmie nájsť v odpovediach, výpisoch, na disku mimo šifrovaného
// trezoru, v potvrdeniach hostiteľa, v nastaveniach enginu ani v prostredí procesu.
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withoutServerCredentials } from "../engine-credentials.js";
import { oauthVaultPath } from "../../file-storage/oauth/vault.js";
import { runtimeDbPath } from "../../runtime-db.js";
import type { Actor } from "../../types.js";
import { agentAccount, publicAccount, storedAccountSchema } from "./model.js";
import { createDataBoxStore } from "./store.js";
import { connectedBox, harness, matter, messageZfo, PASSWORD, USERNAME, type Harness } from "./test-support/fixtures.js";

const open: Harness[] = [];
afterEach(async () => { for (const h of open.splice(0)) { await h.dispose(); await rm(h.root, { recursive: true, force: true }); } });
const COLLABORATOR: Actor = { type: "remote", scope: "collaborator" };

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map((entry) => entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]))).flat();
}

test("the data box password stays inside the server process", async () => {
  const h = await harness();
  h.answer.signIn = "allow";
  open.push(h);
  const logged: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => spyOn(console, level).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(String).join(" ")); }));
  const responses: string[] = [];
  const call: Harness["call"] = async (...input) => { const result = await h.call(...input); responses.push(result.text); return result; };
  try {
    await call("POST", "/lawoss/datove-schranky", { body: { label: "Špatné", environment: "test", username: USERNAME, password: `${PASSWORD}-spatne` } });
    const box = await connectedBox({ ...h, call }, { allowSend: true });
    const spis = await matter(h);
    await call("GET", "/lawoss/datove-schranky");
    await call("GET", "/workspace/ws_ds/datove-schranky", { actor: COLLABORATOR });
    await call("PATCH", `/lawoss/datove-schranky/${box}`, { body: { password: PASSWORD } });
    await call("PATCH", `/lawoss/datove-schranky/${box}`, { body: { password: PASSWORD, neznamy: PASSWORD } });
    h.isds.messages.set("9001", messageZfo("9001", "Usnesení", [{ name: "a.pdf", content: "A" }]));
    await call("POST", `/workspace/ws_ds/datove-schranky/${box}/zpravy/9001/import`, { actor: COLLABORATOR, body: { spis } });
    h.isds.failNext("listMessages:received", { kind: "isds", code: "9999", message: "Interní chyba ISDS" });
    await call("GET", `/workspace/ws_ds/datove-schranky/${box}/zpravy`, { actor: COLLABORATOR });
    await mkdir(join(h.clientDir, spis, "04_Vystupy"), { recursive: true });
    await writeFile(join(h.clientDir, spis, "04_Vystupy", "podani.pdf"), "PDF");
    const send = { spis, prijemce: "soud001", vec: "Podání", prilohy: [`${spis}/04_Vystupy/podani.pdf`] };
    h.answer.next = "deny";
    await call("POST", `/workspace/ws_ds/datove-schranky/${box}/odeslat`, { body: send });
    h.answer.next = "allow";
    const sent = await call("POST", `/workspace/ws_ds/datove-schranky/${box}/odeslat`, { body: send });
    expect(sent.json).toMatchObject({ state: "sent" });
    h.isds.failNext("createMessage", { kind: "auth" });
    await call("POST", `/workspace/ws_ds/datove-schranky/${box}/odeslat`, { body: send });
  } finally { for (const spy of spies) spy.mockRestore(); }

  // The positive control: the journey above really stored and used the password.
  expect((await createDataBoxStore(h.config, { clientFor: h.isds.clientFor }).list())).toHaveLength(1);
  expect(h.isds.calls).toContain("createMessage");

  for (const text of [...responses, ...logged, JSON.stringify(h.dialogs)]) expect(text.includes(PASSWORD)).toBe(false);

  const vault = oauthVaultPath(h.config);
  const onDisk = await filesUnder(h.root);
  expect(onDisk).toContain(vault);
  expect(onDisk).toContain(runtimeDbPath(h.config));
  const needles = [Buffer.from(PASSWORD, "utf8"), Buffer.from(PASSWORD, "utf16le"), Buffer.from(Buffer.from(PASSWORD).toString("base64")), Buffer.from(Buffer.from(`${USERNAME}:${PASSWORD}`).toString("base64"))];
  for (const path of onDisk) {
    const bytes = await readFile(path);
    for (const needle of needles) expect([path, bytes.includes(needle)]).toEqual([path, false]);
  }

  expect(Object.values(process.env).some((value) => value?.includes(PASSWORD) === true)).toBe(false);
  expect(Object.values(withoutServerCredentials({ ...process.env })).some((value) => value?.includes(PASSWORD) === true)).toBe(false);
});

test("neither projection of a stored account carries the password", () => {
  const stored = storedAccountSchema.parse({
    id: "ds-0123456789ab", label: "Kancelář", environment: "production", username: USERNAME, password: PASSWORD, ownDbId: "adv0001", ownName: null,
    allowSend: true, passwordSavedAt: "2026-11-01T10:00:00.000Z", credentialState: "ok",
  });
  const settings = publicAccount(stored), agent = agentAccount(settings);
  expect(JSON.stringify([settings, agent])).not.toContain(PASSWORD);
  expect(Object.keys(settings)).not.toContain("password");
  expect(Object.keys(agent).sort()).toEqual(["allowSend", "credentialState", "environment", "id", "label", "ownDbId", "ownName"]);
});
