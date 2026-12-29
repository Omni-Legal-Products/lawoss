import { test } from "node:test";
import assert from "node:assert/strict";
import { executeWordCopy } from "../src/react-app/domains/session/artifacts/docx-agent-copy";

const identity = { documentId: "draft", draftRevision: 2, fileName: "copy.docx" };
const clean = { ...identity, categories: ["comments"] };

async function checkComparison() {
  const versions = [{ path: "one.docx", author: "Prvá" }, { path: "two.docx", author: "Druhá" }];
  const drafts = [Uint8Array.from({ length: 65537 }, (_, i) => i % 256), new Uint8Array([255, 0, 250, 1])];
  const reads: string[] = [];
  const writes: unknown[] = [];
  const result = await executeWordCopy({
    executeAgentTool: async (name, args) => {
      assert.equal(name, "create_comparison_copy");
      assert.deepEqual(args, {
        ...identity,
        versions: versions.map(({ author }, i) => ({ author, base64: Buffer.from(drafts[i]).toString("base64") })),
      });
      return { success: true, data: { bufferBase64: " \t/wD6\nAQ\f=\r=", changes: [1], findings: [] } };
    },
  }, {
    downloadWorkspaceFile: async (workspace, path) => {
      const data = drafts[reads.length].buffer;
      reads.push(workspace + "/" + path);
      return { data, contentType: null, updatedAt: null, filename: null };
    },
    writeWorkspaceBinaryFile: async (workspace, payload) => {
      writes.push({ workspace, ...payload });
      return { ok: true, path: "saved.docx", bytes: 4, updatedAt: 1 };
    },
  }, "origin", "create_comparison_copy", { ...identity, versions });
  assert.deepEqual(reads, ["origin/one.docx", "origin/two.docx"]);
  assert.deepEqual(writes, [{ workspace: "origin", path: "copy.docx", createOnly: true, data: drafts[1].buffer }]);
  assert.deepEqual(result, {
    success: true, saved: true, data: { changes: [1], findings: [], path: "saved.docx", sourceChanged: false },
  });
}

test("Word copies preserve bytes, author order and metadata with and without typed-array Base64", async () => {
  await checkComparison();
  const encode = Object.getOwnPropertyDescriptor(Uint8Array.prototype, "toBase64");
  const decode = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
  try {
    // Count conversions instead of asserting wall-clock times on CI machines.
    const calls: string[] = [];
    Object.defineProperty(Uint8Array.prototype, "toBase64", {
      configurable: true,
      value(this: Uint8Array) {
        calls.push("encode");
        return Buffer.from(this).toString("base64");
      },
    });
    Object.defineProperty(Uint8Array, "fromBase64", {
      configurable: true,
      value(input: string) {
        calls.push("decode");
        return Uint8Array.from(Buffer.from(input, "base64"));
      },
    });
    await checkComparison();
    assert.deepEqual(calls, ["encode", "encode", "decode"]);
    assert.ok(Reflect.deleteProperty(Uint8Array.prototype, "toBase64"));
    assert.ok(Reflect.deleteProperty(Uint8Array, "fromBase64"));
    await checkComparison();
  } finally {
    if (encode) Object.defineProperty(Uint8Array.prototype, "toBase64", encode);
    else Reflect.deleteProperty(Uint8Array.prototype, "toBase64");
    if (decode) Object.defineProperty(Uint8Array, "fromBase64", decode);
    else Reflect.deleteProperty(Uint8Array, "fromBase64");
  }
});

const noFiles = {
  downloadWorkspaceFile: async () => assert.fail("Unexpected download"),
  writeWorkspaceBinaryFile: async () => assert.fail("Unexpected write"),
};

test("malformed Word copies retain atob errors and never reach the workspace", async () => {
  for (const bufferBase64 of ["A", "AA=", "AB===", "dGVzdA==!", "\u00a0AA==", "-_=="]) {
    await assert.rejects(executeWordCopy({
      executeAgentTool: async () => ({ success: true, data: { bufferBase64 } }),
    }, noFiles, "origin", "create_clean_copy", clean), { name: "InvalidCharacterError" });
  }
});

test("cancellation during editor work prevents writing a valid clean copy", async () => {
  const controller = new AbortController();
  await assert.rejects(executeWordCopy({
    executeAgentTool: async () => {
      controller.abort();
      return { success: true, data: { bufferBase64: "AA" } };
    },
  }, noFiles, "origin", "create_clean_copy", clean, { signal: controller.signal }), { name: "AbortError" });
});
