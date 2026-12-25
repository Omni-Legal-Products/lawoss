import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Actor } from "../../types.js";
import { connectedBox, deliveryZfo, fakeIsds, harness, matter, messageId, messageZfo, PASSWORD, USERNAME, type Harness } from "./test-support/fixtures.js";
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

test("the paged ISDS fixture respects Prague midnight and exact UTC cursor bounds", async () => {
  const isds = fakeIsds();
  const client = isds.clientFor({ environment: "test", username: USERNAME, password: PASSWORD });
  const first = "2026-03-28T23:00:00.001Z";
  isds.sent.push(
    { id: "8100", deliveryTime: "2026-03-28T22:59:59.999Z", acceptanceTime: null },
    { id: "8101", deliveryTime: first, acceptanceTime: null },
    { id: "8102", deliveryTime: "2026-03-29T21:59:59.999Z", acceptanceTime: null },
    { id: "8103", deliveryTime: "2026-03-29T22:00:00.000Z", acceptanceTime: null },
  );
  const list = async (from: string, to: string) =>
    (await client.listMessages({ direction: "sent", from, to })).messages.map((entry) => entry.id);
  expect(await list("2026-03-29", "2026-03-29")).toEqual([messageId("8101"), messageId("8102")]);
  expect(await list("2026-03-29T00:00:00", first)).toEqual([messageId("8101")]);
  expect(await list("2026-03-29T23:59:59.999+02:00", "2026-03-29T23:59:59.999")).toEqual([messageId("8102")]);
});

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
    const pdfReceived = await h.call("GET", posta(box, "/zpravy/9001/dorucenka.pdf?smer=prijate"));
    expect(pdfReceived.status).toBe(200);
    expect(pdfReceived.text.startsWith("%PDF-")).toBe(true);
    // The opened message is kept, so the attachment and ZFO did not download it again.
    expect(h.isds.calls.filter((call) => call.startsWith("downloadSignedMessage"))).toHaveLength(1);
    const pdfSent = await h.call("GET", posta(box, "/zpravy/9001/dorucenka.pdf?smer=odeslane"));
    expect(pdfSent.status).toBe(200);
    expect(pdfSent.text.startsWith("%PDF-")).toBe(true);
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
    expect((await h.call("GET", posta(box, "/cache"), { actor: REMOTE })).status).toBe(401);
    expect((await h.call("POST", posta(box, "/sync"), { actor: REMOTE, body: { smer: "prijate", dny: 30 } })).status).toBe(401);
    expect((await h.call("GET", `/lawoss/datove-schranky/${box}/kontakty`, { actor: REMOTE })).status).toBe(401);
    expect(h.dialogs).toEqual([]);
  } finally { await h.dispose(); }
});

test("delta-sync caches envelopes and contacts, then offline cache, detail, preview, and zero-download import work without ISDS sign-in", async () => {
  const { h, box } = await opened();
  try {
    const spis = await matter(h);
    // Before syncing, cache is empty and never signs in.
    const emptyCache = await h.call("GET", posta(box, "/cache?smer=prijate"));
    expect(emptyCache.status).toBe(200);
    expect(emptyCache.json).toMatchObject({ messages: [], total: 0, openUntil: null });
    expect(signIns(h)).toBe(0);

    // Explicit open + sync fetches envelopes and extracts contacts.
    await h.call("POST", posta(box));
    const synced = await h.call("POST", posta(box, "/sync"), { body: { smer: "prijate", dny: 30 } });
    expect(synced.status).toBe(200);
    expect(synced.json).toMatchObject({ syncedCount: 1 });

    // Single-flight deduplication on concurrent detail requests.
    const [d1, d2] = await Promise.all([
      h.call("GET", posta(box, "/zpravy/9001?smer=prijate")),
      h.call("GET", posta(box, "/zpravy/9001?smer=prijate")),
    ]);
    expect(d1.status).toBe(200);
    expect(d2.status).toBe(200);
    expect(h.isds.calls.filter((c) => c.startsWith("downloadSignedMessage"))).toHaveLength(1);

    // Close the mailbox session; offline cache, detail, attachment, contacts, and cached import still work with 0 ISDS calls.
    await h.call("DELETE", posta(box));
    const callsBeforeOffline = h.isds.calls.length;

    const cachedList = await h.call("GET", posta(box, "/cache?smer=prijate&q=usneseni"));
    expect(await h.call("GET", posta(box, "/cache?smer=prijate&vodz=1"))).toMatchObject({
      status: 200, json: { messages: [], total: 0, counts: { total: 1 } },
    });
    expect(cachedList.status).toBe(200);
    expect(cachedList.json).toMatchObject({
      total: 1,
      openUntil: null,
      messages: [{ id: "9001", hasZfo: true, hasDelivery: true, imported: null }],
    });

    expect((await h.call("GET", posta(box, "/zpravy/9001?smer=prijate"))).status).toBe(200);
    expect((await h.call("GET", posta(box, "/zpravy/9001/dorucenka.pdf?smer=prijate"))).text.startsWith("%PDF-")).toBe(true);
    expect((await h.call("GET", posta(box, "/zpravy/9001/prilohy/1?smer=prijate"))).text).toBe("Poučení");
    expect((await h.call("GET", `/lawoss/datove-schranky/${box}/kontakty?q=okresni`)).json).toMatchObject({
      contacts: [{ id: "soud001", name: "Okresní soud Syntetický" }],
    });

    const imported = await h.call("POST", posta(box, "/zpravy/9001/import"), { body: { workspaceId: "ws_ds", spis, smer: "prijate" } });
    expect(imported.status).toBe(200);
    expect(imported.json).toMatchObject({ status: "imported", inputId: "IN-001" });
    expect(h.isds.calls.length).toBe(callsBeforeOffline);

    const afterImport = await h.call("GET", posta(box, "/cache?smer=prijate"));
    expect(afterImport.json).toMatchObject({
      counts: { unimported: 0 },
      messages: [{ id: "9001", imported: { workspaceId: "ws_ds", matterPath: spis, inputId: "IN-001" } }],
    });

    // Clear cache.
    expect(await h.call("DELETE", posta(box, "/cache"))).toMatchObject({ status: 200, json: { cleared: true } });
    expect((await h.call("GET", posta(box, "/cache?smer=prijate"))).json).toMatchObject({ total: 0 });
  } finally { await h.dispose(); }
});

test("a full five pages stay partial until the next consented sync reaches the last same-time message", async () => {
  const { h, box } = await opened();
  try {
    const deliveryTime = new Date(Date.now() - 3_600_000).toISOString();
    for (let index = 0; index < 501; index += 1) {
      h.isds.received.push({ id: String(10000 + index), deliveryTime, acceptanceTime: deliveryTime });
    }
    const sync = () => h.call("POST", posta(box, "/sync"), { body: { smer: "prijate", dny: 30 } });
    const list = () => h.call("GET", posta(box, "/cache?smer=prijate&limit=1"));
    await h.call("POST", posta(box));
    expect(await sync()).toMatchObject({ status: 200, json: { partial: true, syncedCount: 500, syncedAt: null } });
    expect((await list()).json).toMatchObject({ partial: true, total: 500, syncedAt: null });
    expect(h.isds.listings.map((item) => item.offset)).toEqual([0, 100, 200, 300, 400]);

    h.clock.offsetMs += MAILBOX_SESSION_MS + 1;
    const arrival = new Date(Date.now() + 60_000).toISOString();
    h.isds.received.unshift({ id: "20000", deliveryTime: arrival, acceptanceTime: arrival });
    expect((await sync()).status).toBe(409);
    expect(h.isds.listings).toHaveLength(5);
    await h.call("POST", posta(box));
    h.isds.failNext("listMessages:received", { kind: "network", message: "TimeoutError" });
    expect(await sync()).toMatchObject({ status: 503, json: { code: "data_box_network" } });
    expect((await list()).json).toMatchObject({ partial: true, total: 500, syncedAt: null });
    expect(await sync()).toMatchObject({ status: 200, json: { partial: false, syncedCount: 1 } });
    const continuation = { ...h.isds.listings[0], offset: 500 };
    expect(h.isds.listings.slice(5)).toEqual([continuation, continuation]);
    expect((await list()).json).toMatchObject({ partial: false, total: 501, messages: [{ id: "10500" }] });

    // The arrival cannot shift the pinned window's last offset. It belongs to the next delta.
    expect((await sync()).json).toMatchObject({ partial: true });
    expect((await sync()).json).toMatchObject({ partial: false });
    expect((await list()).json).toMatchObject({ partial: false, total: 502, messages: [{ id: "20000" }] });
  } finally { await h.dispose(); }
});

test("a narrower sync after an offline gap does not mark the missing days as covered", async () => {
  const { h, box } = await opened();
  try {
    const sync = (dny: number) => h.call("POST", posta(box, "/sync"), { body: { smer: "prijate", dny } });
    const day = 86_400_000;
    for (const offset of [-1, 10, 18]) {
      const deliveryTime = new Date(Date.now() + offset * day).toISOString();
      h.isds.received.push({ id: String(9000 + offset), deliveryTime, acceptanceTime: deliveryTime });
    }
    await h.call("POST", posta(box));
    expect((await sync(30)).json).toMatchObject({ syncedCount: 1 });
    h.clock.offsetMs += 20 * day;
    await h.call("POST", posta(box));
    expect((await sync(7)).json).toMatchObject({ syncedCount: 1 });
    await sync(30);
    expect((await h.call("GET", posta(box, "/cache?smer=prijate"))).json).toMatchObject({ total: 3 });
  } finally { await h.dispose(); }
});

test("pending sent mail beyond 5,000 records resumes its own range without advancing the completed watermark", async () => {
  const { h, box } = await opened();
  try {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const oldest = { id: "8001", deliveryTime: ago(8), acceptanceTime: null };
    const waiting = { id: "8002", deliveryTime: ago(6), acceptanceTime: null as string | null };
    h.isds.sent.push(oldest, waiting, { id: "8003", deliveryTime: ago(1), acceptanceTime: ago(1) });
    const sync = () => h.call("POST", posta(box, "/sync"), { body: { smer: "odeslane", dny: 30 } });
    const list = () => h.call("GET", posta(box, "/cache?smer=odeslane"));
    await h.call("POST", posta(box));
    const initial = await sync();
    expect(initial.json).toMatchObject({ partial: false, syncedCount: 3 });
    const before = initial.json && typeof initial.json === "object" && "syncedAt" in initial.json ? initial.json.syncedAt : null;
    expect(before).toBeNumber();
    const between = ago(7);
    h.isds.sent.splice(1, 0, ...Array.from({ length: 4999 }, (_, i) => ({
      id: String(10000 + i), deliveryTime: between, acceptanceTime: between,
    })));
    waiting.acceptanceTime = ago(0);
    h.clock.offsetMs += 60_000;
    expect(await sync()).toMatchObject({ status: 200, json: { partial: true, syncedAt: before } });
    expect((await list()).json).toMatchObject({ partial: true, syncedAt: before });
    expect(await sync()).toMatchObject({ status: 200, json: { partial: false } });
    expect(h.isds.listings.filter((item) => item.limit === 1000).map((item) => item.offset))
      .toEqual([0, 1000, 2000, 3000, 4000, 5000]);
    expect((await list()).json).toMatchObject({ partial: false, total: 3, messages: [
      { id: "8003" }, { id: "8002", acceptanceTime: waiting.acceptanceTime, status: 6 }, { id: "8001", acceptanceTime: null },
    ] });
  } finally { await h.dispose(); }
});

test("syncing sent mail rechecks an older undelivered message after a newer one, and the open detail shows the fresh receipt (#769)", async () => {
  const { h, box } = await opened();
  try {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const older = { id: "8001", deliveryTime: ago(8), acceptanceTime: null as string | null };
    h.isds.sent.push(older, { id: "8002", deliveryTime: ago(1), acceptanceTime: ago(1) });
    h.isds.messages.set("8001", messageZfo("8001", "Podání", [{ name: "podani.pdf", content: "PDF" }], { accepted: false, deliveryTime: older.deliveryTime }));
    h.isds.delivery.set("8001", deliveryZfo("8001", { accepted: null }));
    const sync = () => h.call("POST", posta(box, "/sync"), { body: { smer: "odeslane", dny: 30 } });
    const detail = () => h.call("GET", posta(box, "/zpravy/8001?smer=odeslane"));
    const listings = () => h.isds.calls.filter((call) => call === "listMessages:sent").length;

    await h.call("POST", posta(box));
    await sync();
    expect((await detail()).json).toMatchObject({ envelope: { acceptanceTime: null }, delivery: { events: [{ description: "EV5: Dodání zprávy" }] } });

    const accepted = ago(0);
    older.acceptanceTime = accepted;
    h.isds.delivery.set("8001", deliveryZfo("8001", { accepted }));
    expect((await sync()).status).toBe(200);
    expect((await h.call("GET", posta(box, "/cache?smer=odeslane"))).json).toMatchObject({
      messages: [{ id: "8002" }, { id: "8001", acceptanceTime: accepted, status: 6 }],
    });
    expect((await detail()).json).toMatchObject({
      envelope: { acceptanceTime: accepted, status: 6 },
      delivery: { events: [{ description: "EV5: Dodání zprávy" }, { description: "EV11: Přihlášení oprávněné osoby" }] },
    });

    // Nothing is waiting any more, so the next sync lists only once and the receipt is not fetched again.
    const before = listings(), receipts = h.isds.calls.filter((call) => call.startsWith("downloadSignedDeliveryInfo")).length;
    await sync();
    await detail();
    expect(listings()).toBe(before + 1);
    expect(h.isds.calls.filter((call) => call.startsWith("downloadSignedDeliveryInfo"))).toHaveLength(receipts);

    await h.call("DELETE", posta(box));
    const calls = h.isds.calls.length;
    const spis = await matter(h);
    const imported = await h.call("POST", posta(box, "/zpravy/8001/import"), { body: { workspaceId: "ws_ds", spis, smer: "odeslane" } });
    expect(imported.json).toMatchObject({ status: "imported", inputId: "IN-001" });
    const note = await readFile(join(h.clientDir, spis, "00_K_zarazeni", "IN-001", "zprava.md"), "utf8");
    expect(note).toContain(`**Doručeno:** ${accepted}`);
    expect(note).toContain("**Stav:** Doručena přihlášením");
    expect(h.isds.calls).toHaveLength(calls);
  } finally { await h.dispose(); }
});

test("encrypted message drafts require host access and support save, filtered list, and delete", async () => {
  const { h, box } = await opened();
  try {
    const draft = {
      id: "dr-test01",
      workspaceId: "ws_ds",
      matterPath: "Spisy/2026-001",
      matterTitle: "Testovací spis",
      sender: box,
      recipient: "soud001",
      pickedRecipient: { id: "soud001", name: "Okresní soud Syntetický", ic: null, type: "OVM", address: "Praha", publicAuthority: true },
      subject: "Rozpracované vyjádření",
      files: [{ path: "Spisy/2026-001/vyjadreni.pdf", size: 2048 }],
      refs: { naseCisloJednaci: "RIHA-1/2026" },
      personal: false,
      title: { zakon: "", rok: "", paragraf: "", odstavec: "", pismeno: "" },
      messageType: "",
    };

    expect((await h.call("GET", "/lawoss/datove-schranky/koncepty", { actor: REMOTE })).status).toBe(401);
    expect((await h.call("POST", "/lawoss/datove-schranky/koncepty", { actor: REMOTE, body: draft })).status).toBe(401);

    const saved = await h.call("POST", "/lawoss/datove-schranky/koncepty", { body: draft });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ draft: { id: "dr-test01", subject: "Rozpracované vyjádření" } });

    expect(await h.call("GET", "/lawoss/datove-schranky/koncepty")).toMatchObject({
      status: 200,
      json: { drafts: [{ id: "dr-test01", matterTitle: "Testovací spis" }] },
    });
    expect(await h.call("GET", "/lawoss/datove-schranky/koncepty?workspaceId=ws_ds&spis=Spisy%2F2026-001")).toMatchObject({
      status: 200,
      json: { drafts: [{ id: "dr-test01" }] },
    });
    expect(await h.call("GET", "/lawoss/datove-schranky/koncepty?workspaceId=other")).toMatchObject({
      status: 200,
      json: { drafts: [] },
    });

    expect(await h.call("DELETE", "/lawoss/datove-schranky/koncepty/dr-test01")).toMatchObject({
      status: 200,
      json: { deleted: true },
    });
    expect(await h.call("GET", "/lawoss/datove-schranky/koncepty")).toMatchObject({
      status: 200,
      json: { drafts: [] },
    });
  } finally { await h.dispose(); }
});

test("forward preparation extracts allowed attachments into matter or client folder, works offline from cache, and stays idempotent", async () => {
  const { h, box } = await opened();
  try {
    const spis = "spisy/novak";
    await matter(h, spis);
    await h.call("POST", posta(box));
    expect((await h.call("GET", posta(box, "/zpravy/9001?smer=prijate"))).status).toBe(200);
    await h.call("DELETE", posta(box));

    expect((await h.call("POST", posta(box, "/zpravy/9001/preposlat-priprava"), {
      actor: REMOTE,
      body: { workspaceId: "ws_ds", spis, smer: "prijate" },
    })).status).toBe(401);

    const first = await h.call("POST", posta(box, "/zpravy/9001/preposlat-priprava"), {
      body: { workspaceId: "ws_ds", spis, smer: "prijate" },
    });
    expect(first.status).toBe(200);
    expect(first.json).toEqual({
      files: [
        { path: `${spis}/05_Komunikace/Preposlani_9001/usneseni.pdf`, size: Buffer.byteLength("PDF usnesení") },
        { path: `${spis}/05_Komunikace/Preposlani_9001/poucka.txt`, size: Buffer.byteLength("Poučení") },
      ],
      skipped: [],
      unreadableFiles: [],
    });
    expect(await readFile(join(h.clientDir, spis, "05_Komunikace", "Preposlani_9001", "usneseni.pdf"), "utf8")).toBe("PDF usnesení");
    expect(await readdir(join(h.clientDir, spis))).not.toContain("VSTUPY.md");

    const second = await h.call("POST", posta(box, "/zpravy/9001/preposlat-priprava"), {
      body: { workspaceId: "ws_ds", spis, smer: "prijate" },
    });
    expect(second.status).toBe(200);
    expect(second.json).toEqual(first.json);

    const clientRoot = await h.call("POST", posta(box, "/zpravy/9001/preposlat-priprava"), {
      body: { workspaceId: "ws_ds", spis: "", smer: "prijate" },
    });
    expect(clientRoot.status).toBe(200);
    expect(clientRoot.json).toMatchObject({
      files: [
        { path: "05_Komunikace/Preposlani_9001/usneseni.pdf" },
        { path: "05_Komunikace/Preposlani_9001/poucka.txt" },
      ],
    });
    expect(await readFile(join(h.clientDir, "05_Komunikace", "Preposlani_9001", "poucka.txt"), "utf8")).toBe("Poučení");
  } finally { await h.dispose(); }
});
