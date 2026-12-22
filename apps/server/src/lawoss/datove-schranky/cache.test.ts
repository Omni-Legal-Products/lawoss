import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { syntheticHostConfig } from "../test-support/host-config.js";
import { runtimeDbHandles } from "../../test-support/runtime-db-handles.js";
import { createDataBoxCache, dataBoxCachePath } from "./cache.js";
import { mailboxStatePath } from "./mailbox-state.js";
import { parseAccountId } from "./model.js";
import { boxId, messageId } from "./test-support/fixtures.js";
import type { MessageEnvelope } from "./isds-runtime.js";

const dirs: string[] = [];
const caches: ReturnType<typeof createDataBoxCache>[] = [];

afterEach(async () => {
  for (const cache of caches.splice(0)) cache.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function env(id: string, annotation: string, opts: Partial<MessageEnvelope> = {}): MessageEnvelope {
  return {
    id: messageId(id),
    annotation,
    senderName: "Okresní soud v Ostravě",
    senderBoxId: boxId("soud001"),
    senderAddress: "U Soudu 12, Ostrava",
    senderType: 10,
    recipientName: "JUDr. Jan Novák",
    recipientBoxId: boxId("adv0001"),
    recipientAddress: "Advokátní 9, Praha",
    senderRefNumber: "15 C 42/2026-10",
    senderIdent: "SP-2026-42",
    recipientRefNumber: null,
    recipientIdent: null,
    toHands: "K rukám Mgr. Dvořákové",
    personalDelivery: false,
    allowSubstDelivery: true,
    ambiguousRecipient: null,
    senderOrgUnit: null,
    recipientOrgUnit: null,
    legalTitle: null,
    deliveryTime: "2026-12-10T10:00:00.000+01:00",
    acceptanceTime: "2026-12-10T11:00:00.000+01:00",
    status: 5,
    statusText: "Doručena přihlášením",
    messageType: "V",
    largeVolume: false,
    attachmentSizeKb: 42,
    ...opts,
  };
}

async function setup(options: { maxBlobBytes?: number; now?: () => number } = {}) {
  const { root, config } = await syntheticHostConfig();
  dirs.push(root);
  config.configPath = join(root, "config", "server.json");
  const cache = createDataBoxCache(config, options);
  caches.push(cache);
  const acc = parseAccountId("ds-001122334455")!;
  return { root, config, cache, acc };
}

test("raw sqlite file contains zero plaintext PII, subjects, case paths or attachments", async () => {
  const { config, cache, acc } = await setup();
  const secretSubject = "Vysoce tajná žaloba Novotný s.r.o.";
  const secretSender = "Městský soud v Brně Tajný";
  const secretPayload = "TAJNY-OBSAH-PRILOHY-987654321";
  const secretMatter = "Klienti/Novotny-Tajny-Spis";

  await cache.upsertEnvelopes(acc, "adv0001", "received", [
    env("9101", secretSubject, { senderName: secretSender, senderRefNumber: "99 Co 12/2026" }),
  ]);
  await cache.putBlob(acc, "received", messageId("9101"), "zfo", Buffer.from(secretPayload, "utf8"));
  await cache.markImported(acc, "received", messageId("9101"), {
    workspaceId: "ws_1",
    matterPath: secretMatter,
    inputId: "IN-007",
  });
  await cache.upsertContacts(acc, [{ id: "brno001", name: secretSender, address: "Husova 15, Brno", ic: "12345678", type: "OVM", publicAuthority: true }]);
  await cache.upsertDraft({
    id: "dr-secret01",
    workspaceId: "ws_1",
    matterPath: secretMatter,
    matterTitle: "Tajný případ Novotný",
    sender: acc,
    recipient: "brno001",
    pickedRecipient: { id: "brno001", name: secretSender, ic: "12345678", type: "OVM", address: "Husova 15, Brno", publicAuthority: true },
    subject: "Tajný koncept žaloby Novotný",
    files: [{ path: `${secretMatter}/Koncept_zaloby.pdf`, size: 1024 }],
    refs: { naseCisloJednaci: "99-SECRET" },
    personal: false,
    title: { zakon: "", rok: "", paragraf: "", odstavec: "", pismeno: "" },
    messageType: "",
  });
  cache.close();

  const rawDb = await readFile(dataBoxCachePath(config));
  const rawText = rawDb.toString("utf8");
  expect(rawText).not.toContain(secretSubject);
  expect(rawText).not.toContain(secretSender);
  expect(rawText).not.toContain(secretPayload);
  expect(rawText).not.toContain(secretMatter);
  expect(rawText).not.toContain("IN-007");
  expect(rawText).not.toContain("99 Co 12/2026");
  expect(rawText).not.toContain("Husova 15");
  expect(rawText).not.toContain("Tajný koncept žaloby Novotný");
  expect(rawText).not.toContain("Koncept_zaloby.pdf");
  expect(rawText).not.toContain("99-SECRET");
});

test("encrypted message drafts support upsert, filtered list, get and delete", async () => {
  let clock = 1_700_000_000_000;
  const { cache, acc } = await setup({ now: () => clock });
  const base = {
    sender: acc,
    recipient: "soud001",
    pickedRecipient: { id: "soud001", name: "Okresní soud", ic: null, type: "OVM", address: "Praha", publicAuthority: true },
    files: [{ path: "Spisy/A/podani.pdf", size: 512 }],
    refs: {},
    personal: false,
    title: { zakon: "", rok: "", paragraf: "", odstavec: "", pismeno: "" },
    messageType: "" as const,
  };
  await cache.upsertDraft({ ...base, id: "dr-case-a", workspaceId: "ws_1", matterPath: "Spisy/A", matterTitle: "Případ A", subject: "První koncept" });
  clock += 5000;
  await cache.upsertDraft({ ...base, id: "dr-case-b", workspaceId: "ws_2", matterPath: "Spisy/B", matterTitle: "Případ B", subject: "Druhý koncept" });

  const all = await cache.listDrafts();
  expect(all.map((d) => [d.id, d.subject])).toEqual([
    ["dr-case-b", "Druhý koncept"],
    ["dr-case-a", "První koncept"],
  ]);
  expect((await cache.listDrafts({ workspaceId: "ws_1", matterPath: "Spisy/A" })).map((d) => d.id)).toEqual(["dr-case-a"]);
  expect((await cache.getDraft("dr-case-a"))?.subject).toBe("První koncept");
  expect(await cache.deleteDraft("dr-case-a")).toBe(true);
  expect(await cache.deleteDraft("dr-case-a")).toBe(false);
  expect((await cache.listDrafts()).map((d) => d.id)).toEqual(["dr-case-b"]);
});

test("queryEnvelopes supports diacritic-free search, filters, period window, and accurate counts", async () => {
  let clock = Date.parse("2026-12-15T12:00:00.000Z");
  const { cache, acc } = await setup({ now: () => clock });

  await cache.upsertEnvelopes(acc, "adv0001", "received", [
    env("1001", "Výzva k zaplacení soudního poplatku", { deliveryTime: "2026-12-14T08:00:00.000+01:00", senderRefNumber: "21 C 10/2026-4" }),
    env("1002", "Rozsudek ve věci Novák", { deliveryTime: "2026-12-01T08:00:00.000+01:00", largeVolume: true }),
    env("1003", "Starší usnesení z října", { deliveryTime: "2026-10-01T08:00:00.000+02:00" }),
  ]);
  await cache.setLocalState(acc, "adv0001", messageId("1002"), { read: true, process: "vyrizeno" });
  await cache.markImported(acc, "received", messageId("1002"), { workspaceId: "ws", matterPath: "Spisy/Novak", inputId: "IN-002" });

  const all30 = await cache.queryEnvelopes(acc, { direction: "received", periodDays: 30 });
  expect(all30.total).toBe(2);
  expect(all30.messages.map((m) => String(m.id))).toEqual(["1001", "1002"]);
  expect(all30.counts).toEqual({ total: 2, unread: 1, openProcess: 1, unimported: 1 });

  const search = await cache.queryEnvelopes(acc, { direction: "received", q: "vyzva poplatku ostrave" });
  expect(search.messages.map((m) => String(m.id))).toEqual(["1001"]);

  const unimported = await cache.queryEnvelopes(acc, { direction: "received", unimportedOnly: true });
  expect(unimported.messages.map((m) => String(m.id))).toEqual(["1001", "1003"]);
});

test("a failed schema setup releases its handle before another attempt", async () => {
  const { config, cache } = await setup();
  const path = dataBoxCachePath(config);
  await mkdir(dirname(path), { recursive: true });
  const invalid = new Database(path, { create: true });
  try {
    invalid.exec("CREATE TABLE ds_envelopes (unexpected TEXT)");
  } finally {
    invalid.close();
  }
  await expect(cache.listDrafts()).rejects.toThrow("no such column");
  expect(await runtimeDbHandles(await realpath(path))).toBe(0);
  await rm(path);
  expect(await cache.listDrafts()).toEqual([]);
});

test("VoDZ is filtered before pagination, including a sole match at position 101", async () => {
  const { cache, config, acc } = await setup();
  await cache.upsertEnvelopes(acc, "adv0001", "received", Array.from({ length: 101 }, (_, n) =>
    env(String(1000 + n), n === 0 ? "Velká výzva" : "Oznámení", { largeVolume: n === 0 })));
  const first = await cache.queryEnvelopes(acc, { direction: "received" });
  expect(first.nextOffset).toBe(100);
  expect(first.messages.every((row) => !row.largeVolume)).toBe(true);
  const query = { direction: "received", largeVolumeOnly: true } as const;
  expect(await cache.queryEnvelopes(acc, query)).toMatchObject({
    messages: [{ id: "1000" }], total: 1, nextOffset: null, counts: { total: 101 },
  });
  cache.close();
  const reopened = createDataBoxCache(config);
  caches.push(reopened);
  expect((await reopened.queryEnvelopes(acc, { ...query, q: "velka vyzva" })).total).toBe(1);
  expect((await reopened.queryEnvelopes(acc, { ...query, q: "oznameni" })).total).toBe(0);
});

test("page boundaries keep equal timestamps in stable order through filtered and pending scans", async () => {
  const { cache, acc } = await setup();
  await cache.upsertEnvelopes(acc, "adv0001", "sent", Array.from({ length: 301 }, (_, n) =>
    env(String(1000 + n), n % 2 === 0 ? "Velká výzva" : "Oznámení", { acceptanceTime: null })));
  const page = await cache.queryEnvelopes(acc, { direction: "sent", q: "velka vyzva", offset: 100 });
  expect(page.total).toBe(151);
  expect(page.nextOffset).toBeNull();
  expect(page.messages.map((row) => row.id)).toEqual(Array.from({ length: 51 }, (_, n) => messageId(String(1100 - 2 * n))));
  expect(new Set((await cache.undeliveredSent(acc)).map((item) => item.id)).size).toBe(301);
});

test("repeated queries observe committed changes from another cache and preserve local flags", async () => {
  const { cache, config, acc } = await setup();
  await cache.upsertEnvelopes(acc, "adv0001", "received", [env("3001", "Původní")]);
  expect((await cache.queryEnvelopes(acc, { direction: "received", q: "puvodni" })).total).toBe(1);
  const other = createDataBoxCache(config);
  caches.push(other);
  const id = messageId("3001");
  await other.setLocalState(acc, "adv0001", id, { read: true });
  await other.putBlob(acc, "received", id, "zfo", new Uint8Array([5]));
  await other.markImported(acc, "received", id, { workspaceId: "ws", matterPath: "Spisy/A", inputId: "IN-001" });
  await other.upsertEnvelopes(acc, "adv0001", "received", [env("3001", "Nová výzva")]);
  expect((await cache.queryEnvelopes(acc, { direction: "received", q: "nova vyzva" })).messages).toMatchObject([
    { id: "3001", local: { read: true }, hasZfo: true, imported: { inputId: "IN-001" } },
  ]);
  expect((await cache.getLocalStates(acc, "adv0001", [id]))[id]?.read).toBe(true);
});

test("LRU eviction enforces maxBlobBytes and preserves envelopes", async () => {
  let clock = 1_000;
  const { cache, acc } = await setup({ maxBlobBytes: 120, now: () => clock });
  await cache.upsertEnvelopes(acc, "adv0001", "received", [
    env("2001", "První"),
    env("2002", "Druhá"),
    env("2003", "Třetí"),
  ]);

  clock = 1_000;
  await cache.putBlob(acc, "received", messageId("2001"), "zfo", new Uint8Array(60).fill(1));
  clock = 2_000;
  await cache.putBlob(acc, "received", messageId("2002"), "zfo", new Uint8Array(60).fill(2));
  // Touch 2001 so 2002 becomes LRU.
  clock = 3_000;
  expect(await cache.getBlob(acc, "received", messageId("2001"), "zfo")).not.toBeNull();
  clock = 4_000;
  await cache.putBlob(acc, "received", messageId("2003"), "zfo", new Uint8Array(60).fill(3));

  expect(await cache.getBlob(acc, "received", messageId("2002"), "zfo")).toBeNull();
  expect(await cache.getBlob(acc, "received", messageId("2001"), "zfo")).not.toBeNull();
  expect(await cache.getBlob(acc, "received", messageId("2003"), "zfo")).not.toBeNull();

  const queried = await cache.queryEnvelopes(acc, { direction: "received" });
  expect(queried.total).toBe(3);
  const byId = Object.fromEntries(queried.messages.map((m) => [m.id, m]));
  expect(byId["2001"]?.hasZfo).toBe(true);
  expect(byId["2002"]?.hasZfo).toBe(false);
  expect(byId["2003"]?.hasZfo).toBe(true);
});

test("legacy datove-schranky-posta.json states are migrated without modifying the legacy file", async () => {
  const { config } = await setup();
  const legacyFile = mailboxStatePath(config);
  await mkdir(dirname(legacyFile), { recursive: true });
  const legacyContent = JSON.stringify({
    version: 1,
    entries: {
      "adv0001:3001": { read: true, process: "vyrizuje-se" },
    },
  });
  await writeFile(legacyFile, legacyContent, "utf8");

  const cache2 = createDataBoxCache(config);
  caches.push(cache2);
  const acc = parseAccountId("ds-aabbccddeeff")!;
  await cache2.upsertEnvelopes(acc, "adv0001", "received", [env("3001", "Migrovaná zpráva")]);

  const res = await cache2.queryEnvelopes(acc, { direction: "received" });
  expect(res.messages[0]?.local).toEqual({ read: true, process: "vyrizuje-se" });
  expect(await readFile(legacyFile, "utf8")).toBe(legacyContent);
});

test("unfinished sync ranges survive a restart and are cleared independently of other mailboxes", async () => {
  const { config, cache, acc } = await setup();
  await cache.upsertEnvelopes(acc, "adv0001", "sent", [env("3002", "Zachovat zprávu")]);
  const legacy = new Database(dataBoxCachePath(config));
  try {
    legacy.query("INSERT INTO ds_sync_watermarks VALUES (?, 'sent', 110, 100, 50)").run(acc);
  } finally {
    legacy.close();
  }
  expect(await cache.getWatermark(acc, "sent")).toBeNull();
  expect(await cache.queryEnvelopes(acc, { direction: "sent" })).toMatchObject({ total: 1, syncedAt: null });
  const listing = { from: "2026-03-01", to: "2026-04-01", days: 30, startedAt: 123, offset: 500, newestDeliveryTs: 120 };
  const recheck = { from: "2026-02-01", to: "2026-02-28", offset: 5000 };
  const mark = { lastSyncedAt: null, newestDeliveryTs: null, oldestDeliveryTs: null, listing, recheck };
  await cache.setWatermark(acc, "sent", mark);
  cache.close();
  const reopened = createDataBoxCache(config);
  caches.push(reopened);
  expect(await reopened.getWatermark(acc, "sent")).toEqual(mark);
  expect(await reopened.queryEnvelopes(acc, { direction: "sent" })).toMatchObject({ partial: true, syncedAt: null });
  expect(await reopened.getWatermark(acc, "received")).toBeNull();
  await reopened.setWatermark(acc, "sent", { ...mark, lastSyncedAt: 140, listing: null, recheck: null });
  expect(await reopened.queryEnvelopes(acc, { direction: "sent" })).toMatchObject({ partial: false, syncedAt: 140 });
  await reopened.wipeAccount(acc);
  expect(await reopened.getWatermark(acc, "sent")).toBeNull();
});

test("contacts search and wipeAccount clean all account rows", async () => {
  const { cache, acc } = await setup();
  await cache.upsertEnvelopes(acc, "adv0001", "received", [env("4001", "A")]);
  await cache.putBlob(acc, "received", messageId("4001"), "zfo", new Uint8Array([1, 2, 3]));
  await cache.upsertContacts(acc, [
    { id: "osbrno1", name: "Městský soud v Brně", address: "Polní 994, Brno", publicAuthority: true },
    { id: "kspraha", name: "Krajský soud v Praze", address: "Náměstí Kinských 5, Praha", publicAuthority: true },
  ]);
  await cache.upsertContacts(acc, [{ id: "osbrno1", name: "Městský soud v Brně" }]);

  const found = await cache.searchContacts(acc, "brne");
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ id: "osbrno1", hitCount: 2, publicAuthority: true });

  await cache.wipeAccount(acc);
  expect((await cache.queryEnvelopes(acc, { direction: "received" })).total).toBe(0);
  expect(await cache.getBlob(acc, "received", messageId("4001"), "zfo")).toBeNull();
  expect(await cache.searchContacts(acc, "")).toEqual([]);
});

const NODE = Bun.which("node");
test.skipIf(!NODE)("cache works under Node 24 node:sqlite runtime", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "isds-cache-node-"));
  dirs.push(workDir);
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "cache.ts")],
    outdir: workDir,
    target: "node",
    format: "esm",
    naming: "cache.mjs",
    external: ["bun:sqlite", "node:sqlite"],
  });
  expect(built.success).toBe(true);
  const runner = join(workDir, "run.mjs");
  await writeFile(
    runner,
    `
    import { createDataBoxCache } from "./cache.mjs";
    const cache = createDataBoxCache({ configPath: ${JSON.stringify(join(workDir, "cfg", "server.json"))} });
    const acc = "ds-001122334455";
    await cache.upsertEnvelopes(acc, "adv0001", "received", [{
      id: "8001", annotation: "Node 24 test", senderName: "Soud", senderBoxId: "soud001",
      senderAddress: null, senderType: null, recipientName: "Adv", recipientBoxId: "adv0001",
      recipientAddress: null, senderRefNumber: "1 C 2/2026", senderIdent: null,
      recipientRefNumber: null, recipientIdent: null, toHands: null, personalDelivery: null,
      allowSubstDelivery: null, legalTitle: null, deliveryTime: "2026-12-10T10:00:00.000+01:00",
      acceptanceTime: null, status: 4, statusText: null, messageType: null, largeVolume: false, attachmentSizeKb: 1
    }]);
    await cache.putBlob(acc, "received", "8001", "zfo", new Uint8Array([9, 8, 7]));
    const q = await cache.queryEnvelopes(acc, { direction: "received", q: "node 24" });
    const blob = await cache.getBlob(acc, "received", "8001", "zfo");
    cache.close();
    process.stdout.write(JSON.stringify({ total: q.total, hasZfo: q.messages[0]?.hasZfo, blobLen: blob?.byteLength }));
  `,
    "utf8",
  );
  const run = spawnSync(NODE!, [runner], { encoding: "utf8", timeout: 30_000 });
  expect(run.stderr).toBe("");
  expect(JSON.parse(run.stdout)).toEqual({ total: 1, hasZfo: true, blobLen: 3 });
}, 60_000);
