// Run with Node 24 or Bun against the current decoder, or pass a baseline protocol.ts path.
// Measure admission from already received pipe chunks, without encoding or network latency.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const target = process.argv[2] ? pathToFileURL(process.argv[2]) : new URL("../src/agent-sandbox/protocol.ts", import.meta.url);
const { FrameDecoder, encodeFrame } = await import(target.href);
const KiB = 1024;
const MiB = KiB * KiB;

function measure(bodyBytes, chunkBytes, batch = 1) {
  const request = {
    url: "https://example.com/submit", method: "POST", headers: { "content-type": "application/octet-stream" },
    bodyBase64: Buffer.alloc(bodyBytes, 0x71).toString("base64"),
  };
  const message = { run: "a".repeat(32), payload: { event: "request", id: "b".repeat(32), request } };
  const frame = encodeFrame(message);
  const chunks = [];
  for (let i = 0; i < frame.length; i += chunkBytes) chunks.push(frame.subarray(i, i + chunkBytes));

  const decoder = new FrameDecoder();
  let count = 0, last;
  const receive = (value) => { count++; last = value; };
  const run = () => {
    const start = performance.now();
    for (let i = 0; i < batch; i++) for (const chunk of chunks) decoder.push(chunk, receive);
    const elapsed = performance.now() - start;
    assert.equal(count, batch);
    assert.deepEqual(last, message);
    count = 0;
    last = undefined;
    return elapsed / batch;
  };

  run();
  const samplesMs = Array.from({ length: 9 }, run);
  const medianMs = [...samplesMs].sort((a, b) => a - b)[4];
  return { bodyBytes, chunkBytes, wireBytes: frame.length, parts: chunks.length, batch, medianMs, samplesMs };
}

const cases = [
  measure(256, 64 * KiB, 5000),
  measure(64 * KiB, 64 * KiB, 50),
  measure(MiB, 64 * KiB),
  measure(3 * MiB, 64 * KiB),
  measure(3 * MiB, 16 * KiB),
  measure(3 * MiB, 4 * KiB),
  // The declared 4 MiB limit exercises frame assembly independently of downstream validation.
  measure(4 * MiB, 64 * KiB),
  measure(4 * MiB, 16 * KiB),
  measure(4 * MiB, 4 * KiB),
];
console.log(JSON.stringify({ node: process.version, bun: process.versions.bun, cases }, null, 2));
