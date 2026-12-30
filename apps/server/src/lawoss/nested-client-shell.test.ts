// LAWOSS #264 (rozhodnutie MČ 31. 10. 2026): príkaz spravovaného shellu (`legalwork_shell` → `AgentSandboxService.run`)
// z chatu nadradeného klienta, ktorý spomína priečinok vnoreného iného klienta, dostane kartu s varovaním aj v YOLO.
// Vnorený priečinok bez karty pod kartou nadradeného je spis toho istého klienta: bez karty. Údaje sú syntetické.
import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ApprovalService } from "../approvals.js";
import { AgentSandboxService } from "../agent-sandbox/service.js";
import { writeSessionSandbox } from "../agent-sandbox/settings.js";
import { closeRuntimeOpencodeConfig, GLOBAL_TOOL_PERMISSIONS_ID, writeRuntimeOpencodeConfig } from "../runtime-opencode-config-store.js";
import type { ApprovalRequest, ServerConfig } from "../types.js";
import { nestedClientInCommand, officeProfilePath, separateNestedClientRoots } from "./linked-folders.js";
import { writeYoloMode } from "./yolo-mode.js";
import { nativeRow } from "./test-support/native-config.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()?.(); });

async function setup(cards: "both" | "none" | "parent") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-nested-shell-")));
  const parent = join(root, "Klienti", "Tatran"), nested = join(parent, "Dcéra s.r.o.");
  await mkdir(join(nested, "Zmluvy"), { recursive: true });
  await writeFile(join(nested, "Zmluvy", "zmluva.txt"), "syntetický obsah");
  if (cards !== "none") await writeFile(join(parent, "client.md"), "# SYN Tatran\n");
  if (cards === "both") await writeFile(join(nested, "client.md"), "# SYN Dcéra\n");
  const saved = { LEGALWORK_RUNTIME_DB: process.env.LEGALWORK_RUNTIME_DB, XDG_DATA_HOME: process.env.XDG_DATA_HOME };
  process.env.LEGALWORK_RUNTIME_DB = join(root, "private", "runtime.sqlite");
  process.env.XDG_DATA_HOME = join(root, "data");
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture", hostToken: "fixture-host", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [{ id: "ws_p", name: "Tatran", path: parent, preset: "starter", workspaceType: "local" }, { id: "ws_n", name: "Dcéra", path: nested, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [parent, nested], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false, agentSandboxEnabled: true,
  };
  cleanups.push(async () => {
    await closeRuntimeOpencodeConfig(config);
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    Bun.gc(true);
    await rm(root, { recursive: true, force: true });
  });
  return { config, parent, nested };
}

test("nestedClientInCommand: absolútna aj relatívna cesta a pracovný priečinok; spis a vlastné priečinky nie", async () => {
  const { config, parent, nested } = await setup("both");
  const [p, n] = config.workspaces;
  expect(await separateNestedClientRoots(config, p!)).toEqual([nested]);
  expect(await separateNestedClientRoots(config, n!)).toEqual([parent]);
  expect(await nestedClientInCommand(config, p!, { command: `cat "${join(nested, "Zmluvy", "zmluva.txt")}"` }, parent)).toBe(nested);
  expect(await nestedClientInCommand(config, p!, { command: `ls "Dcéra s.r.o./Zmluvy"` }, parent)).toBe(nested);
  expect(await nestedClientInCommand(config, p!, { command: "ls", workdir: join(nested, "Zmluvy") }, join(nested, "Zmluvy"))).toBe(nested);
  expect(await nestedClientInCommand(config, p!, { command: `ls "/workspace/Dcéra s.r.o."` }, parent, "/workspace")).toBe(nested);
  expect(await nestedClientInCommand(config, p!, { command: "ls Spisy" }, parent)).toBeNull();
  const same = await setup("parent");
  expect(await nestedClientInCommand(same.config, same.config.workspaces[0]!, { command: `ls "Dcéra s.r.o."` }, same.parent)).toBeNull();
  const none = await setup("none");
  expect(await nestedClientInCommand(none.config, none.config.workspaces[0]!, { command: `ls "Dcéra s.r.o."` }, none.parent)).toBe(none.nested);
});

test("only nested canonical roots need cards, preserving registration order and repeated roots", async () => {
  const { config, parent, nested } = await setup("both");
  const [owner, child] = config.workspaces;
  const practice = dirname(parent);
  const sibling = join(practice, "Tatran2");
  const second = join(parent, "Second");
  const alias = join(practice, "Alias");
  const outside = join(parent, "Outside");
  await mkdir(sibling);
  await mkdir(second);
  await writeFile(join(second, "klient.md"), "# Synthetic");
  await symlink(nested, alias, process.platform === "win32" ? "junction" : "dir");
  await symlink(sibling, outside, process.platform === "win32" ? "junction" : "dir");
  await mkdir(dirname(officeProfilePath(config)), { recursive: true });
  await writeFile(officeProfilePath(config), JSON.stringify({ officeRoot: practice }));
  const other = { ...owner, id: "sibling", path: sibling };
  const container = { ...owner, id: "practice", path: practice };
  config.workspaces = [other, { ...child, path: alias }, container, owner, { ...owner, id: "second", path: second },
    { ...child, id: "duplicate" }, { ...owner, id: "same-root" }];
  const reads = spyOn(fs, "readdir");
  try {
    expect(await separateNestedClientRoots(config, other)).toEqual([]);
    expect(await separateNestedClientRoots(config, container)).toEqual([]);
    expect(reads).not.toHaveBeenCalled();
    expect(await separateNestedClientRoots(config, owner)).toEqual([nested, second, nested]);
    expect(new Set(reads.mock.calls.map(([path]) => path))).toEqual(new Set([parent, nested, second]));
    expect(await separateNestedClientRoots(config, child)).toEqual([parent, parent]);
    await rm(join(nested, "client.md"));
    expect(await separateNestedClientRoots(config, owner)).toEqual([second]);
    expect(await separateNestedClientRoots(config, child)).toEqual([]);
    // All registered paths look nested, but the alias points out and the child now shares the owner's card.
    config.workspaces = [owner, { ...other, path: outside }, child, { ...owner, id: "second", path: second }];
    expect(await separateNestedClientRoots(config, owner)).toEqual([second]);
  } finally { reads.mockRestore(); }
});

test("vnorený klient na hostiteľovi aj vo VM: varovanie aj v YOLO bez zapamätania, vlastný príkaz bez varovania", async () => {
  const { config, parent, nested } = await setup("both");
  await writeRuntimeOpencodeConfig(config, GLOBAL_TOOL_PERMISSIONS_ID, () => nativeRow({ permission: { edit: "ask", bash: "ask" } }));
  await writeYoloMode(config, true);
  const asked: ApprovalRequest[] = [];
  const approvals: ApprovalService = new ApprovalService(config.approval, undefined, () => queueMicrotask(() => {
    for (const request of approvals.list()) { asked.push(request); approvals.respond(request.id, "deny"); }
  }));
  const service = new AgentSandboxService(config, approvals, { status: async () => ({ available: true }), prepare: async () => "fixture",
    run: async () => { throw new Error("A declined command must not reach the VM."); } });
  cleanups.push(() => service.stop());
  const run = (command: string) => service.run(config.workspaces[0]!, { command, sessionID: "ses_1", write: false, timeoutMs: 10000 }, { type: "host" }, AbortSignal.timeout(15000));

  await expect(run(`cat "Dcéra s.r.o./Zmluvy/zmluva.txt" > kopia.txt`)).rejects.toMatchObject({ code: "sandbox_permission_declined" });
  expect(asked.map((request) => ({ action: request.action, otherClientFolder: request.otherClientFolder, canRemember: request.canRemember })))
    .toEqual([{ action: "sandbox.external_directory", otherClientFolder: nested, canRemember: false }]);
  await expect(readFile(join(parent, "kopia.txt"), "utf8")).rejects.toThrow();
  // Vlastný príkaz nadradeného klienta v YOLO: bez karty.
  asked.length = 0;
  expect(await run("echo syntetický > poznamka.txt")).toMatchObject({ sandbox: "host", exitCode: 0 });
  expect(asked).toEqual([]);

  await writeSessionSandbox(config, config.workspaces[0]!.id, "ses_1", { enabled: true, networkMode: "block" });
  await expect(run('ls "/workspace/Dcéra s.r.o."')).rejects.toMatchObject({ code: "sandbox_permission_declined" });
  expect(asked).toMatchObject([{ action: "sandbox.external_directory", otherClientFolder: nested, canRemember: false }]);
});
