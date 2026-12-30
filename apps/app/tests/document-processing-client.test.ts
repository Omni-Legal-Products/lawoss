import { expect, test } from "bun:test";
import { createLegalworkServerClient } from "../src/app/lib/legalwork-server";

test("visual review client binds native host capability and exact source revision", async () => {
  const requests: Array<{ host: string | null; body: unknown; path: string }> = [];
  const server = Bun.serve({ port: 0, fetch: async request => {
    requests.push({ host: request.headers.get("x-legalwork-host-token"), body: await request.json(), path: new URL(request.url).pathname });
    return Response.json({ document: { complete: true }, untrusted: true });
  } });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const host = createLegalworkServerClient({ baseUrl, hostToken: "synthetic-host" });
    const owner = createLegalworkServerClient({ baseUrl, token: "synthetic-owner" });
    expect(owner.canReviewDocumentVisuals).toBe(false); expect(host.canReviewDocumentVisuals).toBe(true);
    const input = { expectedHash: "a".repeat(64), expectedUpdatedAt: 123, pages: [1], confirmation: "decorative-only" as const };
    await host.reviewLawossDocumentVisuals("selected workspace", "exact document", input);
    expect(requests).toEqual([{ host: "synthetic-host", body: input, path: "/workspace/selected%20workspace/lawoss/documents/exact%20document/visual-review" }]);
  } finally { server.stop(true); }
});

test("output requests never send paths, duplicate or unbounded selections", async () => {
  const requests: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    requests.push(new URL(request.url).search);
    return Response.json({ outputs: [], nextOffset: null, legalApproval: false });
  } });
  try {
    const client = createLegalworkServerClient({ baseUrl: `http://127.0.0.1:${server.port}` });
    const ids = Array.from({ length: 20 }, () => crypto.randomUUID());
    for (const selection of [[], [ids[0], "private/path.pdf"], [ids[0], ids[0]], [...ids, crypto.randomUUID()]]) {
      await client.listLawossOutputs("selected", 1, 2, selection);
    }
    expect(requests).toEqual(Array(4).fill("?offset=1&limit=2"));
    await client.listLawossOutputs("selected", 1, 2, ids);
    expect(new URLSearchParams(requests[4]).getAll("documentId")).toEqual(ids);
  } finally { server.stop(true); }
});

test("native document client sends exact selected runtime scope and prepare/read/cancel/export/validate bodies", async () => {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const server = Bun.serve({ port: 0, fetch: async request => {
    const url = new URL(request.url);
    expect(request.headers.get("authorization")).toBe("Bearer selected-token");
    expect(url.pathname).toStartWith("/workspace/runtime%20selected/lawoss/documents");
    const body = request.method === "POST" ? await request.json() : null;
    calls.push({ path: url.pathname + url.search, method: request.method, body });
    if (request.method === "DELETE") return Response.json({ id: "root selected", cancelled: true });
    if (url.pathname.endsWith("/read")) return Response.json({ id: "root selected", nextOffset: null, untrusted: true });
    if (url.pathname.endsWith("/export")) return Response.json({ path: "output.csv", verified: false, legalApproval: false });
    if (url.pathname.endsWith("/validate")) return Response.json({ valid: false, issues: [{ code: "coverage", message: "fixture incomplete source" }], outputs: [], legalApproval: false, instruction: "repair" });
    if (url.pathname.endsWith("/outputs")) return Response.json({ outputs: [], nextOffset: null, legalApproval: false });
    return Response.json({ documents: [], nextOffset: null, untrusted: true });
  } });
  try {
    const client = createLegalworkServerClient({ baseUrl: `http://127.0.0.1:${server.port}`, token: "selected-token" });
    await client.prepareLawossDocuments("runtime selected", ["explicit/a.pdf"]);
    await client.listLawossDocuments("runtime selected", 50, 50);
    await client.readLawossDocument("runtime selected", "root selected", 16000, 16000);
    await client.cancelLawossDocument("runtime selected", "root selected");
    const output = { path: "output.csv", kind: "registry" as const, outputLanguage: "cs" as const, documentIds: ["root selected"], entries: [] };
    expect((await client.exportLawossDocument("runtime selected", output)).verified).toBe(false);
    const validation = { paths: ["output.csv"], documentIds: ["root selected"], outputLanguage: "cs" as const };
    expect((await client.validateLawossDocuments("runtime selected", validation)).valid).toBe(false);
    await client.listLawossOutputs("runtime selected", 20, 20);
    expect(calls.map(call => [call.method, call.path])).toEqual([
      ["POST", "/workspace/runtime%20selected/lawoss/documents/prepare"],
      ["GET", "/workspace/runtime%20selected/lawoss/documents?offset=50&limit=50"],
      ["GET", "/workspace/runtime%20selected/lawoss/documents/root%20selected/read?offset=16000&limit=16000"],
      ["DELETE", "/workspace/runtime%20selected/lawoss/documents/root%20selected"],
      ["POST", "/workspace/runtime%20selected/lawoss/documents/export"],
      ["POST", "/workspace/runtime%20selected/lawoss/documents/validate"],
      ["GET", "/workspace/runtime%20selected/lawoss/documents/outputs?offset=20&limit=20"],
    ]);
    expect(calls[0].body).toEqual({ paths: ["explicit/a.pdf"] });
    expect(calls[4].body).toEqual(output); expect(calls[5].body).toEqual(validation);
  } finally { server.stop(true); }
});
