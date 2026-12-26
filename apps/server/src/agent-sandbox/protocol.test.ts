import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import { encodeFrame, FrameDecoder } from "./protocol.js";

test("fragmented and coalesced frames preserve binary files, Unicode and request identities", () => {
  const bytes = randomBytes(128 * 1024);
  const messages = [
    { protocol: 5 },
    { run: "a".repeat(32), payload: { event: "filesystem", id: "b".repeat(32), request: { op: "write", handle: 3, offset: 17, data: bytes } } },
    { op: "reply", run: "c".repeat(32), payload: { id: "d".repeat(32), response: { result: bytes } } },
    { op: "reply", run: "c".repeat(32), payload: { id: "d".repeat(32), response: { result: Buffer.alloc(0) } } },
    { run: "e".repeat(32), payload: { event: "request", request: { url: "https://example.com/Ä", bodyBase64: "AAEC" } } },
  ];
  const wire = Buffer.concat(messages.map(encodeFrame));
  const received: unknown[] = [], decoder = new FrameDecoder();
  for (let position = 0; position < wire.length;) {
    const size = position % 4093 + 1;
    decoder.push(wire.subarray(position, position + size), (message) => received.push(message));
    position += size;
  }
  expect(received).toEqual(messages);
  expect(wire.length).toBeLessThan(bytes.length * 2 + 2000);
  expect(messages[1]?.payload?.request?.data).toEqual(bytes);
});

test("oversized declared lengths are rejected before waiting for their payload", () => {
  for (const [json, binary] of [[25 * 1024 ** 2, 0], [1, 128 * 1024 + 1], [0, 0]]) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(json!); header.writeUInt32BE(binary!, 4);
    expect(() => new FrameDecoder().push(header, () => {})).toThrow("limit");
  }
});

test("binary attachments cannot override other fields or ambiguous contents", () => {
  for (const frame of [
    { message: { event: "exit", code: null }, binary: "write" },
    { message: { event: "filesystem", request: { op: "write", data: "smuggled" } }, binary: "write" },
    { message: { id: "request", response: { result: null } }, binary: "unknown" },
    { message: { event: "exit" } },
  ]) {
    const json = Buffer.from(JSON.stringify(frame)), header = Buffer.alloc(8);
    header.writeUInt32BE(json.length); header.writeUInt32BE(1, 4);
    expect(() => new FrameDecoder().push(Buffer.concat([header, json, Buffer.alloc(1)]), () => {})).toThrow();
  }
});

test("every split of a header validates its lengths as soon as the eighth byte arrives", () => {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(24 * 1024 ** 2 + 1);
  for (let split = 1; split < header.length; split++) {
    const decoder = new FrameDecoder();
    decoder.push(header.subarray(0, split), () => {});
    expect(() => decoder.push(header.subarray(split), () => {})).toThrow("limit");
  }
});

test("fragmented request owns its bytes and publishes only when the full frame arrives", () => {
  const request = {
    url: "https://example.com/submit", method: "POST", headers: {},
    bodyBase64: Buffer.alloc(4 * 1024 ** 2, 0x71).toString("base64"),
  };
  const message = { run: "a".repeat(32), payload: { event: "request", id: "b".repeat(32), request } };
  const bytes = randomBytes(128 * 1024);
  const write = { event: "filesystem", request: { op: "write", data: bytes } };
  const exit = { event: "exit", code: 0 };
  const wire = encodeFrame(message);
  const decoder = new FrameDecoder(), received: unknown[] = [];
  const receive = (value: unknown) => received.push(value);
  const scratch = Buffer.alloc(4096);
  for (let i = 0; i < wire.length - 1; i += scratch.length) {
    const copied = wire.copy(scratch, 0, i, Math.min(i + scratch.length, wire.length - 1));
    decoder.push(scratch.subarray(0, copied), receive);
    scratch.fill(0);
  }
  expect(received).toHaveLength(0);
  const tail = Buffer.concat([wire.subarray(-1), encodeFrame(write), encodeFrame(exit)]);
  decoder.push(tail, receive);
  tail.fill(0);
  expect(received).toEqual([message, write, exit]);
});

test("guest socket EOF with a partial request publishes only complete frames and a fresh connection recovers", async () => {
  const run = "a".repeat(32);
  const ready = { run, payload: { event: "ready" } };
  const request = { run, payload: { event: "request", body: "partial" } };
  const complete = Buffer.concat([encodeFrame(ready), encodeFrame(request)]);
  const truncated = complete.subarray(0, -1);
  let connections = 0;
  const server = createServer(socket => socket.end(++connections === 1 ? truncated : complete));
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test socket address");
    const read = async (expected: Buffer) => {
      const socket = createConnection(address.port, "127.0.0.1");
      const decoder = new FrameDecoder(), chunks: Buffer[] = [], received: unknown[] = [];
      try {
        socket.setTimeout(3000, () => socket.destroy(new Error("Missing guest EOF")));
        for await (const chunk of socket) {
          if (!Buffer.isBuffer(chunk)) throw new Error("Expected guest bytes");
          chunks.push(chunk);
          decoder.push(chunk, event => received.push(event));
        }
        expect(socket.readableEnded).toBe(true);
        expect(Buffer.concat(chunks).equals(expected)).toBe(true);
        return received;
      } finally { socket.destroy(); }
    };
    expect(await read(truncated)).toEqual([ready]);
    expect(await read(complete)).toEqual([ready, request]);
  } finally { server.close(); }
});

test("a receiver pushing more input cannot overtake earlier wire bytes", () => {
  const messages = [{ index: 1 }, { index: 2 }, { index: 3 }, { index: 4 }];
  const [first, second, third, fourth] = messages.map(encodeFrame);
  for (const cut of [3, second.length - 1, second.length]) {
    const decoder = new FrameDecoder(), received: unknown[] = [];
    const receive = (event: unknown) => {
      received.push(event);
      if (received.length === 1) decoder.push(Buffer.concat([second.subarray(cut), third]), receive);
      else if (received.length === 2) decoder.push(fourth, receive);
    };
    decoder.push(Buffer.concat([first, second.subarray(0, cut)]), receive);
    expect(received).toEqual(messages);
  }
});

test("resuming after a receiver exception preserves the next frame exactly once", () => {
  const [first, second, third] = [1, 2, 3].map(index => encodeFrame({ index }));
  const decoder = new FrameDecoder(), received: unknown[] = [];
  decoder.push(first.subarray(0, 3), event => received.push(event));
  expect(() => decoder.push(Buffer.concat([first.subarray(3), second]), event => {
    received.push(event);
    throw new Error("Receiver stopped");
  })).toThrow("Receiver stopped");
  decoder.push(third, event => received.push(event));
  expect(received).toEqual([{ index: 1 }, { index: 2 }, { index: 3 }]);
});
