import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetReady, downloadModelAsset } from "./models.js";

const roots: string[] = [];
const stopServers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stopServers.splice(0)) await stop();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
const bytes = Buffer.from("verified-model-fixture");
const asset = { name: "model.onnx", url: "https://example.invalid/model", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };

async function modelEndpoint(reply: (response: ServerResponse) => void) {
  let requests = 0;
  const server = createServer((request, response) => {
    if (request.url === "/mcp") { response.end("engine ready"); return; }
    requests++;
    reply(response);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  stopServers.push(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing model fixture port");
  const url = `http://127.0.0.1:${address.port}`;
  return { asset: { ...asset, url: `${url}/model` }, engineUrl: `${url}/mcp`, requests: () => requests };
}

test("model downloads stay isolated from engine requests and reuse verified assets without another download", async () => {
  const root = await mkdtemp(join(tmpdir(), "ocr-model-")); roots.push(root);
  const path = join(root, asset.name), download = await modelEndpoint(response => { response.end(bytes); });
  // Other server tests can still have engine synchronization requests in flight.
  const [, status] = await Promise.all([
    downloadModelAsset(download.asset, path, new AbortController().signal),
    fetch(download.engineUrl).then(response => response.text()),
  ]);
  expect(status).toBe("engine ready");
  expect(await readFile(path)).toEqual(bytes);
  await downloadModelAsset(download.asset, path, new AbortController().signal);
  expect(download.requests()).toBe(1);
  expect((await readdir(root)).sort()).toEqual([asset.name, `${asset.name}.verified.json`]);
});

test("a host download transport receives the bounded abort signal and verified assets are reused", async () => {
  const root = await mkdtemp(join(tmpdir(), "ocr-proxy-")); roots.push(root);
  // LAWOSS: bez spyOn na globálnom fetch (súbežné testy servera); neplatná doména
  // zlyhá, ak by sťahovanie obišlo transport hostiteľa.
  const hosted = { ...asset, url: "https://example.invalid/model" };
  let requests = 0;
  const download = async (url: string, init: { signal: AbortSignal }) => {
    requests++;
    expect(url).toBe(hosted.url);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return new Response(bytes);
  };
  const path = join(root, asset.name);
  await downloadModelAsset(hosted, path, new AbortController().signal, download);
  await downloadModelAsset(hosted, path, new AbortController().signal, download);
  expect(await readFile(path)).toEqual(bytes);
  expect(requests).toBe(1);
});

test("corruption, over-limit streams and cancellation cannot publish a model", async () => {
  const root = await mkdtemp(join(tmpdir(), "ocr-model-")); roots.push(root);
  let reply = (response: ServerResponse) => { response.end("corrupt"); };
  const path = join(root, asset.name), download = await modelEndpoint(response => reply(response));
  await expect(downloadModelAsset(download.asset, path, new AbortController().signal)).rejects.toThrow("checksum");
  // Chunked transfer exercises the streaming limit without a Content-Length header.
  reply = response => { response.write(bytes); response.end(Buffer.alloc(1)); };
  await expect(downloadModelAsset(download.asset, path, new AbortController().signal)).rejects.toThrow("limit");
  const controller = new AbortController(); controller.abort();
  await expect(downloadModelAsset(download.asset, path, controller.signal)).rejects.toThrow();
  expect(download.requests()).toBe(2);
  expect(await readdir(root)).toEqual([]);
});

test("file transfer reports byte progress and mid-transfer cancellation keeps no partial model", async () => {
  const root = await mkdtemp(join(tmpdir(), "ocr-progress-")); roots.push(root);
  const events: number[] = [];
  const transport = async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes.subarray(0, 5)); controller.enqueue(bytes.subarray(5)); controller.close(); },
  }));
  const path = join(root, asset.name);
  await downloadModelAsset(asset, path, new AbortController().signal, transport, (received, total) => {
    expect(total).toBe(bytes.length); events.push(received);
  });
  expect(events).toEqual([0, 5, bytes.length]);
  await rm(path);
  const controller = new AbortController();
  await expect(downloadModelAsset(asset, path, controller.signal, transport, received => {
    if (received > 0) controller.abort();
  })).rejects.toThrow();
  expect(await readdir(root)).toEqual([]);
});

test("a verified model keeps its receipt across restarts and any change to the file forces a new check", async () => {
  const root = await mkdtemp(join(tmpdir(), "ocr-receipt-")); roots.push(root);
  const path = join(root, asset.name);
  await writeFile(path, bytes);
  expect(await assetReady(path, asset)).toBe(true);
  const receipt = JSON.parse(await readFile(`${path}.verified.json`, "utf8"));
  expect(receipt.sha256).toBe(asset.sha256);
  // Same size, other bytes, other modification time: the receipt no longer matches, the bytes are hashed again.
  await writeFile(path, Buffer.alloc(bytes.length, 1));
  const later = new Date((await stat(path)).mtimeMs + 5_000);
  await utimes(path, later, later);
  expect(await assetReady(path, asset)).toBe(false);
});
