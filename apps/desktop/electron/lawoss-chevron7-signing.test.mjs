import { test } from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, realpath, symlink, mkdir, rename, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { createChevron7Signing, currentSigningWorkspace, signingWorkspaceRoot, findChevron7Signing, isSigningPdf } from "./lawoss-chevron7-signing.mjs";

test("unsupported platform never probes or launches installed apps", async () => {
  assert.equal(await findChevron7Signing({ platform: "linux", roots: [] }), null);
});

const ok = (result, code = 0) => ({ code, envelope: { apiVersion: 1, ok: true, result } });
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const jobId = "1259c244-da03-4d62-80f7-9c79e7700808";
const nativeOptions = { platform: "darwin", arch: "arm64", roots: [] };
const ready = { ready: true, cardOnlySigning: true, expectedInputHash: true, confirmationRequired: true, formats: ["pades"], levels: ["T"] };

async function fixture(run, use, overrides = {}) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "lawoss-chevron7-syn-")));
  const journalDirectory = path.join(dir, "jobs");
  const file = path.join(dir, "SYN example.pdf");
  const original = "%PDF-1.4\n%%EOF";
  await writeFile(file, original);
  const calls = [];
  const bridge = createChevron7Signing({ ...nativeOptions, journalDirectory }, {
    find: async () => ({ bundle: "/test/Chevron7.app", helper: "/test/chevron7" }),
    findInstalled: async () => ({ version: "1.23.3" }),
    verify: async () => {},
    run: async (helper, args) => {
      assert.equal(helper, "/test/chevron7");
      const cmd = args[0] === "status" ? "status" : args[5];
      calls.push(cmd);
      if (cmd === "status") return ok(ready);
      assert.deepEqual(args.slice(2, 5), ["--root", dir, "--json"]);
      if (cmd === "inspect") return ok({ input: { sha256: hash(original) }, signatureCount: 1, tree: { signatures: [{ id: "prior" }] } });
      return run(cmd, args.slice(6));
    },
    pollMilliseconds: 0,
    ...overrides,
  });
  try {
    const input = { relativePath: path.basename(file), resolveWorkspace: async () => dir, confirmFile: async () => true };
    await use({ bridge, dir, file, input, calls, original, journalDirectory });
  } finally { bridge.dispose(); await rm(dir, { recursive: true, force: true }); }
}

test("requires native confirmation, signs approved bytes and reports only the new signature", async () => {
  const signed = "%PDF-1.4\nSigned copy";
  let receipt;
  await fixture(async (cmd, args) => {
    if (cmd === "sign") {
      const [file, , output] = args;
      assert.deepEqual(args.slice(3, 11), [
        "--format", "pades", "--level", "T", "--method", "card", "--input-sha256", hash("%PDF-1.4\n%%EOF"),
      ]);
      assert.equal(path.dirname(output), path.dirname(file));
      await writeFile(output, signed, { flag: "wx" });
      receipt = { jobId, state: "completed", result: {
        signed: true, method: "card", format: "pades", signatureLevel: "PAdES_BASELINE_T",
        inputs: [{ sha256: hash("%PDF-1.4\n%%EOF") }],
        output: { path: output, byteCount: signed.length, sha256: hash(signed) },
      } };
      return ok({ jobId, state: "awaitingConfirmation" });
    }
    if (cmd === "jobs") return ok(receipt);
    assert.equal(cmd, "validate");
    return ok({
      input: { sha256: hash(signed) }, validationPerformed: true,
      tree: { signatures: [
        { id: "prior", state: "invalid" },
        { id: "new", state: "valid", certificateQualification: "QESIG", hasQualifiedTimestamp: true },
      ] },
    }, 10);
  }, async ({ bridge, input, file, calls, original, journalDirectory, dir }) => {
    assert.equal((await bridge.status()).signingAvailable, true);
    const blocked = await bridge.sign({ ...input, confirmFile: async () => false });
    assert.deepEqual(blocked, { status: "cancelled" });
    assert.deepEqual(calls, ["status", "status"]);
    await writeFile(path.join(dir, "SYN example_podepsano.pdf"), "preexisting");
    const { promise: confirmation, resolve } = Promise.withResolvers();
    const { promise: dialogShown, resolve: show } = Promise.withResolvers();
    const first = bridge.sign({ ...input, confirmFile: name => { assert.equal(name, file); show(); return confirmation; } });
    await dialogShown;
    assert.deepEqual(await bridge.sign(input), { status: "busy" });
    resolve(true);
    const result = await first;
    assert.equal(result.status, "completed");
    assert.equal(result.validation, "qualified");
    assert.equal(result.timestamp, "qualified");
    assert.equal(await readFile(path.join(dir, result.filename), "utf8"), signed);
    assert.equal(await readFile(path.join(dir, "SYN example_podepsano.pdf"), "utf8"), "preexisting");
    assert.equal(await readFile(file, "utf8"), original);
    assert.deepEqual(await readdir(journalDirectory), []);
  });
});

test("disguised PDFs and unverified installations cannot launch the helper", async () => {
  await fixture(async () => assert.fail("unexpected helper call"), async ({ bridge, input, dir, file, calls }) => {
    await writeFile(file, "%PDF-1.4");
    assert.equal(await isSigningPdf(dir), false);
    assert.deepEqual(await bridge.sign(input), { status: "unavailable" });
    assert.deepEqual(calls, []);
    await writeFile(file, "not a PDF");
    assert.equal(await isSigningPdf(file), false);
    assert.deepEqual(await bridge.sign(input), { status: "invalid-file" });
  }, { verify: async () => { throw Error("invalid signature"); } });
});

test("a lost sign reply is recovered by key and a failed delivery is saved without signing again", async () => {
  let originalHash;
  let successfulJob;
  const signed = "%PDF-1.4\nRecovered";
  await fixture(async (cmd, args) => {
    if (cmd === "sign") return { code: null, reason: "timeout" };
    if (cmd === "jobs" && args[0] === "find") {
      return ok({ jobId, state: "failed", error: { code: "OUTPUT_DELIVERY_FAILED" } }, 7);
    }
    if (cmd === "jobs" && args[0] === "save") {
      const output = args[3];
      await writeFile(output, signed, { flag: "wx" });
      successfulJob = { jobId, state: "completed", result: {
        signed: true, method: "card", format: "pades", signatureLevel: "PAdES_BASELINE_T",
        inputs: [{ sha256: originalHash }], output: { path: output, sha256: hash(signed), byteCount: signed.length },
      } };
      return ok(successfulJob);
    }
    assert.equal(cmd, "validate");
    return ok({ input: { sha256: hash(signed) }, validationPerformed: false,
      tree: { signatures: [{ id: "prior" }, { id: "new", state: "valid", hasTimestamp: true }] } }, 10);
  }, async ({ bridge, input, original, calls }) => {
    originalHash = hash(original);
    const result = await bridge.sign(input);
    assert.equal(result.status, "completed");
    assert.equal(result.validation, "indeterminate");
    assert.equal(result.timestamp, "present");
    assert.deepEqual(calls, ["status", "inspect", "sign", "jobs", "jobs", "validate"]);
  });
});

test("the helper's terminal cancellation exit clears the request without reporting a signature", async () => {
  await fixture(async (cmd, args) => {
    if (cmd === "sign") return ok({ jobId, state: "awaitingConfirmation" });
    assert.equal(cmd, "jobs");
    assert.deepEqual(args, ["get", jobId]);
    return ok({ jobId, state: "cancelled", error: { code: "CANCELLED" } }, 5);
  }, async ({ bridge, input, journalDirectory }) => {
    assert.deepEqual(await bridge.sign(input), { status: "cancelled" });
    assert.deepEqual(await readdir(journalDirectory), []);
  });
});

test("an unresolved job does not silently start a new signature", async () => {
  await fixture(async (cmd, args) => {
    if (cmd === "sign") return { code: null, reason: "timeout" };
    assert.deepEqual(args.slice(0, 1), ["find"]);
    return { code: 9, envelope: { ok: false, error: { code: "JOB_UNKNOWN" } } };
  }, async ({ bridge, input, journalDirectory, calls }) => {
    assert.deepEqual(await bridge.sign(input), { status: "outcome-unknown" });
    const [journal] = await readdir(journalDirectory);
    assert.ok(journal);
    assert.deepEqual(await bridge.sign({ ...input, confirmUnknown: async () => false }), { status: "outcome-unknown" });
    assert.equal(calls.filter(command => command === "sign").length, 1);
  });
});

test("binds file actions to the current window and local server", () => {
  const state = { selectedId: "second", workspaces: [{ id: "first" }, { id: "second" }, { id: "remote", workspaceType: "remote" }] };
  const server = { running: true, baseUrl: "http://127.0.0.1:1500" };
  const request = { workspaceId: "first", serverUrl: server.baseUrl };
  const route = "file:///app/index.html#/workspace/first/files";
  assert.equal(currentSigningWorkspace(request, route, state, server), "first");
  assert.equal(currentSigningWorkspace({ ...request, serverUrl: "http://127.0.0.1:1600" }, route, state, server), null);
  assert.equal(currentSigningWorkspace({ ...request, workspaceId: "second" }, route, state, server), null);
  assert.equal(currentSigningWorkspace(request, "file:///app/index.html#/session", state, server), null);
  assert.equal(currentSigningWorkspace({ ...request, workspaceId: "second" }, "file:///app/index.html#/session", state, server), "second");
  assert.equal(currentSigningWorkspace({ ...request, workspaceId: "remote" }, route.replace("first", "remote"), state, server), null);
  assert.equal(currentSigningWorkspace({ ...request, serverUrl: "https://example.org" }, route, state, { ...server, baseUrl: "https://example.org" }), null);
});

test("uses the live local project registry and refuses conflicting desktop folders", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "lawoss-chevron7-root-"));
  const documentRoot = path.join(folder, "served");
  await mkdir(documentRoot);
  const server = createServer((req, res) => {
    assert.equal(req.url, "/workspaces");
    assert.equal(req.headers.authorization, "Bearer fixture");
    res.end(JSON.stringify({ items: [{ id: "project", path: documentRoot, workspaceType: "local" }] }));
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(undefined)));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const info = { running: true, baseUrl: `http://127.0.0.1:${address.port}`, ownerToken: "fixture", clientToken: null };
    const request = { workspaceId: "project", serverUrl: info.baseUrl };
    const route = "file:///app#/workspace/project/files";
    assert.equal(await signingWorkspaceRoot(request, route, { workspaces: [] }, info), await realpath(documentRoot));
    assert.equal(await signingWorkspaceRoot(request, route, { workspaces: [{ id: "project", path: folder }] }, info), null);
    assert.equal(await signingWorkspaceRoot(request, null, { workspaces: [] }, info), null);
  } finally {
    await new Promise(resolve => server.close(() => resolve(undefined)));
    await rm(folder, { recursive: true, force: true });
  }
});

test("refuses out-of-workspace, changed or switched documents before handoff", async () => {
  const parent = await mkdtemp(path.join(tmpdir(), "lawoss-chevron7-boundary-"));
  const dir = path.join(parent, "workspace");
  const outside = path.join(parent, "outside.pdf");
  const file = path.join(dir, "inside.pdf");
  await mkdir(dir);
  await writeFile(file, "%PDF-1.4");
  await writeFile(outside, "%PDF-1.7");
  if (process.platform !== "win32") await symlink(outside, path.join(dir, "link.pdf"));
  const bridge = createChevron7Signing({ ...nativeOptions, journalDirectory: path.join(parent, "jobs") }, {
    find: async () => ({ bundle: "bundle", helper: "chevron7" }),
    verify: async () => {},
    run: async (_helper, args) => {
      if (args[0] === "status") return ok(ready);
      assert.fail("unexpected handoff");
    },
  });
  try {
    for (const relativePath of [file, "../outside.pdf", "link.pdf", "https://example.org/x.pdf", "nonexistent.pdf", "../workspace/inside.pdf"]) {
      assert.deepEqual(await bridge.sign({ relativePath, resolveWorkspace: async () => dir,
        confirmFile: async () => { throw Error("unexpected confirmation"); } }), { status: "invalid-file" });
    }
    let root = dir;
    assert.deepEqual(await bridge.sign({ relativePath: "inside.pdf", resolveWorkspace: async () => root,
      confirmFile: async () => { root = parent; return true; } }), { status: "invalid-file" });
    assert.deepEqual(await bridge.sign({ relativePath: "inside.pdf", resolveWorkspace: async () => dir,
      confirmFile: async () => { await rename(outside, file); return true; } }), { status: "invalid-file" });
  } finally { bridge.dispose(); await rm(parent, { recursive: true, force: true }); }
});
