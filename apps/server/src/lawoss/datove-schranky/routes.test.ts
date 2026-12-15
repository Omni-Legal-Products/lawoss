// LAWOSS: správa datových schránok cez HTTP. Syntetické údaje, ISDS je v pamäti (test-support/fixtures.ts).
import { afterEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { Actor } from "../../types.js";
import { writeYoloMode } from "../yolo-mode.js";
import { IsdsFailure } from "./isds-runtime.js";
import { createDataBoxStore } from "./store.js";
import { connectedBox, harness, matter, PASSWORD, USERNAME, type Harness } from "./test-support/fixtures.js";

const open: Harness[] = [];
afterEach(async () => { for (const h of open.splice(0)) { await h.dispose(); await rm(h.root, { recursive: true, force: true }); } });
async function start() { const h = await harness(); h.answer.signIn = "allow"; open.push(h); return h; }
const COLLABORATOR: Actor = { type: "remote", scope: "collaborator" };

test("adding a box verifies the credentials with ISDS first and stores what ownerInfo returned", async () => {
  const h = await start();
  const added = await h.call("POST", "/lawoss/datove-schranky", { body: { label: " Kancelář ", environment: "test", username: USERNAME, password: PASSWORD } });
  expect(added.status).toBe(201);
  expect(added.json).toMatchObject({ account: { label: "Kancelář", environment: "test", username: USERNAME, ownDbId: "adv0001", ownName: "Advokát Zkušební", allowSend: false, credentialState: "ok" } });
  expect(h.isds.calls).toEqual(["ownerInfo"]);
  const listed = await h.call("GET", "/lawoss/datove-schranky");
  expect(listed.json).toMatchObject({ accounts: [{ ownDbId: "adv0001", allowSend: false }] });
  expect(listed.text).not.toContain(PASSWORD);
  expect(added.text).not.toContain(PASSWORD);
  expect(listed.text).not.toContain("password\"");
});

test("credentials ISDS refuses are not saved", async () => {
  const h = await start();
  const refused = await h.call("POST", "/lawoss/datove-schranky", { body: { label: "Kancelář", environment: "test", username: USERNAME, password: "spatne-heslo-123" } });
  expect(refused).toMatchObject({ status: 422, json: { code: "data_box_auth" } });
  expect(refused.text).not.toContain("spatne-heslo-123");
  expect(await h.call("GET", "/lawoss/datove-schranky")).toMatchObject({ json: { accounts: [] } });
});

test("an expired password is reported as such and nothing is saved", async () => {
  const h = await start();
  h.isds.failNext("ownerInfo", { kind: "password_expired", message: "Platnost hesla vypršela" });
  const refused = await h.call("POST", "/lawoss/datove-schranky", { body: { label: "Kancelář", environment: "test", username: USERNAME, password: PASSWORD } });
  expect(refused).toMatchObject({ status: 422, json: { code: "data_box_password_expired" } });
  expect(await h.call("GET", "/lawoss/datove-schranky")).toMatchObject({ json: { accounts: [] } });
});

test("the same box cannot be connected twice, and malformed input is refused before ISDS is asked", async () => {
  const h = await start();
  await connectedBox(h);
  const again = await h.call("POST", "/lawoss/datove-schranky", { body: { label: "Znovu", environment: "test", username: USERNAME, password: PASSWORD } });
  expect(again).toMatchObject({ status: 409, json: { code: "data_box_account_exists" } });
  const before = h.isds.calls.length;
  const invalid = await h.call("POST", "/lawoss/datove-schranky", { body: { label: "X", environment: "staging", username: USERNAME, password: PASSWORD, extra: true } });
  expect(invalid).toMatchObject({ status: 400, json: { code: "data_box_input" } });
  expect(h.isds.calls.length).toBe(before);
});

test("sending is off until switched on, and removing a box forgets it", async () => {
  const h = await start();
  const id = await connectedBox(h);
  const on = await h.call("PATCH", `/lawoss/datove-schranky/${id}`, { body: { allowSend: true } });
  expect(on.json).toMatchObject({ account: { id, allowSend: true } });
  expect(on.text).not.toContain(PASSWORD);
  expect(await h.call("DELETE", `/lawoss/datove-schranky/${id}`)).toMatchObject({ status: 200, json: { removed: true } });
  expect(await h.call("GET", "/lawoss/datove-schranky")).toMatchObject({ json: { accounts: [] } });
  expect(await h.call("DELETE", `/lawoss/datove-schranky/${id}`)).toMatchObject({ status: 404, json: { code: "data_box_account_not_found" } });
  expect(await h.call("PATCH", "/lawoss/datove-schranky/not-an-id", { body: { allowSend: true } })).toMatchObject({ status: 400 });
});

test("a new password is verified against the same box before it replaces the old one", async () => {
  const h = await start();
  const id = await connectedBox(h);
  const wrong = await h.call("PATCH", `/lawoss/datove-schranky/${id}`, { body: { password: "jine-heslo-456" } });
  expect(wrong).toMatchObject({ status: 422, json: { code: "data_box_auth" } });
  // The stored password still works: the refused one did not replace it.
  const listed = await h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/zpravy`, { actor: COLLABORATOR });
  expect(listed.status).toBe(200);
});

test("only the host manages boxes; a client of a workspace sees them without the user name", async () => {
  const h = await start();
  const id = await connectedBox(h);
  for (const [method, path] of [["GET", "/lawoss/datove-schranky"], ["POST", "/lawoss/datove-schranky"], ["DELETE", `/lawoss/datove-schranky/${id}`]] as const) {
    expect((await h.call(method, path, { actor: COLLABORATOR, body: {} })).status).toBe(401);
  }
  const seen = await h.call("GET", "/workspace/ws_ds/datove-schranky", { actor: COLLABORATOR });
  expect(seen.json).toEqual({ accounts: [{ id, label: "Kancelář", environment: "test", ownDbId: "adv0001", ownName: "Advokát Zkušební", allowSend: false, credentialState: "ok" }] });
  expect(seen.text).not.toContain(USERNAME);
});

test("messages are listed by direction and a search needs a criterion", async () => {
  const h = await start();
  const id = await connectedBox(h);
  const received = await h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/zpravy?smer=prijate&od=2026-04-01`, { actor: COLLABORATOR });
  expect(received.json).toMatchObject({ messages: [{ id: "9001", annotation: "Usnesení", sender: "Okresní soud Syntetický", status: "Dodána do schránky adresáta" }], nextOffset: null });
  await h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/zpravy?smer=odeslane`, { actor: COLLABORATOR });
  expect(h.isds.calls.slice(-2)).toEqual(["listMessages:received", "listMessages:sent"]);
  expect((await h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/zpravy?od=vcera`, { actor: COLLABORATOR })).status).toBe(400);
  expect((await h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/hledat`, { actor: COLLABORATOR })).status).toBe(400);
  const found = await h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/hledat?dbId=soud001`, { actor: COLLABORATOR });
  expect(found.json).toMatchObject({ boxes: [{ id: "soud001", name: "Okresní soud Syntetický" }], truncated: false });
});

test("calendar dates are checked before the native sign-in prompt or mailbox operation", async () => {
  const h = await start(), id = await connectedBox(h);
  const list = (query: string) => h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/zpravy?${query}`, { actor: COLLABORATOR });
  for (const query of ["od=1900-02-29", "do=2026-02-31", "do=0000-01-01"]) expect((await list(query)).status).toBe(400);
  expect(h.dialogs).toEqual([]);
  expect(h.isds.calls).toEqual(["ownerInfo"]);
  expect((await list("od=2000-02-29&do=2000-02-29")).status).toBe(200);
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn"]);
  expect(h.isds.calls).toEqual(["ownerInfo", "listMessages:received"]);
});

test("an expired password marks the box and stops further sign-ins until a new password is saved", async () => {
  const h = await start();
  const id = await connectedBox(h);
  const list = () => h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/zpravy`, { actor: COLLABORATOR });
  h.isds.failNext("listMessages:received", { kind: "password_expired", message: "Platnost hesla vypršela" });
  expect(await list()).toMatchObject({ status: 422, json: { code: "data_box_password_expired" } });
  expect(await h.call("GET", "/lawoss/datove-schranky")).toMatchObject({ json: { accounts: [{ credentialState: "password_expired" }] } });
  const asked = h.isds.calls.length;
  expect(await list()).toMatchObject({ status: 422, json: { code: "data_box_password_expired" } });
  expect(h.isds.calls.length).toBe(asked);
  expect(await h.call("PATCH", `/lawoss/datove-schranky/${id}`, { body: { password: PASSWORD } })).toMatchObject({ status: 200, json: { account: { credentialState: "ok" } } });
  expect(await list()).toMatchObject({ status: 200 });
});

test("a box whose password ISDS rejected is not signed in to again until a new password is saved", async () => {
  const h = await start();
  const id = await connectedBox(h);
  const list = () => h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/zpravy`, { actor: COLLABORATOR });
  h.isds.failNext("listMessages:received", { kind: "auth" });
  expect(await list()).toMatchObject({ status: 422, json: { code: "data_box_auth" } });
  const asked = h.isds.calls.length;
  expect(await list()).toMatchObject({ status: 422, json: { code: "data_box_credentials_rejected" } });
  expect(await h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/hledat?dbId=soud001`, { actor: COLLABORATOR })).toMatchObject({ status: 422, json: { code: "data_box_credentials_rejected" } });
  expect(h.isds.calls.length).toBe(asked);
  expect(await h.call("PATCH", `/lawoss/datove-schranky/${id}`, { body: { password: PASSWORD } })).toMatchObject({ status: 200, json: { account: { credentialState: "ok" } } });
  expect(await list()).toMatchObject({ status: 200 });
});

test("a refused login with a password saved over 85 days ago is reported as an expired password", async () => {
  const h = await start();
  const saved = new Date("2026-01-01T00:00:00.000Z");
  const old = createDataBoxStore(h.config, { clientFor: h.isds.clientFor, now: () => saved });
  const account = await old.add({ label: "Kancelář", environment: "test", username: USERNAME, password: PASSWORD });
  const later = createDataBoxStore(h.config, { clientFor: h.isds.clientFor, now: () => new Date("2026-03-30T00:00:00.000Z") });
  h.isds.failNext("listMessages:received", { kind: "auth" });
  const failure = await later.use(account.id, (client) => client.listMessages({ direction: "received" })).catch((error: unknown) => error);
  expect(failure instanceof IsdsFailure && failure.detail.kind).toBe("password_expired");
  expect(await later.list()).toMatchObject([{ credentialState: "password_expired" }]);
  const recent = createDataBoxStore(h.config, { clientFor: h.isds.clientFor, now: () => new Date("2026-01-20T00:00:00.000Z") });
  await recent.update(account.id, { password: PASSWORD });
  h.isds.failNext("listMessages:received", { kind: "auth" });
  const refused = await recent.use(account.id, (client) => client.listMessages({ direction: "received" })).catch((error: unknown) => error);
  expect(refused instanceof IsdsFailure && refused.detail.kind).toBe("auth");
});

test("a stored record the vault cannot accept is an internal error, not the caller's invalid input, and shows none of it", async () => {
  const h = await start();
  h.isds.owner.name = `Advokát ${"Zkušební ".repeat(60)}`;
  const added = await h.call("POST", "/lawoss/datove-schranky", { body: { label: "Kancelář", environment: "test", username: USERNAME, password: PASSWORD } });
  expect(added).toMatchObject({ status: 500, json: { code: "data_box_internal" } });
  expect(added.text).not.toContain("Zkušební");
  expect(added.text).not.toContain("ownName");
  expect(added.text).not.toContain(PASSWORD);
});

test("YOLO still needs fresh native sign-in consent for each read, search and import", async () => {
  const h = await start();
  const id = await connectedBox(h), spis = await matter(h);
  await writeYoloMode(h.config, true);
  const base = `/workspace/ws_ds/datove-schranky/${id}`;
  const list = () => h.call("GET", `${base}/zpravy`, { actor: COLLABORATOR });
  const search = () => h.call("GET", `${base}/hledat?dbId=soud001`, { actor: COLLABORATOR });
  const download = () => h.call("POST", `${base}/zpravy/9001/import`, { actor: COLLABORATOR, body: { spis } });
  h.answer.signIn = "deny";
  expect((await h.call("GET", "/workspace/ws_ds/datove-schranky", { actor: COLLABORATOR })).status).toBe(200);
  expect((await h.call("GET", `${base}/hledat`, { actor: COLLABORATOR })).status).toBe(400);
  expect((await h.call("POST", `${base}/zpravy/9001/import`, { actor: COLLABORATOR, body: { spis: "chybi" } })).status).toBe(404);
  expect(h.dialogs).toEqual([]);
  for (const request of [list, search, download]) {
    expect(await request()).toMatchObject({ status: 403, json: { code: "data_box_sign_in_denied" } });
  }
  expect(h.isds.calls).toEqual(["ownerInfo"]);
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn", "isds.signIn", "isds.signIn"]);
  expect(h.dialogs[0]?.description).toContain("přijaté");
  expect(h.dialogs[1]?.description).toContain("soud001");
  expect(h.dialogs[2]?.description).toContain(spis);
  expect(h.dialogs[2]?.description).toContain("9001");
  h.answer.signIn = "allow";
  expect((await list()).status).toBe(200);
  h.answer.signIn = "deny";
  expect((await list()).status).toBe(403);
  expect(h.isds.calls).toEqual(["ownerInfo", "listMessages:received"]);
});

test("cancelling while native sign-in consent is pending leaves the mailbox untouched", async () => {
  const h = await start(), id = await connectedBox(h);
  const abort = new AbortController();
  h.answer.signIn = async () => { abort.abort(); return "allow"; };
  expect(await h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/zpravy`, { actor: COLLABORATOR, signal: abort.signal }))
    .toMatchObject({ status: 409, json: { code: "host_decision_unavailable" } });
  expect(h.isds.calls).toEqual(["ownerInfo"]);
});

test("changing the selected account during review makes sign-in consent stale", async () => {
  const h = await start(), id = await connectedBox(h);
  h.answer.signIn = async () => {
    await h.call("PATCH", `/lawoss/datove-schranky/${id}`, { body: { label: "Jiný název" } });
    return "allow";
  };
  expect(await h.call("GET", `/workspace/ws_ds/datove-schranky/${id}/zpravy`, { actor: COLLABORATOR }))
    .toMatchObject({ status: 409, json: { code: "host_decision_stale" } });
  expect(h.isds.calls).toEqual(["ownerInfo"]);
});
