import { expect, spyOn, test } from "bun:test";
import { createLegalworkServerClient } from "../src/app/lib/legalwork-server";

test("file uploads send original binary bytes and write conditions without Base64", async () => {
  const data = new Uint8Array([0, 255, 128, 10]);
  let calls = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    calls++;
    const url = new URL(request.url);
    expect(url.pathname).toBe("/workspace/project/files/raw");
    expect(url.searchParams.get("path")).toBe(".legalwork/attachments/copy/large.pdf");
    expect(url.searchParams.get("createOnly")).toBe("true");
    expect(request.headers.get("authorization")).toBe("Bearer test-token");
    expect(request.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await request.arrayBuffer())).toEqual(data);
    return Response.json({ ok: true, path: url.searchParams.get("path"), bytes: data.length, updatedAt: 1 });
  } });
  try {
    const client = createLegalworkServerClient({ baseUrl: server.url.origin, token: "test-token" });
    const file = new File([data], "large.pdf");
    file.arrayBuffer = async () => { throw new Error("Must not materialize the file"); };
    expect(await client.writeWorkspaceBinaryFile("project", { path: ".legalwork/attachments/copy/large.pdf", data: file, createOnly: true }))
      .toMatchObject({ ok: true, bytes: 4 });
    expect(calls).toBe(1);
  } finally { server.stop(true); }
});

test("ArrayBuffer uploads keep standard Base64 and write conditions with and without native encoding", async () => {
  const bodies: unknown[] = [];
  const mock = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (_url: RequestInfo | URL, init?: RequestInit) => {
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, path: "copy.pdf" });
  }, { preconnect: fetch.preconnect }));
  const native = Object.getOwnPropertyDescriptor(Uint8Array.prototype, "toBase64");
  const legacy = spyOn(globalThis, "btoa");
  try {
    const client = createLegalworkServerClient({ baseUrl: "http://local.invalid" });
    const conditions = { path: "copy.pdf", baseUpdatedAt: -1, force: false, createOnly: true };
    const sizes = [0, 1, 2, 3, 256, 32767, 32768, 32769, 65537];
    for (const fallback of [false, true]) {
      if (fallback && native) Object.defineProperty(Uint8Array.prototype, "toBase64", { ...native, value: undefined });
      legacy.mockClear();
      for (const size of sizes) {
        const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 31 + 255) & 255);
        const dataBase64 = Buffer.from(bytes).toString("base64");
        await client.writeWorkspaceBinaryFile("project", { ...conditions, data: bytes.buffer });
        expect(bodies.shift()).toEqual({ ...conditions, dataBase64 });
      }
      expect(legacy).toHaveBeenCalledTimes(fallback || !native ? sizes.length : 0);
    }
    expect(mock).toHaveBeenCalledTimes(sizes.length * 2);
  } finally {
    if (native) Object.defineProperty(Uint8Array.prototype, "toBase64", native);
    legacy.mockRestore();
    mock.mockRestore();
  }
});
