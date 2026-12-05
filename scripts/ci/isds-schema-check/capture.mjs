import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

globalThis.fetch = () => { throw new Error("The synthetic transport must handle every ISDS request"); };
const product = process.argv[2];
const { createIsdsClient, DATA_BOX_TYPES, IsdsFailure } = await import(
  pathToFileURL(resolve(product, "packages/isds/src/index.ts")).href
);

const id = "1234";
const recipient = "abc1234";
const file = { name: "priloha.txt", mimeType: "text/plain", bytes: Buffer.from("synthetic 1") };
const sample = { recipient, annotation: "Syntetický dotaz", files: [file] };
const full = {
  ...sample, senderRefNumber: "P-1", senderIdent: "Sp 1", recipientRefNumber: "P-2", recipientIdent: "Sp 2",
  toHands: "Test", files: [file, { ...file, name: "druha.txt" }], personalDelivery: false, allowSubstDelivery: true,
  legalTitle: { law: "99", year: "1963", sect: "123", par: "2", point: "b" },
};

for (const environment of ["production", "test"]) {
  let label;
  let captured = 0;
  const client = createIsdsClient({
    environment, username: "synthetic", password: "synthetic",
    transport: async ({ url, body, headers }) => {
      const http = new Headers(headers);
      console.log(JSON.stringify({ environment, label, url, body, soapAction: http.get("SOAPAction"), contentType: http.get("Content-Type") }));
      captured++;
      return { status: 401, body: "" };
    },
  });
  const calls = {
    owner: () => client.ownerInfo(),
    received: () => client.listMessages({ direction: "received" }),
    sent: () => client.listMessages({ direction: "sent" }),
    receivedWindow: () => client.listMessages({ direction: "received", from: "2026-10-12", to: "2026-11-02", offset: 7, limit: 10 }),
    sentWindow: () => client.listMessages({ direction: "sent", from: "2026-10-12T03:01:05+02:00", to: "2026-11-02T08:09:10Z", offset: 1, limit: 10 }),
    receivedFrom: () => client.listMessages({ direction: "received", from: "2000-02-29" }),
    sentTo: () => client.listMessages({ direction: "sent", to: "2026-12-01" }),
    receivedDownload: () => client.downloadSignedMessage(id, "received"),
    sentDownload: () => client.downloadSignedMessage(id, "sent"),
    delivery: () => client.downloadSignedDeliveryInfo(id),
    mark: () => client.markDownloaded(id),
    searchId: () => client.findDataBox({ dbId: recipient }),
    searchIc: () => client.findDataBox({ ic: "12345678" }),
    searchName: () => client.findDataBox({ name: "Test & syntéza" }),
    searchType: () => client.findDataBox({ type: "PFO_ADVOK", name: "Test" }),
    minimal: () => client.createMessage(sample),
    populated: () => client.createMessage(full),
    longAnnotation: () => client.createMessage({ ...sample, annotation: "Z".repeat(255) }),
    referenceLimit: () => client.createMessage({ ...sample, recipientRefNumber: "𐄀".repeat(50) }),
    partialFlag: () => client.createMessage({ ...sample, personalDelivery: false }),
    partialTitle: () => client.createMessage({ ...sample, legalTitle: { sect: "§ 2" } }),
  };
  for (const type of DATA_BOX_TYPES) calls["box-" + type] = () => client.findDataBox({ name: "Test", type });
  for (const [name, call] of Object.entries(calls)) {
    label = name;
    const before = captured;
    await assert.rejects(call, (error) => error instanceof IsdsFailure && error.detail.kind === "auth");
    assert.equal(captured, before + 1, name);
  }
  for (const call of [
    () => client.createMessage({ ...full, senderRefNumber: "T".repeat(51) }),
    () => client.createMessage({ ...sample, legalTitle: { year: "unknown" } }),
    () => client.findDataBox({ name: "Test", type: "SYSTEM" }),
    () => client.listMessages({ direction: "received", from: "2026-02-31" }),
    () => client.listMessages({ direction: "sent", to: "2026-01-01T25:59:00Z" }),
    () => client.listMessages({ direction: "received", from: "2026-01-01T10:00:00+14:30" }),
  ]) {
    const before = captured;
    await assert.rejects(call, (error) => error instanceof IsdsFailure && error.detail.kind === "invalid_input");
    assert.equal(captured, before);
  }
}
