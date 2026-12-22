import { expect, test } from "bun:test";
import {
  forwardDraft, legalTitleText, mailPaths, matchesFilter, messageTypeKey, parseCachedMailPage, parseContacts, parseMailDetail, parseMailPage,
  parseSyncResult, periodRange, relativeMatterPath, replyDraft, senderTypeKey, suggestMatterTitle, type MailEnvelope,
} from "../src/lawoss/domains/integrations/data-box-mail";
import { previewKind } from "../src/lawoss/domains/integrations/data-box-message";

const envelope: MailEnvelope = {
  id: "9001", annotation: "Usnesení o nákladech řízení", senderName: "Okresní soud Syntetický", senderBoxId: "soud001", senderAddress: "Syntetická 1, Praha",
  senderType: 10, recipientName: "Advokát Zkušební", recipientBoxId: "adv0001", recipientAddress: null, senderRefNumber: "10 C 1/2026-15",
  senderIdent: "10 C 1/2026", recipientRefNumber: "NAS-7", recipientIdent: null, toHands: null, personalDelivery: true, allowSubstDelivery: true,
  legalTitle: { law: "99", year: "1963", sect: "45", par: "1", point: null }, deliveryTime: "2026-04-01T09:00:00.000+02:00",
  acceptanceTime: "2026-04-02T08:15:00.000+02:00", status: 6, statusText: "Doručena", messageType: null, largeVolume: false, attachmentSizeKb: 40,
};

test("the list keeps every envelope field and the local marks, and drops a record without a valid ID", () => {
  const page = parseMailPage({ messages: [{ ...envelope, local: { read: true, process: "vyrizeno" } }, { id: "../x" }, { ...envelope, id: "9002", local: { process: "nonsense" } }], nextOffset: 50 });
  expect(page.nextOffset).toBe(50);
  expect(page.messages.map((row) => [row.id, row.local])).toEqual([["9001", { read: true, process: "vyrizeno" }], ["9002", { read: false, process: "nevyrizeno" }]]);
  expect(page.messages[0]).toMatchObject({ senderAddress: "Syntetická 1, Praha", personalDelivery: true, legalTitle: { law: "99", sect: "45" } });
  expect(() => parseMailPage({ items: [] })).toThrow();
});

test("the detail keeps attachments with their role, the delivery events and unreadable names", () => {
  const detail = parseMailDetail({
    envelope, files: [{ index: 0, name: "usneseni.pdf", mimeType: "application/pdf", metaType: "main", size: 13 }, { index: "x" }],
    unreadableFiles: ["vadna.pdf"], delivery: { events: [{ time: "2026-04-01T09:00:00.000+02:00", description: "EV5: Dodání zprávy" }] }, local: { read: false, process: "nevyrizeno" },
  });
  expect(detail.files).toEqual([{ index: 0, name: "usneseni.pdf", mimeType: "application/pdf", metaType: "main", size: 13 }]);
  expect(detail.events).toEqual([{ time: "2026-04-01T09:00:00.000+02:00", description: "EV5: Dodání zprávy" }]);
  expect(detail.unreadableFiles).toEqual(["vadna.pdf"]);
  expect(parseMailDetail({ envelope, files: [], delivery: null }).events).toBeNull();
});

test("a reply goes back to the sender with Re: once and the reference numbers swapped", () => {
  expect(replyDraft(envelope)).toEqual({
    recipient: "soud001", subject: "Re: Usnesení o nákladech řízení",
    refs: { vaseCisloJednaci: "10 C 1/2026-15", vaseSpisovaZnacka: "10 C 1/2026", naseCisloJednaci: "NAS-7" },
  });
  expect(replyDraft({ ...envelope, annotation: "RE: Výzva" })?.subject).toBe("RE: Výzva");
  expect(replyDraft({ ...envelope, senderBoxId: null })).toBeNull();
});

test("an initiating postal message offers the prepaid reply tied to its reference number", () => {
  expect(replyDraft({ ...envelope, messageType: "I", senderRefNumber: "INIT-2026-1" })).toMatchObject({ messageType: "O", refs: { vaseCisloJednaci: "INIT-2026-1" } });
  expect(replyDraft({ ...envelope, messageType: "A" })?.messageType).toBe("O");
  expect(replyDraft({ ...envelope, messageType: "Y" })?.messageType).toBeUndefined();
});

test("the quick filter ignores case and diacritics across subject, parties, box IDs and reference numbers", () => {
  expect(matchesFilter(envelope, "NAKLAD")).toBe(true);
  expect(matchesFilter(envelope, "SOUD001")).toBe(true);
  expect(matchesFilter(envelope, "1/2026-15")).toBe(true);
  expect(matchesFilter(envelope, "exekuce")).toBe(false);
  expect(matchesFilter(envelope, "  ")).toBe(true);
});

test("labels for the box type, the message type and the legal basis", () => {
  expect(senderTypeKey(10)).toBe("lawoss.datove_schranky.box_type_ovm");
  expect(senderTypeKey(99)).toBeNull();
  expect(messageTypeKey(null)).toBe("lawoss.datove_schranky.type_public");
  expect(messageTypeKey("O")).toBe("lawoss.datove_schranky.type_reply");
  expect(messageTypeKey("Q")).toBeNull();
  expect(legalTitleText(envelope.legalTitle)).toBe("§ 45 odst. 1 zákona č. 99/1963 Sb.");
  expect(legalTitleText(null)).toBeNull();
});

test("mailbox paths encode the box and message and carry the direction", () => {
  const paths = mailPaths("ds-0123456789ab");
  expect(paths.session).toBe("/ds-0123456789ab/posta");
  expect(paths.attachment("9001", "odeslane", 2)).toBe("/ds-0123456789ab/posta/zpravy/9001/prilohy/2?smer=odeslane");
  expect(paths.delivery("9001", "prijate")).toBe("/ds-0123456789ab/posta/zpravy/9001/dorucenka?smer=prijate");
  expect(paths.deliveryPdf("9001", "prijate")).toBe("/ds-0123456789ab/posta/zpravy/9001/dorucenka.pdf?smer=prijate");
  expect(paths.deliveryPdf("9001", "odeslane")).toBe("/ds-0123456789ab/posta/zpravy/9001/dorucenka.pdf?smer=odeslane");
  expect(paths.list("prijate", { od: "2026-11-08" }, 50)).toBe("/ds-0123456789ab/posta/zpravy?smer=prijate&offset=50&limit=50&od=2026-11-08");
  expect(mailPaths("a/b").session).toBe("/a%2Fb/posta");
  expect(paths.cache({ smer: "prijate", vodz: true, offset: 100 })).toContain("offset=100&limit=100&vodz=1");
  expect(periodRange(30, new Date("2026-12-08T10:00:00Z"))).toEqual({ od: "2026-11-08" });
});

test("cached mailbox page, sync result, contacts, and new paths parse cleanly", () => {
  const paths = mailPaths("ds-0123456789ab");
  expect(paths.sync).toBe("/ds-0123456789ab/posta/sync");
  expect(paths.clearCache).toBe("/ds-0123456789ab/posta/cache");
  expect(paths.contacts("soud", 10)).toBe("/ds-0123456789ab/kontakty?q=soud&limit=10");
  expect(paths.cache({ smer: "prijate", dny: 30, q: "vyzva", neprectene: true, nezarazene: true })).toBe(
    "/ds-0123456789ab/posta/cache?smer=prijate&offset=0&limit=100&dny=30&q=vyzva&neprectene=1&nezarazene=1",
  );

  const cached = parseCachedMailPage({
    messages: [{ ...envelope, hasZfo: true, hasDelivery: true, imported: { workspaceId: "ws1", matterPath: "Spisy/A", inputId: "IN-002" }, local: { read: true, process: "vyrizeno" } }],
    total: 1,
    nextOffset: null,
    syncedAt: 1700000000000,
    openUntil: null,
    counts: { total: 1, unread: 0, openProcess: 0, unimported: 0 },
  });
  expect(cached.total).toBe(1);
  expect(cached.syncedAt).toBe(1700000000000);
  expect(cached.messages[0]).toMatchObject({ hasZfo: true, imported: { inputId: "IN-002" } });

  expect(parseSyncResult({ syncedCount: 4, syncedAt: 1700000001000, openUntil: null })).toEqual({
    syncedCount: 4, syncedAt: 1700000001000, openUntil: null, partial: false,
  });
  expect(parseSyncResult({ syncedCount: 500, syncedAt: null, openUntil: null, partial: true })).toEqual({
    syncedCount: 500, syncedAt: null, openUntil: null, partial: true,
  });
  expect(parseCachedMailPage({ messages: [], syncedAt: null, partial: true }).partial).toBe(true);
  expect(parseContacts({ contacts: [{ id: "soud001", name: "Soud", ic: null, type: "OVM", address: "Praha", publicAuthority: true }, { id: "bad" }] })).toHaveLength(1);
});

test("parseCachedMailPage accepts client-folder imports (empty matterPath) and helpers suggest safe titles and paths", () => {
  const cached = parseCachedMailPage({
    messages: [{ ...envelope, imported: { workspaceId: "ws1", matterPath: "", inputId: "IN-001" }, local: { read: false, process: "nevyrizeno" } }],
    total: 1,
    nextOffset: null,
    syncedAt: 1700000000000,
    openUntil: null,
    counts: { total: 1, unread: 1, openProcess: 1, unimported: 0 },
  });
  expect(cached.messages[0]?.imported).toEqual({ workspaceId: "ws1", matterPath: "", inputId: "IN-001" });

  expect(suggestMatterTitle({ ...envelope, annotation: "Výzva: č.j. 10 C/2026 | příloha?" })).toBe("Výzva č.j. 10 C 2026 příloha");
  expect(suggestMatterTitle({ ...envelope, annotation: "   ", senderName: "Městský soud", senderRefNumber: "21 Co 5/2026" })).toBe("Městský soud 21 Co 5 2026");
  expect(suggestMatterTitle({ ...envelope, annotation: null, senderName: null, senderRefNumber: null })).toBe("Datová zpráva 9001");
  expect(suggestMatterTitle({ ...envelope, annotation: "X".repeat(120) }).length).toBe(80);

  expect(relativeMatterPath("/Users/test/Klient", "/Users/test/Klient/Spisy/2026-12 Vec")).toBe("Spisy/2026-12 Vec");
  expect(relativeMatterPath("C:\\Klient\\", "C:\\Klient\\Spisy\\Vec\\")).toBe("Spisy/Vec");
  expect(relativeMatterPath("/Users/test/Klient", "/Users/test/Klient")).toBe("");
  expect(relativeMatterPath("/Users/test/Klient", "/Users/test/Jiny/Spis")).toBeNull();
});

test("previewKind falls back to MIME type when attachment filename lacks an extension", () => {
  expect(previewKind("attachment_without_ext", "application/pdf")).toEqual({ kind: "pdf", type: "application/pdf" });
  expect(previewKind("dokument", "application/pdf; charset=binary")).toEqual({ kind: "pdf", type: "application/pdf" });
  expect(previewKind("obrazek", "image/png")).toEqual({ kind: "image", type: "image/png" });
  expect(previewKind("dopis", "text/xml; charset=utf-8")).toEqual({ kind: "text", type: "text/plain" });
  expect(previewKind("binarka", "application/octet-stream")).toEqual({ kind: "none", type: "" });
});

test("forwardDraft prefixes Fwd: once and prepareForward path matches the forward-prep endpoint", () => {
  expect(forwardDraft(envelope)).toEqual({ subject: "Fwd: Usnesení o nákladech řízení" });
  expect(forwardDraft({ ...envelope, annotation: "Fwd: Usnesení" })).toEqual({ subject: "Fwd: Usnesení" });
  expect(forwardDraft({ ...envelope, annotation: "FW: Příkaz" })).toEqual({ subject: "FW: Příkaz" });
  expect(forwardDraft({ ...envelope, annotation: "Přeposláno: Rozsudek" })).toEqual({ subject: "Přeposláno: Rozsudek" });
  expect(forwardDraft({ ...envelope, annotation: null })).toEqual({ subject: "" });
  expect(forwardDraft({ ...envelope, annotation: "Y".repeat(300) }).subject.length).toBe(255);
  expect(mailPaths("ds-1").prepareForward("9001")).toBe("/ds-1/posta/zpravy/9001/preposlat-priprava");
});
