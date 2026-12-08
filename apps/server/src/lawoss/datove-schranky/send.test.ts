// LAWOSS: odoslanie datovej zprávy len po natívnom potvrdení. Skutočný HostDecisionPort a ApprovalService,
// natívny dialóg nahrádza funkcia testu, ISDS je v pamäti.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Actor } from "../../types.js";
import { writeYoloMode } from "../yolo-mode.js";
import { advance, parseAccountId, SEND_TRANSITIONS, sendBindingHash, type SendPhase } from "./model.js";
import type { HostDecisionPort } from "../host-decision.js";
import { decisionText, sendDataMessage } from "./send.js";
import { boxId, connectedBox, harness, matter, OWN_BOX, PASSWORD, USERNAME, type Harness } from "./test-support/fixtures.js";

const open: Harness[] = [];
afterEach(async () => { for (const h of open.splice(0)) { await h.dispose(); await rm(h.root, { recursive: true, force: true }); } });
async function start(approvalTimeoutMs?: number) { const h = await harness(approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs }); open.push(h); return h; }

async function prepared(options: { allowSend: boolean; approvalTimeoutMs?: number }) {
  const h = await start(options.approvalTimeoutMs);
  h.answer.signIn = "allow";
  const box = await connectedBox(h, { allowSend: options.allowSend }), spis = await matter(h);
  await mkdir(join(h.clientDir, spis, "04_Vystupy"), { recursive: true });
  await writeFile(join(h.clientDir, spis, "04_Vystupy", "zaloba.pdf"), "PDF žaloba v1");
  await writeFile(join(h.clientDir, spis, "04_Vystupy", "plna-moc.pdf"), "PDF plná moc");
  const body = { spis, prijemce: "soud001", vec: "Žaloba o zaplacení", prilohy: [`${spis}/04_Vystupy/zaloba.pdf`, `${spis}/04_Vystupy/plna-moc.pdf`], naseSpisovaZnacka: "2026-001" };
  const send = (override: Record<string, unknown> = {}) => h.call("POST", `/workspace/ws_ds/datove-schranky/${box}/odeslat`, { body: { ...body, ...override } });
  return { h, box, spis, body, send };
}
function account(value: string) {
  const id = parseAccountId(value);
  if (id === null) throw new Error("Bad fixture account id");
  return id;
}
const sends = (h: Harness) => h.isds.calls.filter((call) => call === "createMessage").length;

test("remote collaborators and owner-scope clients cannot open either send dialog, including in YOLO", async () => {
  const { h, box, body } = await prepared({ allowSend: true });
  await writeYoloMode(h.config, true);
  h.answer.next = "allow";
  const before = [...h.isds.calls];
  const actors: Actor[] = [{ type: "remote", scope: "collaborator" }, { type: "remote", scope: "owner" }];
  for (const actor of actors) {
    expect(await h.call("POST", `/workspace/ws_ds/datove-schranky/${box}/odeslat`, { actor, body }))
      .toMatchObject({ status: 401, json: { code: "unauthorized" } });
  }
  expect(h.dialogs).toEqual([]);
  expect(h.isds.calls).toEqual(before);
  expect(h.isds.created).toEqual([]);
});

test("denying sign-in in YOLO stops even the recipient lookup", async () => {
  const { h, send } = await prepared({ allowSend: true });
  await writeYoloMode(h.config, true);
  h.answer.signIn = "deny";
  h.answer.next = "allow";
  expect(await send()).toMatchObject({ status: 403, json: { code: "data_box_sign_in_denied", details: { delivery: "not_sent" } } });
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn"]);
  expect(h.dialogs[0]?.description).toContain("soud001");
  expect(h.isds.calls).toEqual(["ownerInfo"]);
});

test("a box without „Povolit odesílání“ refuses before any dialog or ISDS call", async () => {
  const { h, send } = await prepared({ allowSend: false });
  h.answer.next = "allow";
  const before = h.isds.calls.length;
  expect(await send()).toMatchObject({ status: 403, json: { code: "data_box_send_disabled" } });
  expect(h.dialogs).toEqual([]);
  expect(h.isds.calls.length).toBe(before);
});

test("the lawyer's native „Povolit“ sends exactly once and leaves a note and the signed copy in the correspondence folder", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  const result = await send();
  expect(result.json).toEqual({ state: "sent", messageId: "7001", record: {
    note: "Spisy/2026-001/05_Komunikace/DS-TEST-odeslano-7001.md", signedCopy: "Spisy/2026-001/05_Komunikace/DS-TEST-odeslano-7001.zfo", problem: null } });
  expect(sends(h)).toBe(1);
  expect(h.isds.created[0]).toMatchObject({ recipient: "soud001", annotation: "Žaloba o zaplacení", senderIdent: "2026-001", personalDelivery: false });
  expect(h.isds.created[0]?.files.map((file) => [file.name, file.mimeType, Buffer.from(file.bytes).toString("utf8")]))
    .toEqual([["zaloba.pdf", "application/pdf", "PDF žaloba v1"], ["plna-moc.pdf", "application/pdf", "PDF plná moc"]]);
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn", "isds.send"]);
  expect(h.dialogs[1]).toMatchObject({ action: "isds.send", paths: [join(h.clientDir, spis, "04_Vystupy", "zaloba.pdf"), join(h.clientDir, spis, "04_Vystupy", "plna-moc.pdf")] });
  expect(h.dialogs[1]?.summary).toContain("soud001 – Okresní soud Syntetický");
  expect(h.dialogs[1]?.description).toContain(`Případ: ${join(h.clientDir, spis)}`);
  expect(h.dialogs[1]?.description).toContain("Věc: Žaloba o zaplacení");
  expect(h.dialogs[1]?.description).toContain("zaloba.pdf, plna-moc.pdf");
  expect(h.dialogs[1]?.description).toContain("Ověření příjemce se už přihlásilo do schránky „Kancelář“; přihlášení doručuje zprávy, které v ní čekají.");
  const folder = join(h.clientDir, spis, "05_Komunikace");
  expect((await readdir(folder)).sort()).toEqual(["DS-TEST-odeslano-7001.md", "DS-TEST-odeslano-7001.zfo"]);
  const note = await readFile(join(folder, "DS-TEST-odeslano-7001.md"), "utf8");
  for (const expected of ["# Odeslaná datová zpráva 7001", "**Příjemce:** Okresní soud Syntetický (soud001)", "**Věc:** Žaloba o zaplacení", "**Naše spisová značka:** 2026-001",
    `\`zaloba.pdf\` — SHA-256 ${createHash("sha256").update("PDF žaloba v1").digest("hex")}`]) expect(note).toContain(expected);
});

test("„Odmítnout“ sends nothing and records nothing", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = "deny";
  expect(await send()).toMatchObject({ status: 403, json: { code: "data_box_send_denied" } });
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn", "isds.send"]);
  expect(sends(h)).toBe(0);
  expect(await readdir(join(h.clientDir, spis))).not.toContain("05_Komunikace");
});

test("an attachment changed while the dialog is open makes the approval stale and nothing is sent", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = async () => { await writeFile(join(h.clientDir, spis, "04_Vystupy", "zaloba.pdf"), "PDF žaloba v2 – jiný obsah"); return "allow"; };
  expect(await send()).toMatchObject({ status: 409, json: { code: "host_decision_stale" } });
  expect(sends(h)).toBe(0);
});

test("an attachment deleted while the dialog is open is stale too", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = async () => { await rm(join(h.clientDir, spis, "04_Vystupy", "plna-moc.pdf")); return "allow"; };
  expect(await send()).toMatchObject({ status: 409, json: { code: "host_decision_stale" } });
  expect(sends(h)).toBe(0);
});

test("switching sending off while the dialog is open wins over „Povolit“", async () => {
  const { h, box, send } = await prepared({ allowSend: true });
  h.answer.next = async () => { await h.call("PATCH", `/lawoss/datove-schranky/${box}`, { body: { allowSend: false } }); return "allow"; };
  expect(await send()).toMatchObject({ status: 403, json: { code: "data_box_send_denied" } });
  expect(sends(h)).toBe(0);
});

test("a dialog nobody answers in time sends nothing", async () => {
  const { h, send } = await prepared({ allowSend: true, approvalTimeoutMs: 40 });
  h.answer.next = () => new Promise(() => {});
  expect(await send()).toMatchObject({ status: 409, json: { code: "host_decision_unavailable" } });
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn", "isds.send"]);
  expect(sends(h)).toBe(0);
});

test("YOLO Mode does not skip the native dialog", async () => {
  const { h, send } = await prepared({ allowSend: true });
  await writeYoloMode(h.config, true);
  h.answer.next = "deny";
  expect(await send()).toMatchObject({ status: 403, json: { code: "data_box_send_denied" } });
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn", "isds.send"]);
  expect(sends(h)).toBe(0);
});

test("the selected case restricts attachments, including other cases of the same workspace", async () => {
  const { h, send } = await prepared({ allowSend: true });
  const otherCase = "Spisy/2026-002";
  await mkdir(join(h.clientDir, otherCase), { recursive: true });
  await writeFile(join(h.clientDir, otherCase, "navrh.pdf"), "Jiný spis");
  h.answer.next = "allow";
  const prilohy = [`${otherCase}/navrh.pdf`];
  expect(await send({ prilohy })).toMatchObject({ status: 400, json: { code: "data_box_attachment_outside", details: { delivery: "not_sent" } } });
  expect(h.dialogs).toEqual([]);
  expect(h.isds.calls).toEqual(["ownerInfo"]);
  // A workspace selected as the matter can select files anywhere beneath its root.
  expect(await send({ spis: ".", prilohy })).toMatchObject({ json: { state: "sent", messageId: "7001" } });
  expect(h.dialogs.map(dialog => dialog.action)).toEqual(["isds.signIn", "isds.send"]);
});

test("attachments outside the client's folder, through a link, of a disallowed type or with secrets are refused before the dialog", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  await writeFile(join(h.root, "cizi.pdf"), "cizí klient");
  await symlink(join(h.root, "cizi.pdf"), join(h.clientDir, spis, "odkaz.pdf"));
  await writeFile(join(h.clientDir, spis, "skript.exe"), "MZ");
  await writeFile(join(h.clientDir, spis, "prazdny.pdf"), "");
  await writeFile(join(h.clientDir, ".env"), "TOKEN=x");
  expect(await send({ prilohy: ["../cizi.pdf"] })).toMatchObject({ status: 400, json: { code: "data_box_attachment_outside" } });
  expect(await send({ prilohy: [join(h.root, "cizi.pdf")] })).toMatchObject({ status: 400, json: { code: "data_box_attachment_outside" } });
  expect(await send({ prilohy: [`${spis}/odkaz.pdf`] })).toMatchObject({ status: 400, json: { code: "data_box_attachment_outside" } });
  expect(await send({ prilohy: [`${spis}/skript.exe`] })).toMatchObject({ status: 400, json: { code: "data_box_attachment_format" } });
  expect(await send({ prilohy: [`${spis}/prazdny.pdf`] })).toMatchObject({ status: 400, json: { code: "data_box_attachment_empty" } });
  expect(await send({ prilohy: [".env"] })).toMatchObject({ status: 403, json: { code: "data_box_attachment_forbidden" } });
  expect(await send({ prilohy: [`${spis}/neni.pdf`] })).toMatchObject({ status: 404, json: { code: "data_box_attachment_missing" } });
  expect(await send({ prilohy: [] })).toMatchObject({ status: 400, json: { code: "data_box_input" } });
  expect(h.dialogs).toEqual([]);
  expect(h.isds.calls).toEqual(["ownerInfo"]);
});

test("attachments over the 100 MB limit of a large-volume message are refused from their sizes, before the dialog", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  await writeFile(join(h.clientDir, spis, "velky-1.pdf"), Buffer.alloc(51 * 1024 * 1024, 1));
  await writeFile(join(h.clientDir, spis, "velky-2.pdf"), Buffer.alloc(50 * 1024 * 1024, 2));
  expect(await send({ prilohy: [`${spis}/velky-1.pdf`, `${spis}/velky-2.pdf`] })).toMatchObject({ status: 413, json: { code: "data_box_too_large" } });
  expect(h.dialogs).toEqual([]);
});

test("a subject or reference with control, line-separator or bidi characters is refused before the dialog", async () => {
  const { h, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  for (const bad of ["Žaloba\nVěc: jiná", "Žaloba\u2028Příjemce: soud002", "Žaloba \u202efdp.exe", "Žaloba\u2066x\u2069", "Žaloba\u0000"]) {
    for (const field of ["vec", "naseCisloJednaci", "naseSpisovaZnacka", "vaseCisloJednaci", "vaseSpisovaZnacka", "kRukam"]) {
      expect(await send({ [field]: bad })).toMatchObject({ status: 400, json: { code: "data_box_input", details: { fields: [field] } } });
    }
  }
  expect(h.dialogs).toEqual([]);
  expect(sends(h)).toBe(0);
});

test("the dialog text cannot be reshaped by the recipient's name or the box label", () => {
  const text = decisionText(
    { id: account("ds-000000000001"), label: "Kancelář\u202e", environment: "production", username: "u", ownDbId: boxId("adv0001"), ownName: null,
      allowSend: true, passwordSavedAt: "2026-01-01T00:00:00.000Z", credentialState: "ok" },
    { matterPath: "/synthetic/case", accountId: account("ds-000000000001"), recipient: boxId("soud001"), recipientName: "Soud\nVěc: podvrh\u2066", annotation: "Žaloba\u2028Příjemce: x",
      references: { senderRefNumber: null, senderIdent: null, recipientRefNumber: null, recipientIdent: null, toHands: "JUDr.\u202eX" },
      flags: { personalDelivery: false }, legalTitle: null, messageType: null, attachments: [{ name: "a\u202efdp.exe", path: "/x", mimeType: "application/pdf", sha256: "00", size: 1, identity: { dev: 1, ino: 1 } }] },
  );
  expect(text.summary).not.toMatch(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  for (const row of text.description.split("\n")) expect(row).not.toMatch(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  expect(text.description.split("\n").filter((row) => row.startsWith("Věc:"))).toEqual(["Věc: Žaloba Příjemce: x"]);
});

test("a second send while one is in progress is refused as busy, without a second dialog", async () => {
  const { h, send } = await prepared({ allowSend: true });
  let release: (answer: "allow" | "deny") => void = () => {};
  h.answer.next = () => new Promise((resolve) => { release = resolve; });
  const first = send();
  while (!h.dialogs.some((dialog) => dialog.action === "isds.send")) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(await send()).toMatchObject({ status: 409, json: { code: "data_box_send_busy", details: { delivery: "not_sent" } } });
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn", "isds.send"]);
  release("allow");
  expect(await first).toMatchObject({ json: { state: "sent" } });
  h.answer.next = "deny";
  expect(await send()).toMatchObject({ status: 403, json: { code: "data_box_send_denied" } });
});

test("a link to another file of the client and a path that resolves into app metadata are refused before the dialog", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  await symlink(join(h.clientDir, spis, "04_Vystupy", "zaloba.pdf"), join(h.clientDir, spis, "odkaz.pdf"));
  await mkdir(join(h.clientDir, ".opencode", "soukrome"), { recursive: true });
  await writeFile(join(h.clientDir, ".opencode", "soukrome", "tajne.pdf"), "interní");
  await symlink(join(h.clientDir, ".opencode", "soukrome"), join(h.clientDir, spis, "slozka"));
  expect(await send({ prilohy: [`${spis}/odkaz.pdf`] })).toMatchObject({ status: 400, json: { code: "data_box_attachment_link" } });
  expect(await send({ prilohy: [`${spis}/slozka/tajne.pdf`] })).toMatchObject({ status: 403, json: { code: "data_box_attachment_forbidden" } });
  expect(h.dialogs).toEqual([]);
  expect(sends(h)).toBe(0);
});

test("only the approved bytes are sent: an attachment changed after the approval is stale", async () => {
  const { h, spis } = await prepared({ allowSend: true });
  const file = join(h.clientDir, spis, "04_Vystupy", "zaloba.pdf");
  const host: HostDecisionPort = {
    readReceipt: async () => null,
    async requestDecision(input) {
      expect(await input.readCurrentBindingHash()).toBe(input.bindingHash);
      return { id: "r1", approvalRequestId: "a1", action: input.action, bindingHash: input.bindingHash, actorRef: "native-host", decidedAt: "2026-04-01T09:00:00.000Z", decision: "allow" };
    },
    async validateReceipt(receipt) { if (receipt.action === "isds.send") await writeFile(file, "PDF podvržená verze"); return true; },
  };
  const box = { id: account("ds-000000000001"), label: "Kancelář", environment: "test" as const, username: USERNAME, ownDbId: boxId(OWN_BOX),
    ownName: null, allowSend: true, passwordSavedAt: "2026-04-01T09:00:00.000Z", credentialState: "ok" as const };
  const outcome = await sendDataMessage({
    host, client: h.isds.clientFor({ environment: "test", username: USERNAME, password: PASSWORD }), account: box, currentAccount: async () => box,
    workspace: { id: "ws_ds", path: h.clientDir },
  }, { spis, prijemce: boxId("soud001"), vec: "Žaloba", prilohy: [`${spis}/04_Vystupy/zaloba.pdf`], doVlastnichRukou: false });
  expect(outcome.phase).toBe("stale");
  expect(sends(h)).toBe(0);
});

test("an unknown recipient needs sign-in consent but never reaches the final send dialog", async () => {
  const { h, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  expect(await send({ prijemce: "nikdo01" })).toMatchObject({ status: 404, json: { code: "data_box_recipient_not_found", details: { delivery: "not_sent" } } });
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn"]);
});

test("a recipient that refuses postal data messages is reported as such, and nothing is sent", async () => {
  const { h, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  h.isds.failNext("findDataBox", { kind: "postal_messages_refused", message: "Do této schránky není možno poslat Poštovní datovou zprávu." });
  expect(await send()).toMatchObject({ status: 422, json: { code: "data_box_postal_messages_refused", details: { delivery: "not_sent" } } });
  expect(h.dialogs.map((dialog) => dialog.action)).toEqual(["isds.signIn"]);
  expect(sends(h)).toBe(0);
});

test("a send ISDS did not confirm is not repeated and says the message may have left", async () => {
  const { h, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  h.isds.failNext("createMessage", { kind: "network", message: "TimeoutError" });
  const result = await send();
  expect(result).toMatchObject({ status: 503, json: { code: "data_box_network", details: { delivery: "unknown" } } });
  expect(sends(h)).toBe(1);
});

test("a send ISDS refused says nothing was sent", async () => {
  const { h, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  h.isds.failNext("createMessage", { kind: "isds", code: "2003", message: "Schránka příjemce je znepřístupněna" });
  const result = await send();
  expect(result).toMatchObject({ status: 502, json: { code: "data_box_isds", details: { delivery: "not_sent" } } });
  expect(sends(h)).toBe(1);
});

test("a SOAP fault after dispatch leaves delivery unknown and never repeats CreateMessage", async () => {
  const { h, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  h.isds.failNext("createMessage", { kind: "soap_fault", code: "soap:Server", message: "Internal failure" });
  expect(await send()).toMatchObject({ status: 502, json: { code: "data_box_isds", details: { delivery: "unknown" } } });
  expect(sends(h)).toBe(1);
});

test("a sent message whose signed copy cannot be fetched still gets its note", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  h.isds.failNext("downloadSignedMessage:sent:7001", { kind: "not_found", message: "Zpráva ještě není dostupná" });
  expect(await send()).toMatchObject({ json: { state: "sent", messageId: "7001", record: { note: "Spisy/2026-001/05_Komunikace/DS-TEST-odeslano-7001.md", signedCopy: null } } });
  expect(await readdir(join(h.clientDir, spis, "05_Komunikace"))).toEqual(["DS-TEST-odeslano-7001.md"]);
});

test("a signed copy ISDS has not delivered yet is fetched again after a short wait", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  h.isds.failNext("downloadSignedMessage:sent:7001", { kind: "not_delivered_yet", message: "Zpráva dosud nebyla dodána do schránky příjemce." }, 2);
  expect(await send()).toMatchObject({ json: { state: "sent", record: { signedCopy: "Spisy/2026-001/05_Komunikace/DS-TEST-odeslano-7001.zfo", problem: null } } });
  expect(h.waits).toEqual([2_000, 4_000]);
  expect((await readdir(join(h.clientDir, spis, "05_Komunikace"))).sort()).toEqual(["DS-TEST-odeslano-7001.md", "DS-TEST-odeslano-7001.zfo"]);
});

test("a signed copy still undelivered after the waits leaves a note that says how to get it later", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  h.isds.failNext("downloadSignedMessage:sent:7001", { kind: "not_delivered_yet", message: "Zpráva dosud nebyla dodána do schránky příjemce." }, 10);
  expect(await send()).toMatchObject({ json: { state: "sent", record: { signedCopy: null, problem: null } } });
  expect(h.waits).toEqual([2_000, 4_000, 8_000]);
  const note = await readFile(join(h.clientDir, spis, "05_Komunikace", "DS-TEST-odeslano-7001.md"), "utf8");
  expect(note).toContain("ISDS ještě nedodal do schránky příjemce");
  expect(note).toContain("importem odeslané zprávy");
});

test("a recipient that refuses postal data messages at dispatch is a refusal, not an unknown result", async () => {
  const { h, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  h.isds.failNext("createMessage", { kind: "postal_messages_refused", message: "Do této schránky není možno poslat Poštovní datovou zprávu." });
  expect(await send()).toMatchObject({ status: 422, json: { code: "data_box_postal_messages_refused", details: { delivery: "not_sent" } } });
});

test("a large message over 20 MB is announced in the dialog and an upload failure before dispatch says nothing was sent", async () => {
  const { h, spis, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  await writeFile(join(h.clientDir, spis, "velky.pdf"), Buffer.alloc(21 * 1024 * 1024, 1));
  h.isds.createFailsBeforeDispatch = { kind: "network", message: "TimeoutError" };
  const result = await send({ prilohy: [`${spis}/velky.pdf`] });
  expect(h.dialogs.find((dialog) => dialog.action === "isds.send")?.description).toContain("Velkoobjemová datová zpráva (VoDZ)");
  expect(result).toMatchObject({ status: 503, json: { code: "data_box_network", details: { delivery: "not_sent" } } });
});

test("the legal basis and an initiating postal message reach ISDS, the dialog and the binding", async () => {
  const { h, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  const result = await send({ naseCisloJednaci: "INIT-2026-1", typZpravy: "I", zmocneni: { zakon: "99", rok: "1963", paragraf: "42", odstavec: "1" } });
  expect(result).toMatchObject({ json: { state: "sent" } });
  expect(h.isds.created.at(-1)).toMatchObject({ messageType: "I", senderRefNumber: "INIT-2026-1", legalTitle: { law: "99", year: "1963", sect: "42", par: "1" } });
  const description = h.dialogs.find((dialog) => dialog.action === "isds.send")?.description ?? "";
  expect(description).toContain("Zmocnění: § 42 odst. 1 zákona č. 99/1963 Sb.");
  expect(description).toContain("Typ zprávy: iniciační poštovní zpráva");
});

test("an initiating postal message without our reference number is refused before the dialog", async () => {
  const { h, send } = await prepared({ allowSend: true });
  h.answer.next = "allow";
  expect(await send({ typZpravy: "I" })).toMatchObject({ status: 400 });
  expect(h.dialogs).toEqual([]);
});

test("the approval is bound to the recipient, the subject, the flags and each attachment's name and content", () => {
  type Bound = Parameters<typeof sendBindingHash>[0];
  const base: Bound = {
    matterPath: "/synthetic/case", accountId: account("ds-000000000001"), recipient: boxId("soud001"), annotation: "Žaloba",
    references: { senderRefNumber: null, senderIdent: null, recipientRefNumber: null, recipientIdent: null, toHands: null },
    flags: { personalDelivery: false }, legalTitle: null, messageType: null, attachments: [{ name: "a.pdf", sha256: "11" }, { name: "b.pdf", sha256: "22" }],
  };
  const hash = (change: Partial<Bound>) => sendBindingHash({ ...base, ...change });
  const original = hash({});
  expect(hash({})).toBe(original);
  for (const change of [
    { matterPath: "/synthetic/other-case" }, { accountId: account("ds-000000000002") }, { recipient: boxId("soud002") }, { annotation: "Žaloba 2" }, { flags: { personalDelivery: true } },
    { references: { ...base.references, toHands: "JUDr. Nová" } }, { references: { ...base.references, senderIdent: "1/2026" } },
    { attachments: [{ name: "a.pdf", sha256: "11" }, { name: "b.pdf", sha256: "23" }] }, { attachments: [{ name: "a.pdf", sha256: "11" }, { name: "c.pdf", sha256: "22" }] },
    { attachments: [{ name: "b.pdf", sha256: "22" }, { name: "a.pdf", sha256: "11" }] }, { attachments: [{ name: "a.pdf", sha256: "11" }] },
    { messageType: "I" as const }, { legalTitle: { law: "99", year: "1963", sect: "42", par: null, point: null } },
  ]) expect(hash(change)).not.toBe(original);
});

test("the send phases allow only the documented steps", () => {
  expect(SEND_TRANSITIONS.awaiting_host_decision).toEqual(["denied", "stale", "sending"]);
  expect(SEND_TRANSITIONS.prepared).toEqual(["awaiting_host_decision"]);
  for (const terminal of ["denied", "stale", "sent", "failed"] as const) expect(SEND_TRANSITIONS[terminal]).toEqual([]);
  const trail: SendPhase[] = ["prepared"];
  expect(() => advance(trail, "sending", "sent")).toThrow();
  advance(trail, "prepared", "awaiting_host_decision");
  expect(trail).toEqual(["prepared", "awaiting_host_decision"]);
});
