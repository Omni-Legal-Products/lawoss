// Display a real workbook in an isolated rendered session. Edits and save are
// tested separately in the worker, without granting a controller write access.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { largeWorkbook } from "../../apps/app/tests/fixtures/office-workbook-data.ts";

const file = "large.xlsx";
const digest = data => createHash("sha256").update(data).digest("hex");

export async function seedWorkbook(directory) {
  const seed = await readFile(new URL("../../apps/app/scripts/fixtures/office-review.xlsx", import.meta.url));
  const data = new Uint8Array(await largeWorkbook(seed, 1500));
  await writeFile(join(directory, file), data, { mode: 0o600, flag: "wx" });
  return digest(data);
}

// WIN32 TEMP can use a short account name. Resolve both paths using the
// native filesystem, and bind the reported directory to the actual fixture.
export async function verifyDesktopProfile(owner, pid, userData) {
  assert(Number.isSafeInteger(pid) && pid > 0 && owner?.pid === pid, "Wrong desktop PID");
  const expected = await realpath(userData);
  const actual = await realpath(owner.userData);
  const directory = await stat(expected, { bigint: true });
  const reported = await stat(actual, { bigint: true });
  assert(directory.isDirectory() && reported.isDirectory() && directory.dev === reported.dev &&
    directory.ino === reported.ino && (actual === expected || directory.ino !== 0n), "Wrong desktop profile");
}

export async function openWorkbook({ server, discovery, pid, userData, workspace, projectId, sourceSha256 }) {
  assert(workspace && pid && sourceSha256, "Missing workbook fixture");
  for (const base of [server.base, discovery.baseUrl]) assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
  const target = join(workspace.path, file);
  assert.equal(digest(await readFile(target)), sourceSha256);
  const response = await fetch(server.base + "/workspace/" + encodeURIComponent(workspace.id) + "/opencode/api/session", {
    method: "POST", headers: { authorization: "Bearer " + server.client, "content-type": "application/json" },
    body: JSON.stringify({ title: "Synthetic workbook", location: { directory: workspace.path } }),
    signal: AbortSignal.timeout(60_000), redirect: "error",
  });
  assert(response.ok, "Cannot start synthetic workbook session");
  const sessionId = (await response.json()).data?.id;
  assert(typeof sessionId === "string" && sessionId);

  const start = performance.now(), deadline = Date.now() + 95_000;
  async function request(route, actionId, args) {
    const body = actionId ? JSON.stringify({ actionId, args, requestId: randomUUID(), deadline }) : undefined;
    const timeout = Math.min(actionId ? 70_000 : 10_000, deadline - Date.now());
    assert(timeout > 0, "Workbook UI timeout");
    const result = await fetch(discovery.baseUrl + "/" + route, {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer " + discovery.token, ...(body ? { "content-type": "application/json" } : {}) },
      redirect: "error", signal: AbortSignal.timeout(timeout), body,
    });
    assert(result.ok, "Workbook controller HTTP error");
    const payload = await result.json();
    assert(payload?.ok && (!actionId || payload.actionId === actionId), "Workbook controller error");
    return actionId ? payload.result : payload;
  }
  const build = await request("build-info");
  await verifyDesktopProfile(build.process, pid, userData);
  const { actions } = await request("actions");
  for (const id of ["documents.open", "documents.list", "session.open"]) {
    assert(actions.some(a => a.id === id && !a.disabled && !a.busy && !a.requiresConfirmation), "Unavailable UI action " + id);
  }
  const task = { sessionId };
  const opened = await request("execute", "session.open", task);
  assert(opened?.ok && opened.navigatedTo === sessionId, "Wrong session");
  const route = "/workspace/" + encodeURIComponent(projectId) + "/session/" + encodeURIComponent(sessionId);
  while ((await request("snapshot")).route?.split(/[?#]/)[0] !== route) {
    assert(performance.now() - start < 20_000, "Workbook session not visible");
    await sleep(250);
  }
  const before = await request("execute", "documents.list", task);
  assert(!before.openFiles.some(item => item.path === file), "Workbook already open");
  const openStart = performance.now();
  const result = await request("execute", "documents.open", { ...task, path: file, show: true });
  const openMs = Math.round(performance.now() - openStart);
  assert(result?.ok && result.liveEditing === true && !result.copied && result.path === file, "Live workbook unavailable");
  const matches = surface => surface?.format === "xlsx" && surface.workspaceId === workspace.id && surface.path === file &&
    (surface.sessionId === sessionId || surface.sessionIds?.includes(sessionId));
  const list = await request("execute", "documents.list", task);
  assert(matches(list.activeSurface) && list.openFiles.some(f => f.path === file && f.active && f.sessionId === sessionId));
  const until = performance.now() + 10_000;
  while (!matches((await request("snapshot")).activeSurface)) {
    assert(performance.now() < until, "Workbook editor not visible");
    await sleep(250);
  }
  assert.equal(digest(await readFile(target)), sourceSha256);
  return { generatedCellStubs: 150000, sourceSha256, sourceUnchanged: true, liveEditorReady: true,
    activeInSnapshot: true, openMs, totalMs: Math.round(performance.now() - start), saveExercised: false };
}
