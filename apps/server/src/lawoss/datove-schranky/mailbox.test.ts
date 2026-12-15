import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Actor } from "../../types.js";
import { connectedBox, deliveryZfo, harness, matter, messageZfo, type Harness } from "./test-support/fixtures.js";
import { MAILBOX_SESSION_MS } from "./mailbox.js";

const REMOTE: Actor = { type: "remote", scope: "owner" };
const posta = (box: string, rest = "") => `/lawoss/datove-schranky/${box}/posta${rest}`;
const signIns = (h: Harness) => h.isds.calls.filter((call) => call !== "ownerInfo").length;

async function opened() {
  const h = await harness();
  const box = await connectedBox(h);
  h.isds.messages.set("9001", messageZfo("9001", "Usnesení o nákladech", [{ name: "usneseni.pdf", content: "PDF usnesení" }, { name: "poucka.txt", content: "Poučení", mimeType: "text/plain" }]));
  h.isds.delivery.set("9001", deliveryZfo("9001"));
  h.answer.signIn = "allow";
  return { h, box };
}

test("nothing in the mailbox signs in before the lawyer opens it", async () => {
  const { h, box } = await opened();
  try {
    expect(await h.call("GET", posta(box, "/zpravy"))).toMatchObject({ status: 409, json: { code: "data_box_mailbox_closed" } });
    expect(await h.call("GET", posta(box, "/zpravy/9001"))).toMatchObject({ status: 409 });
    expect(signIns(h)).toBe(0);
    expect(h.dialogs).toEqual([]);
  } finally { await h.dispose(); }
});

test("one native consent opens the box for 15 minutes; list, detail, attachments and ZFO need no further dialog", async () => {
  const { h, box } = await opened();
  try {
    const open = await h.call("POST", posta(box));
    expect(open.status).toBe(200);
    expect(h.dialogs).toHaveLength(1);
    expect(h.dialogs[0]).toMatchObject({ action: "isds.signIn" });
    expect(h.dialogs[0]!.description).toContain("na 15 minut");
    expect(h.dialogs[0]!.description).toContain("čekající zprávy doručí");

    const list = await h.call("GET", posta(box, "/zpravy?smer=prijate"));
    expect(list.json).toMatchObject({ messages: [{ id: "9001", senderAddress: "Syntetická 1, Praha", senderType: 10, local: { read: false, process: "nevyrizeno" } }] });

    const detail = await h.call("GET", posta(box, "/zpravy/9001?smer=prijate"));
    expect(detail.json).toMatchObject({
      envelope: { id: "9001", annotation: "Usnesení o nákladech", senderRefNumber: "10 C 1/2026-15", acceptanceTime: "2026-04-02T08:15:00.000+02:00" },
      files: [{ index: 0, name: "usneseni.pdf", metaType: "main", size: 13 }, { index: 1, name: "poucka.txt", mimeType: "text/plain" }],
      delivery: { events: [{ description: "EV5: Dodání zprávy" }, { description: "EV11: Přihlášení oprávněné osoby" }] },
    });

    const attachment = await h.call("GET", posta(box, "/zpravy/9001/prilohy/1?smer=prijate"));
    expect(attachment.text).toBe("Poučení");
    expect(await h.call("GET", posta(box, "/zpravy/9001/prilohy/7?smer=prijate"))).toMatchObject({ status: 404 });
    expect((await h.call("GET", posta(box, "/zpravy/9001/zfo?smer=prijate"))).status).toBe(200);
    expect((await h.call("GET", posta(box, "/zpravy/9001/dorucenka?smer=prijate"))).status).toBe(200);
    // The opened message is kept, so the attachment and ZFO did not download it again.
    expect(h.isds.calls.filter((call) => call.startsWith("downloadSignedMessage"))).toHaveLength(1);
    expect(h.dialogs).toHaveLength(1);
  } finally { await h.dispose(); }
});

test("the session ends after 15 minutes or when the lawyer closes it, and a refused consent opens nothing", async () => {
  const { h, box } = await opened();
  try {
    h.answer.signIn = "deny";
    expect(await h.call("POST", posta(box))).toMatchObject({ status: 403, json: { code: "data_box_sign_in_denied" } });
    expect(await h.call("GET", posta(box, "/zpravy"))).toMatchObject({ status: 409 });

    h.answer.signIn = "allow";
    await h.call("POST", posta(box));
    expect((await h.call("GET", posta(box, "/zpravy"))).status).toBe(200);
    h.clock.offsetMs = MAILBOX_SESSION_MS + 1;
    expect(await h.call("GET", posta(box, "/zpravy"))).toMatchObject({ status: 409 });
    expect(await h.call("GET", posta(box))).toMatchObject({ json: { openUntil: null } });

    await h.call("POST", posta(box));
    await h.call("DELETE", posta(box));
    expect(await h.call("GET", posta(box, "/zpravy"))).toMatchObject({ status: 409 });
  } finally { await h.dispose(); }
});

test("read and settled marks are kept locally per box and message", async () => {
  const { h, box } = await opened();
  try {
    await h.call("POST", posta(box));
    expect(await h.call("PATCH", posta(box, "/zpravy/9001/stav"), { body: { precteno: true, vyrizeni: "vyrizuje-se" } }))
      .toMatchObject({ json: { local: { read: true, process: "vyrizuje-se" } } });
    expect(await h.call("PATCH", posta(box, "/zpravy/9001/stav"), { body: {} })).toMatchObject({ status: 400 });
    expect((await h.call("GET", posta(box, "/zpravy"))).json).toMatchObject({ messages: [{ id: "9001", local: { read: true, process: "vyrizuje-se" } }] });
  } finally { await h.dispose(); }
});

test("saving a message into a case from the open mailbox asks nothing more and registers one input", async () => {
  const { h, box } = await opened();
  try {
    const spis = await matter(h);
    expect(await h.call("POST", posta(box, "/zpravy/9001/import"), { body: { workspaceId: "ws_ds", spis } })).toMatchObject({ status: 409 });
    await h.call("POST", posta(box));
    const first = await h.call("POST", posta(box, "/zpravy/9001/import"), { body: { workspaceId: "ws_ds", spis } });
    expect(first.json).toMatchObject({ status: "imported", inputId: "IN-001" });
    expect(await h.call("POST", posta(box, "/zpravy/9001/import"), { body: { workspaceId: "ws_ds", spis } })).toMatchObject({ json: { status: "already_imported", inputId: "IN-001" } });
    expect(h.dialogs).toHaveLength(1);
    expect((await readFile(join(h.clientDir, spis, "VSTUPY.md"), "utf8")).match(/IN-001/g)?.length).toBeGreaterThan(0);
    expect((await readdir(join(h.clientDir, spis))).sort()).toContain("VSTUPY.md");
  } finally { await h.dispose(); }
});

test("the mailbox belongs to the desktop host; an engine or remote client cannot open or read it", async () => {
  const { h, box } = await opened();
  try {
    expect((await h.call("POST", posta(box), { actor: REMOTE })).status).toBe(401);
    expect((await h.call("GET", posta(box, "/zpravy"), { actor: REMOTE })).status).toBe(401);
    expect(h.dialogs).toEqual([]);
  } finally { await h.dispose(); }
});
