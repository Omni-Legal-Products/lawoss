/** Length-delimited control messages with one bounded binary file chunk.
 * Network requests remain complete JSON so approval still sees the same data. */
const JSON_LIMIT = 24 * 1024 * 1024;
const BINARY_LIMIT = 128 * 1024;
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !Buffer.isBuffer(value);
}
function object(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new Error("Invalid sandbox frame object.");
  return value;
}
function slot(message: Record<string, unknown>, kind: unknown) {
  const inner = object(message.payload ?? message);
  if (kind === "write" && inner.event === "filesystem") {
    const request = object(inner.request);
    if (request.op === "write") return { parent: request, key: "data" };
  }
  if (kind === "read" && typeof inner.id === "string") return { parent: object(inner.response), key: "result" };
  throw new Error("Invalid sandbox binary attachment.");
}

export function encodeFrame(input: unknown): Buffer {
  const message = { ...object(input) };
  if (message.payload) message.payload = { ...object(message.payload) };
  const inner = object(message.payload ?? message);
  let kind: "read" | "write" | undefined;
  if (inner.event === "filesystem" && isObject(inner.request) && inner.request.op === "write") {
    inner.request = { ...inner.request }; kind = "write";
  } else if (isObject(inner.response) && Buffer.isBuffer(inner.response.result)) {
    inner.response = { ...inner.response }; kind = "read";
  }
  let bytes: Buffer = Buffer.alloc(0);
  if (kind) {
    const { parent, key } = slot(message, kind);
    const value = parent[key];
    if (!Buffer.isBuffer(value) || value.length > BINARY_LIMIT) throw new Error("Invalid sandbox binary chunk.");
    bytes = value;
    parent[key] = null;
  }
  const json = Buffer.from(JSON.stringify({ message, binary: kind }));
  if (json.length > JSON_LIMIT) throw new Error("Sandbox protocol frame exceeded its limit.");
  const header = Buffer.alloc(8);
  header.writeUInt32BE(json.length); header.writeUInt32BE(bytes.length, 4);
  return Buffer.concat([header, json, bytes]);
}

const HEADER_BYTES = 8;

function frameLength(bytes: Buffer, offset: number): number {
  const jsonLength = bytes.readUInt32BE(offset), binaryLength = bytes.readUInt32BE(offset + 4);
  if (!jsonLength || jsonLength > JSON_LIMIT || binaryLength > BINARY_LIMIT) throw new Error("Sandbox protocol frame exceeded its limit.");
  return HEADER_BYTES + jsonLength + binaryLength;
}

function decodeFrame(bytes: Buffer, offset: number, length: number): Record<string, unknown> {
  const jsonStart = offset + HEADER_BYTES;
  const jsonEnd = jsonStart + bytes.readUInt32BE(offset);
  const frame = object(JSON.parse(bytes.toString("utf8", jsonStart, jsonEnd)));
  const message = object(frame.message);
  if (frame.binary !== undefined) {
    const { parent, key } = slot(message, frame.binary);
    if (parent[key] !== null) throw new Error("Ambiguous sandbox binary attachment.");
    parent[key] = Buffer.from(bytes.subarray(jsonEnd, offset + length));
  } else if (jsonEnd !== offset + length) throw new Error("Unexpected sandbox binary attachment.");
  return message;
}

export class FrameDecoder {
  private readonly header = Buffer.alloc(HEADER_BYTES);
  private pending: Buffer = this.header;
  private used = 0;

  // Grow only as data arrives. A header alone must never reserve its declared payload.
  private append(chunk: Buffer, offset: number, limit: number): number {
    const count = Math.min(chunk.length - offset, limit - this.used);
    const needed = this.used + count;
    if (needed > this.pending.length) {
      const capacity = Math.min(limit, Math.max(needed, this.pending.length * 2));
      const next = Buffer.allocUnsafe(capacity);
      this.pending.copy(next, 0, 0, this.used);
      this.pending = next;
    }
    chunk.copy(this.pending, this.used, offset, offset + count);
    this.used = needed;
    return offset + count;
  }

  push(chunk: Buffer, receive: (message: unknown) => void): void {
    let offset = 0;
    while (offset < chunk.length) {
      // Complete frames, including multiple frames in one pipe read, need no staging buffer.
      if (!this.used && chunk.length - offset >= HEADER_BYTES) {
        const length = frameLength(chunk, offset);
        if (chunk.length - offset >= length) {
          receive(decodeFrame(chunk, offset, length));
          offset += length;
          continue;
        }
      }
      if (this.used < HEADER_BYTES) {
        offset = this.append(chunk, offset, HEADER_BYTES);
        if (this.used < HEADER_BYTES) return;
      }
      const length = frameLength(this.pending, 0);
      offset = this.append(chunk, offset, length);
      if (this.used < length) return;
      const message = decodeFrame(this.pending, 0, length);
      this.pending = this.header;
      this.used = 0;
      receive(message);
    }
  }
}
