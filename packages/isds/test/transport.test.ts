import { describe, expect, test } from "bun:test";
import { IsdsFailure, readBoundedText } from "../src/index.js";

function chunked(chunks: readonly string[], onCancel: () => void = () => {}): Response {
  const encoder = new TextEncoder();
  let index = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index++];
      if (chunk === undefined) controller.close();
      else controller.enqueue(encoder.encode(chunk));
    },
    cancel: onCancel,
  }));
}

describe("readBoundedText", () => {
  test("returns the whole body below the limit, with multi-byte characters split across chunks", async () => {
    const bytes = new TextEncoder().encode("Datová zpráva č. 1");
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 4));
        controller.enqueue(bytes.slice(4));
        controller.close();
      },
    }));
    expect(await readBoundedText(response, 1024)).toBe("Datová zpráva č. 1");
  });

  test("stops reading and reports too_large once the body passes the limit", async () => {
    let cancelled = false;
    const response = chunked(["a".repeat(600), "b".repeat(600), "c".repeat(600)], () => { cancelled = true; });
    const failure = await readBoundedText(response, 1000).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(IsdsFailure);
    expect(failure instanceof IsdsFailure ? failure.detail : null).toEqual({ kind: "too_large", limitBytes: 1000 });
    expect(cancelled).toBe(true);
  });

  test("refuses a declared length above the limit without reading", async () => {
    const response = new Response("x".repeat(10), { headers: { "content-length": "5000" } });
    const failure = await readBoundedText(response, 1000).catch((error: unknown) => error);
    expect(failure instanceof IsdsFailure ? failure.detail.kind : null).toBe("too_large");
  });
});
