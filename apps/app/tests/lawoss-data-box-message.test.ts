import { expect, test } from "bun:test";
import { createLegalworkServerClient, LegalworkServerError } from "../src/app/lib/legalwork-server";
import {
  caseAttachmentEntries,
  confirmedDataBoxSend,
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
