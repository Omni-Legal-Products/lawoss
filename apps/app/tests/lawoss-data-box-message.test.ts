import { expect, test } from "bun:test";
import { createLegalworkServerClient, LegalworkServerError } from "../src/app/lib/legalwork-server";
import {
  caseAttachmentEntries,
  confirmedDataBoxSend,
  formatSize,
  EMPTY_LEGAL_TITLE,
  legalTitle,
  liveSearchQuery,
  MESSAGE_LIMIT_BYTES,
  missingReference,
  moveFile,
  ORDINARY_LIMIT_BYTES,
  parseFoundBoxes,
  previewKind,
  recipientQuery,
  totalSize,
  type DataBoxMessage,
} from "../src/lawoss/domains/integrations/data-box-message";

const receipt = {
  state: "sent",
  messageId: "123456789012345",
  record: { note: null, signedCopy: null, problem: null },
};

test("only an affirmative ISDS receipt establishes delivery; uncertain failures never retry", async () => {
  expect(await confirmedDataBoxSend(async () => receipt)).toEqual({
    state: "sent",
    id: receipt.messageId,
    recordProblem: false,
  });
  expect(
    await confirmedDataBoxSend(async () => ({
      ...receipt,
      record: { ...receipt.record, problem: "case file unavailable" },
    })),
  ).toEqual({
    state: "sent",
    id: receipt.messageId,
    recordProblem: true,
  });
  for (const value of [
    null,
    {},
    { ...receipt, messageId: 123 },
    { ...receipt, messageId: "123x" },
    { ...receipt, record: {} },
    { ...receipt, state: "unknown" },
  ]) {
    expect(await confirmedDataBoxSend(async () => value)).toEqual({ state: "unknown" });
  }
  for (const error of [
    new TypeError("disconnected"),
    new LegalworkServerError(400, "data_box_send_denied", ""),
    new LegalworkServerError(503, "unknown", "", { delivery: "unknown" }),
  ]) {
    let calls = 0;
    expect(
      await confirmedDataBoxSend(async () => {
        calls++;
        throw error;
      }),
    ).toEqual({ state: "unknown" });
    expect(calls).toBe(1);
  }
  expect(
    await confirmedDataBoxSend(async () => {
      throw new LegalworkServerError(404, "data_box_recipient_not_found", "", { delivery: "not_sent" });
    }),
  ).toEqual({
    state: "not-sent",
    reason: "lawoss.datove_schranky.refused_recipient",
  });
  expect(
    await confirmedDataBoxSend(async () => {
      throw new LegalworkServerError(422, "data_box_postal_messages_refused", "", { delivery: "not_sent" });
    }),
  ).toEqual({ state: "not-sent", reason: "lawoss.datove_schranky.refused_postal" });
});

test("attachment browsing admits immediate case entries only after the server acknowledges the selected boundary", () => {
  const page = {
    path: "matter/a",
    enforcedWithin: "matter",
    truncated: false,
    entries: [
      { kind: "file", name: "brief.pdf", path: "matter/a/brief.pdf" },
      { kind: "dir", name: "letters", path: "matter/a/letters" },
      { kind: "file", name: "sibling", path: "matter-b/sibling" },
      { kind: "file", name: "../sibling", path: "matter/a/../sibling" },
      { kind: "dir", name: "..", path: "matter/a/.." },
    ],
  } as const;
  const list = { ...page, entries: [...page.entries] };
  expect(caseAttachmentEntries(list, "matter", "matter/a")).toEqual(list.entries.slice(0, 2));
  expect(() => caseAttachmentEntries({ ...list, enforcedWithin: undefined }, "matter", "matter/a")).toThrow();
  expect(() => caseAttachmentEntries(list, "matter", "matter/b")).toThrow();
  expect(() => caseAttachmentEntries({ ...list, path: "matter-2" }, "matter", "matter-2")).toThrow();
  expect(
    caseAttachmentEntries(
      {
        path: "",
        enforcedWithin: "",
        truncated: false,
        entries: [{ kind: "file", name: "a.pdf", path: "a.pdf" }],
      },
      "",
      "",
    ),
  ).toHaveLength(1);
});

test("native send uses one host-authenticated POST to the exact workspace and selected account", async () => {
  const requests: {
    method: string;
    path: string;
    auth: string | null;
    host: string | null;
    body: unknown;
  }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
        auth: request.headers.get("authorization"),
        host: request.headers.get("x-legalwork-host-token"),
        body: await request.json(),
      });
      return Response.json(receipt);
    },
  });
  try {
    const baseUrl = server.url.origin;
    const client = createLegalworkServerClient({
      baseUrl,
      token: "fixture-reader",
      hostToken: "fixture-lawyer",
    });
    expect(createLegalworkServerClient({ baseUrl, token: "fixture-reader" }).hasDataBoxHostAccess).toBe(
      false,
    );
    expect(client.hasDataBoxHostAccess).toBe(true);
    const message: DataBoxMessage = {
      spis: "Case A",
      prijemce: "a1b2c3d",
      vec: "Application",
      prilohy: ["Case A/application.pdf"],
      naseSpisovaZnacka: "A1",
      doVlastnichRukou: true,
    };
    expect(
      await confirmedDataBoxSend(() => client.sendDataBoxMessage("chosen workspace", "box/1", message)),
    ).toEqual({ state: "sent", id: receipt.messageId, recordProblem: false });
    expect(requests).toEqual([
      {
        method: "POST",
        path: "/workspace/chosen%20workspace/datove-schranky/box%2F1/odeslat",
        auth: "Bearer fixture-reader",
        host: "fixture-lawyer",
        body: message,
      },
    ]);
  } finally {
    await server.stop(true);
  }
});

test("the first selected file is the main document and the arrows only swap neighbours", () => {
  const files = [{ path: "a.pdf", size: 1 }, { path: "b.pdf", size: 2 }, { path: "c.docx", size: null }];
  expect(moveFile(files, 1, -1).map((file) => file.path)).toEqual(["b.pdf", "a.pdf", "c.docx"]);
  expect(moveFile(files, 0, -1)).toEqual(files);
  expect(moveFile(files, 2, 1)).toEqual(files);
  expect(totalSize(files)).toEqual({ bytes: 3, complete: false });
  expect(totalSize(files.slice(0, 2))).toEqual({ bytes: 3, complete: true });
});

test("the size meter counts against 100 MB and an ordinary message ends at 20 MB", () => {
  expect(MESSAGE_LIMIT_BYTES).toBe(100 * 1024 * 1024);
  expect(ORDINARY_LIMIT_BYTES).toBe(20 * 1024 * 1024);
  expect(formatSize(MESSAGE_LIMIT_BYTES, "cs")).toBe("100 MB");
  expect(formatSize(18_662, "cs")).toBe("18,2 kB");
  expect(formatSize(512, "en")).toBe("512 B");
});

test("previews: PDF in the PDF view, images and plain text inline, other formats not", () => {
  expect(previewKind("spis/podani.PDF")).toEqual({ kind: "pdf", type: "application/pdf" });
  expect(previewKind("foto.jpg").kind).toBe("image");
  expect(previewKind("sken.tif").kind).toBe("none");
  expect(previewKind("faktura.isdoc").kind).toBe("text");
  expect(previewKind("smlouva.docx").kind).toBe("none");
});

test("the search box understands an IČO, a data box ID or a name", () => {
  expect(recipientQuery("00006947")).toEqual({ ic: "00006947" });
  expect(recipientQuery(" Soud001 ")).toEqual({ dbId: "soud001" });
  expect(recipientQuery("Okresní soud")).toEqual({ nazev: "Okresní soud" });
  expect(recipientQuery("ab")).toBeNull();
  expect(parseFoundBoxes({ boxes: [{ id: "soud001", name: "Soud", ic: null, address: "A", publicAuthority: true }, { id: "../x" }], truncated: true }))
    .toEqual({ boxes: [{ id: "soud001", name: "Soud", ic: null, address: "A", publicAuthority: true }], truncated: true });
  expect(() => parseFoundBoxes({ items: [] })).toThrow();
  expect(liveSearchQuery("ab")).toEqual({ q: "ab" });
  expect(liveSearchQuery("Alfa", "PO")).toEqual({ q: "Alfa", typ: "PO" });
  expect(liveSearchQuery("12345678", "FO")).toEqual({ ic: "12345678", typ: "FO" });
  expect(liveSearchQuery("Soud001")).toEqual({ dbId: "soud001" });
  expect(liveSearchQuery("a")).toBeNull();
  expect(parseFoundBoxes({ boxes: [{ id: "abc1234", name: "ALFA", ic: "123", address: "Praha", publicAuthority: false, type: "PO" }], truncated: false }))
    .toEqual({ boxes: [{ id: "abc1234", name: "ALFA", ic: "123", address: "Praha", publicAuthority: false, type: "PO" }], truncated: false });
});

test("the legal basis is sent only when the act number and year are both filled", () => {
  expect(legalTitle(EMPTY_LEGAL_TITLE)).toBeUndefined();
  expect(legalTitle({ ...EMPTY_LEGAL_TITLE, paragraf: "42" })).toBeNull();
  expect(legalTitle({ ...EMPTY_LEGAL_TITLE, zakon: "99", rok: "63" })).toBeNull();
  expect(legalTitle({ zakon: " 99 ", rok: "1963", paragraf: "42", odstavec: "1", pismeno: "" })).toEqual({ zakon: "99", rok: "1963", paragraf: "42", odstavec: "1" });
});

test("an initiating postal message needs our reference number, a reply needs theirs", () => {
  expect(missingReference("", {})).toBeNull();
  expect(missingReference("I", {})).toBe("I");
  expect(missingReference("I", { naseCisloJednaci: "INIT-1" })).toBeNull();
  expect(missingReference("O", { naseCisloJednaci: "x" })).toBe("O");
  expect(missingReference("O", { vaseCisloJednaci: "INIT-1" })).toBeNull();
  expect(missingReference("E", {})).toBeNull();
});
