import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { createAutogramSigning, isSignedRevisionOf, signedCopyName } from "./lawoss-autogram-signing.mjs";

const ORIGINAL = "%PDF-1.7\nSYN obsah\n%%EOF\n";
const SIGNED_TAIL = "\nSYN podpis\n%%EOF\n";

/** Synthetic Autogram: /info plus /sign answered by `onSign`. */
async function fakeAutogram(onSign) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString("utf8") });
      if (req.url === "/info") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ version: "2.9.0", status: "READY" }));
        return;
      }
      onSign(JSON.parse(Buffer.concat(chunks).toString("utf8")), res);
    });
  });
  await new Promise(resolve => server.listen({ port: 0, host: "127.0.0.1" }, () => resolve(undefined)));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return { port: address.port, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

function respondSigned(body, res) {
  const original = Buffer.from(body.document.content, "base64");
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({
    content: Buffer.concat([original, Buffer.from(SIGNED_TAIL)]).toString("base64"),
    mimeType: "application/pdf", signedBy: "CN=SYN Signer", issuedBy: "CN=SYN CA",
  }));
}

async function workspace() {
  const dir = await mkdtemp(path.join(tmpdir(), "lawoss-autogram-syn-"));
  await writeFile(path.join(dir, "SYN zmluva.pdf"), ORIGINAL);
  return dir;
}

test("signed copy names follow Autogram's convention", () => {
  assert.equal(signedCopyName("SYN zmluva.pdf", 0), "SYN zmluva_signed.pdf");
  assert.equal(signedCopyName("SYN zmluva.PDF", 2), "SYN zmluva_signed (2).pdf");
});

test("only an incremental update of the exact sent bytes counts as a signed revision", () => {
  const original = Buffer.from(ORIGINAL);
  assert.equal(isSignedRevisionOf(original, Buffer.concat([original, Buffer.from(SIGNED_TAIL)])), true);
  assert.equal(isSignedRevisionOf(original, original), false);
  assert.equal(isSignedRevisionOf(original, Buffer.from(`${ORIGINAL.replace("obsah", "zmena")}${SIGNED_TAIL}`)), false);
});

test("non-Windows platforms never probe Autogram", async () => {
  let calls = 0;
  const bridge = createAutogramSigning({ platform: "darwin" }, { request: async () => { calls += 1; return null; } });
  assert.deepEqual(await bridge.status(), { installed: false, running: false });
  assert.equal((await bridge.sign({ relativePath: "a.pdf", resolveWorkspace: async () => "/", confirmFile: async () => true })).status, "unavailable");
  assert.equal(calls, 0);
});

test("confirmed PDF is sent as PAdES and stored as a new copy; the original stays", async () => {
  const dir = await workspace();
  const autogram = await fakeAutogram(respondSigned);
  const bridge = createAutogramSigning({ platform: "win32", port: autogram.port, hosts: ["127.0.0.1"] });
  try {
    assert.deepEqual(await bridge.status(), { installed: true, running: true, version: "2.9.0" });
    const input = { relativePath: "SYN zmluva.pdf", resolveWorkspace: async () => dir };
    assert.deepEqual(await bridge.sign({ ...input, confirmFile: async () => false }), { status: "cancelled" });
    assert.equal(autogram.requests.filter(r => r.url === "/sign").length, 0);

    let confirmed;
    assert.deepEqual(await bridge.sign({ ...input, confirmFile: async file => { confirmed = file; return true; } }),
      { status: "signed", relativePath: "SYN zmluva_signed.pdf" });
    assert.equal(path.basename(confirmed), "SYN zmluva.pdf");
    const sign = JSON.parse(autogram.requests.find(r => r.url === "/sign").body);
    assert.equal(sign.payloadMimeType, "application/pdf;base64");
    assert.equal(sign.parameters.level, "PAdES_BASELINE_B");
    assert.equal(Buffer.from(sign.document.content, "base64").toString(), ORIGINAL);
    assert.equal(await readFile(path.join(dir, "SYN zmluva.pdf"), "utf8"), ORIGINAL);
    assert.equal(await readFile(path.join(dir, "SYN zmluva_signed.pdf"), "utf8"), ORIGINAL + SIGNED_TAIL);

    assert.deepEqual(await bridge.sign({ ...input, confirmFile: async () => true }),
      { status: "signed", relativePath: "SYN zmluva_signed (1).pdf" });
  } finally {
    bridge.dispose();
    await autogram.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("user cancellation, foreign output and errors write nothing", async () => {
  const dir = await workspace();
  const answers = [
    (_body, res) => { res.writeHead(204); res.end(); },
    (_body, res) => { res.writeHead(200); res.end(JSON.stringify({ content: Buffer.from(`%PDF-1.7 iné${SIGNED_TAIL}`).toString("base64") })); },
    (_body, res) => { res.writeHead(502); res.end("{}"); },
  ];
  const autogram = await fakeAutogram((body, res) => answers.shift()(body, res));
  const bridge = createAutogramSigning({ platform: "win32", port: autogram.port, hosts: ["127.0.0.1"] });
  const input = { relativePath: "SYN zmluva.pdf", resolveWorkspace: async () => dir, confirmFile: async () => true };
  try {
    assert.equal((await bridge.sign(input)).status, "cancelled");
    assert.equal((await bridge.sign(input)).status, "failed");
    assert.equal((await bridge.sign(input)).status, "failed");
    assert.deepEqual(await readdir(dir), ["SYN zmluva.pdf"]);
  } finally {
    bridge.dispose();
    await autogram.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("paths outside the workspace or non-PDF files are refused before confirmation", async () => {
  const dir = await workspace();
  await writeFile(path.join(dir, "fake.pdf"), "nie je pdf");
  let asked = 0;
  const bridge = createAutogramSigning({ platform: "win32", hosts: [] });
  try {
    for (const relativePath of ["../SYN zmluva.pdf", "fake.pdf", "C:\\x.pdf", "chyba.pdf"]) {
      assert.equal((await bridge.sign({ relativePath, resolveWorkspace: async () => dir, confirmFile: async () => { asked += 1; return true; } })).status, "invalid-file");
    }
    assert.equal(asked, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a stopped Autogram is started through its protocol and a missing one is reported", async () => {
  const dir = await workspace();
  const input = { relativePath: "SYN zmluva.pdf", resolveWorkspace: async () => dir, confirmFile: async () => true };
  const launched = [];
  const missing = createAutogramSigning({ platform: "win32", hosts: [] }, { protocolApp: () => "", launch: async url => launched.push(url) });
  assert.deepEqual(await missing.status(), { installed: false, running: false, version: undefined });
  assert.equal((await missing.sign(input)).status, "unavailable");
  assert.equal(launched.length, 0);

  const autogram = await fakeAutogram(respondSigned);
  let started = false;
  const stopped = createAutogramSigning({ platform: "win32", port: autogram.port, hosts: ["127.0.0.1"] }, {
    protocolApp: () => "Autogram",
    launch: async url => { launched.push(url); started = true; },
    request: async (args) => (started || args.path !== "/info") ? (await import("./lawoss-autogram-signing.mjs")).autogramRequest(args) : null,
    sleep: async () => {},
  });
  try {
    assert.deepEqual(await stopped.status(), { installed: true, running: false, version: undefined });
    assert.equal((await stopped.sign(input)).status, "signed");
    assert.deepEqual(launched, ["autogram://go"]);
  } finally {
    stopped.dispose();
    await autogram.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("duplicate requests are refused while one is waiting for the PIN", async () => {
  const dir = await workspace();
  /** @type {(() => void) | undefined} */
  let finish;
  const autogram = await fakeAutogram((body, res) => { finish = () => respondSigned(body, res); });
  const bridge = createAutogramSigning({ platform: "win32", port: autogram.port, hosts: ["127.0.0.1"] });
  const input = { relativePath: "SYN zmluva.pdf", resolveWorkspace: async () => dir, confirmFile: async () => true };
  try {
    const first = bridge.sign(input);
    while (!finish) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal((await bridge.sign(input)).status, "busy");
    finish?.();
    assert.equal((await first).status, "signed");
  } finally {
    bridge.dispose();
    await autogram.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("quitting LAWOSS interrupts a pending signature without writing", async () => {
  const dir = await workspace();
  /** @type {import("node:http").ServerResponse | undefined} */
  let pending;
  const autogram = await fakeAutogram((_body, res) => { pending = res; });
  const bridge = createAutogramSigning({ platform: "win32", port: autogram.port, hosts: ["127.0.0.1"] });
  try {
    const result = bridge.sign({ relativePath: "SYN zmluva.pdf", resolveWorkspace: async () => dir, confirmFile: async () => true });
    while (!pending) await new Promise(resolve => setTimeout(resolve, 5));
    bridge.dispose();
    assert.equal((await result).status, "interrupted");
    assert.deepEqual(await readdir(dir), ["SYN zmluva.pdf"]);
  } finally {
    pending?.destroy();
    await autogram.close();
    await rm(dir, { recursive: true, force: true });
  }
});
