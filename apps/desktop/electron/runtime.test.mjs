import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile, stat, symlink } from "node:fs/promises";
import { registerInertOpencodeCandidate } from "../../../lawoss/testing/inert-opencode-candidate.mjs";
import { realpathSync } from "node:fs";
import { createRustFront, rustFrontEnv, rustRuntimeBootstrap } from "./lawoss-rust-variant.mjs";
import { createRuntimeBootstrapGate } from "./runtime-bootstrap-gate.mjs";

import {
  createRuntimeManager,
  alignWindowsOpencodeConfigEnv,
  desktopProjectsDirectory,
  externalWorkspaceAppFilesRoot,
  embeddedOpencodeConnection,
  embeddedWorkspaceIdForPath,
  commandMatchesPackagedSidecar,
  bundledNodeDirectory,
  childProcessPath,
  bundledOpencodeSdkDirectory,
  toolImageRasterModules,
  nodeShimFileName,
  nodeShimScriptContent,
  opencodeHomeEnvFromRoot,
  prioritizeWorkspacePaths,
  resolveLegalworkServerConfigPath,
  seedWorkspacePathsForEmbeddedServer,
  selectStickyLegalworkPortWorkspace,
  usesExternalWorkspaceAppFiles,
} from "./runtime.mjs";

it("engine doctor bounds actual probes and preserves primary startup failures", { timeout: 20_000 }, async () => {
  // Builtin ESM bindings are process-wide: isolate the adapter and restore it
  // inside the fixture, without sharing it with other runtime tests.
  const { spawnSync } = await import("node:child_process");
  const root = await mkdtemp(path.join(os.tmpdir(), "lawoss-doctor-"));
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(LEGALWORK_|OPENCODE_|XDG_)/.test(key)) delete env[key];
  }
  Object.assign(env, {
    HOME: root, USERPROFILE: root, PATH: "", LEGALWORK_ENV_STORE: path.join(root, "env.json"),
    LEGALWORK_SERVER_CONFIG: path.join(root, "server.json"), LEGALWORK_DATA_DIR: path.join(root, "data"),
    XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"),
  });
  try {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./runtime-doctor.fixture.mjs", import.meta.url))], {
      env, encoding: "utf8", timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /doctor controls passed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("workspace app files policy", () => {
  it("requires an explicit outside policy before skipping project setup", () => {
    assert.equal(usesExternalWorkspaceAppFiles({ appFiles: "outside" }), true);
    assert.equal(usesExternalWorkspaceAppFiles({ appFiles: "inside" }), false);
    assert.equal(usesExternalWorkspaceAppFiles({}), false);
  });
});

describe("outside app-files root", () => {
  it("uses the same config-directory and canonical-path hash contract as the server", () => {
    const configPath = path.resolve(os.tmpdir(), "lawyer", ".config", "legalwork", "server.json");
    const workspace = path.resolve(os.tmpdir(), "lawyer", "Cases", "Matter");
    const hash = createHash("sha256").update(path.resolve(workspace)).digest("hex");
    assert.equal(
      externalWorkspaceAppFilesRoot(configPath, workspace),
      path.join(path.dirname(configPath), "workspace-app-files", hash),
    );
  });

  it("resolves relative config and workspace paths before deriving the external root", () => {
    const configPath = path.join("config", "server.json");
    const workspace = path.join("Cases", "Matter");
    const hash = createHash("sha256").update(path.resolve(workspace)).digest("hex");
    assert.equal(
      externalWorkspaceAppFilesRoot(configPath, workspace),
      path.join(process.cwd(), "config", "workspace-app-files", hash),
    );
  });
});

describe("private embedded engine connection", () => {
  it("selects the exact workspace, including its overrides, instead of the first workspace", () => {
    const config = {
      opencodeBaseUrl: "http://127.0.0.1:41000", opencodeUsername: "default-user", opencodePassword: "default-password",
      workspaces: [
        { id: "other", path: "/cases/other", opencodePassword: "other-password" },
        { id: "selected", path: "/cases/selected", directory: "/engine/location", baseUrl: "http://127.0.0.1:42000", opencodeUsername: "selected-user", opencodePassword: "selected-password" },
      ],
    };
    assert.equal(embeddedWorkspaceIdForPath(config, "/cases/selected/../selected", "linux"), "selected");
    assert.deepEqual(embeddedOpencodeConnection(config, "selected"), {
      baseUrl: "http://127.0.0.1:42000", projectDir: "/engine/location", hostname: "127.0.0.1", port: 42000,
      opencodeUsername: "selected-user", opencodePassword: "selected-password",
    });
    assert.equal(embeddedWorkspaceIdForPath(config, "/cases/missing", "linux"), null);
    assert.equal(embeddedWorkspaceIdForPath(config, "", "linux"), null);
    assert.equal(embeddedWorkspaceIdForPath(config, "/cases/SELECTED", "linux"), null);
    assert.equal(embeddedOpencodeConnection(config, "missing"), null);
    assert.equal(embeddedOpencodeConnection(config, "/cases/selected"), null);
    assert.equal(embeddedOpencodeConnection({ ...config, workspaces: [config.workspaces[1], config.workspaces[1]] }, "selected"), null);
    const selection = { id: "selected", path: "/original/selection" };
    assert.equal(embeddedWorkspaceIdForPath(config, selection.path, "linux", selection), "selected");
    assert.equal(embeddedWorkspaceIdForPath(config, "/original/SELECTION", "linux", selection), null);
    assert.equal(embeddedWorkspaceIdForPath({ ...config, workspaces: [...config.workspaces, { id: "conflict", path: selection.path }] }, selection.path, "linux", selection), null);
  });

  it("reads newly published lifecycle credentials and preserves unauthenticated standalone connections", () => {
    const config = { workspaces: [{ id: "current", path: "/cases/current" }], opencodeBaseUrl: "http://127.0.0.1:41000", opencodeUsername: "engine", opencodePassword: "before" };
    assert.equal(embeddedOpencodeConnection(config, "current").opencodePassword, "before");
    Object.assign(config, { opencodeBaseUrl: "http://127.0.0.1:41001", opencodePassword: "after" });
    const rotated = embeddedOpencodeConnection(config, "current");
    assert.equal(rotated.opencodePassword, "after");
    assert.equal(rotated.port, 41001);
    assert.equal(embeddedOpencodeConnection({ workspaces: config.workspaces, opencodeBaseUrl: config.opencodeBaseUrl }, "current").opencodePassword, null);
    assert.equal(embeddedOpencodeConnection({ workspaces: config.workspaces }, "current"), null);
  });

  it("matches Windows drive paths and extended paths without crossing projects", () => {
    const config = { opencodeBaseUrl: "http://127.0.0.1:41000", workspaces: [{ id: "current", path: "C:\\Cases\\Current", opencodePassword: "private" }] };
    assert.equal(embeddedWorkspaceIdForPath(config, "c:/cases/current", "win32"), "current");
    assert.equal(embeddedWorkspaceIdForPath(config, "\\\\?\\C:\\Cases\\Current", "win32"), "current");
    assert.equal(embeddedWorkspaceIdForPath(config, "C:\\Cases\\Current-other", "win32"), null);
  });

  it("keeps the captured project identity when a mapped drive becomes a UNC alias and local engine home", () => {
    const workspace = { id: "matter", path: "J:\\Matter" };
    const config = { opencodeBaseUrl: "http://127.0.0.1:41000", workspaces: [workspace] };
    const id = embeddedWorkspaceIdForPath(config, "j:/Matter", "win32");
    Object.assign(workspace, { path: "C:\\Users\\Person\\AppData\\Local\\LegalWork\\Projects\\matter", previousPath: "\\\\server\\share\\Matter", contentPath: "\\\\server\\share\\Matter" });
    assert.equal(embeddedOpencodeConnection(config, id).projectDir, workspace.path);
    assert.equal(embeddedOpencodeConnection(config, id).baseUrl, config.opencodeBaseUrl);
    assert.equal(embeddedWorkspaceIdForPath(config, "\\\\?\\UNC\\SERVER\\share\\Matter", "win32"), id);
    config.workspaces = [];
    assert.equal(embeddedOpencodeConnection(config, id), null);
  });
});

describe("host-owned image runtime modules", () => {
  // Windows 8.3 and long user-directory names can identify the same file.
  const physical = filename => realpathSync.native(filename);
  it("resolves physical packaged modules and rejects missing or escaping dependencies", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "image-runtime-"));
    try {
      const resourcesPath = path.join(root, "Resources");
      const modules = path.join(resourcesPath, "app.asar.unpacked", "node_modules");
      for (const name of ["@napi-rs/canvas", "image-size"]) {
        const directory = path.join(modules, name);
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, "package.json"), JSON.stringify({ name, main: "index.cjs" }));
        await writeFile(path.join(directory, "index.cjs"), "");
      }
      const options = { isPackaged: true, resourcesPath, serverEntry: path.join(root, "unrelated", "embedded.js") };
      const result = toolImageRasterModules(options);
      assert.deepEqual({ canvas: physical(result.canvas), imageSize: physical(result.imageSize) }, {
        canvas: physical(path.join(modules, "@napi-rs/canvas/index.cjs")),
        imageSize: physical(path.join(modules, "image-size/index.cjs")),
      });
      await rm(path.join(modules, "image-size"), { recursive: true });
      assert.throws(() => toolImageRasterModules(options), /Cannot find module|ENOENT/);
      const outside = path.join(root, "outside");
      await mkdir(outside);
      await writeFile(path.join(outside, "index.cjs"), "");
      await writeFile(path.join(outside, "package.json"), JSON.stringify({ main: "index.cjs" }));
      await symlink(outside, path.join(modules, "image-size"), process.platform === "win32" ? "junction" : "dir");
      assert.throws(() => toolImageRasterModules(options), /escapes the unpacked application/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("uses the server's installed dependencies in development", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "image-runtime-dev-"));
    try {
      for (const name of ["@napi-rs/canvas", "image-size"]) {
        const directory = path.join(root, "server/node_modules", name);
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, "package.json"), JSON.stringify({ main: "index.cjs" }));
        await writeFile(path.join(directory, "index.cjs"), "");
      }
      const result = toolImageRasterModules({ isPackaged: false, resourcesPath: "/unrelated/Electron", serverEntry: path.join(root, "server/dist/embedded.js") });
      assert.equal(physical(result.canvas), physical(path.join(root, "server/node_modules/@napi-rs/canvas/index.cjs")));
      assert.equal(physical(result.imageSize), physical(path.join(root, "server/node_modules/image-size/index.cjs")));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe("bundled OpenCode SDK location", () => {
  it("uses the staged desktop SDK in development even when Electron has a resourcesPath", () => {
    assert.equal(bundledOpencodeSdkDirectory({ isPackaged: false, resourcesPath: "/Electron.app/Contents/Resources", desktopRoot: "/checkout/apps/desktop" }), path.join("/checkout/apps/desktop/resources/opencode-sdk"));
  });
  it("uses only the application resources in a packaged build", () => {
    assert.equal(bundledOpencodeSdkDirectory({ isPackaged: true, resourcesPath: "/LegalWork.app/Contents/Resources", desktopRoot: "/unrelated/checkout" }), path.join("/LegalWork.app/Contents/Resources/opencode-sdk"));
  });
});

describe("alignWindowsOpencodeConfigEnv", () => {
  it("keeps the engine and LegalWork on OpenCode's existing Windows config root", () => {
    const env = { APPDATA: "C:\\Users\\lawyer\\AppData\\Roaming" };
    assert.equal(alignWindowsOpencodeConfigEnv(env, "win32", "C:\\Users\\lawyer").XDG_CONFIG_HOME, path.join("C:\\Users\\lawyer", ".config"));
    assert.equal(env.OPENCODE_CONFIG_DIR, undefined);
  });

  it("preserves an explicit XDG config home", () => {
    const env = { APPDATA: "C:\\Users\\lawyer\\AppData\\Roaming", XDG_CONFIG_HOME: "D:\\opencode" };
    assert.equal(alignWindowsOpencodeConfigEnv(env, "win32").XDG_CONFIG_HOME, "D:\\opencode");
    assert.equal(env.OPENCODE_CONFIG_DIR, undefined);
  });

  it("preserves an explicit OpenCode config directory", () => {
    const env = { APPDATA: "C:\\Users\\lawyer\\AppData\\Roaming", OPENCODE_CONFIG_DIR: "D:\\opencode" };
    assert.equal(alignWindowsOpencodeConfigEnv(env, "win32").OPENCODE_CONFIG_DIR, "D:\\opencode");
    assert.equal(env.XDG_CONFIG_HOME, path.join(os.homedir(), ".config"));
  });

  it("does not change Unix config paths", () => {
    const env = { APPDATA: "/other" };
    assert.equal(alignWindowsOpencodeConfigEnv(env, "darwin").XDG_CONFIG_HOME, undefined);
  });
});

describe("opencodeHomeEnvFromRoot", () => {
  it("points every OpenCode dir under the app-owned root", () => {
    const root = path.join("/tmp", "userData", "opencode-home");
    const env = opencodeHomeEnvFromRoot(root);
    assert.equal(env.XDG_CONFIG_HOME, path.join(root, "config"));
    assert.equal(env.XDG_DATA_HOME, path.join(root, "data"));
    assert.equal(env.XDG_CACHE_HOME, path.join(root, "cache"));
    assert.equal(env.XDG_STATE_HOME, path.join(root, "state"));
    // The config dir must live under XDG_CONFIG_HOME so opencode and any XDG
    // reader agree on the same location.
    assert.equal(env.OPENCODE_CONFIG_DIR, path.join(env.XDG_CONFIG_HOME, "opencode"));
  });
});

describe("prioritizeWorkspacePaths", () => {
  it("keeps the active runtime workspace first", () => {
    assert.deepEqual(
      prioritizeWorkspacePaths("/workspace/current", ["/workspace/other", "/workspace/current"]),
      ["/workspace/current", "/workspace/other"],
    );
  });

  it("dedupes equivalent paths", () => {
    assert.deepEqual(
      prioritizeWorkspacePaths("/workspace/current/../current", ["/workspace/current"]),
      ["/workspace/current/../current"],
    );
  });
});

describe("seedWorkspacePathsForEmbeddedServer", () => {
  it("uses persisted server config instead of Electron workspace state once config exists", () => {
    assert.deepEqual(
      seedWorkspacePathsForEmbeddedServer(["/workspace/legacy"], true),
      [],
    );
  });

  it("seeds from Electron workspace state before server config exists", () => {
    assert.deepEqual(
      seedWorkspacePathsForEmbeddedServer(["/workspace/first"], false),
      ["/workspace/first"],
    );
  });
});

describe("selectStickyLegalworkPortWorkspace", () => {
  it("uses the requested workspace even when server config owns workspace loading", () => {
    assert.equal(
      selectStickyLegalworkPortWorkspace(["/workspace/current"], []),
      "/workspace/current",
    );
  });

  it("falls back to server workspace paths when no requested path is available", () => {
    assert.equal(
      selectStickyLegalworkPortWorkspace([], ["/workspace/from-server"]),
      "/workspace/from-server",
    );
  });
});

describe("commandMatchesPackagedSidecar", () => {
  it("matches packaged opencode sidecars with platform suffixes", () => {
    assert.equal(
      commandMatchesPackagedSidecar(
        "/Applications/LegalWork.app/Contents/Resources/sidecars/opencode-aarch64-apple-darwin serve --hostname 127.0.0.1 --port 49174 --cors *",
        ["/Applications/LegalWork.app/Contents/Resources/sidecars"],
      ),
      true,
    );
  });

  it("does not match unrelated opencode processes outside sidecar directories", () => {
    assert.equal(
      commandMatchesPackagedSidecar(
        "/usr/local/bin/opencode serve --hostname 127.0.0.1 --port 49174",
        ["/Applications/LegalWork.app/Contents/Resources/sidecars"],
      ),
      false,
    );
  });
});

describe("resolveLegalworkServerConfigPath", () => {
  it("respects explicit server config path", () => {
    assert.equal(
      resolveLegalworkServerConfigPath({ LEGALWORK_SERVER_CONFIG: "/tmp/legalwork/server.json" }),
      path.resolve("/tmp/legalwork/server.json"),
    );
  });

  it("uses XDG config home on Unix", () => {
    if (process.platform === "win32") return;
    assert.equal(
      resolveLegalworkServerConfigPath({ XDG_CONFIG_HOME: "/tmp/xdg" }),
      "/tmp/xdg/legalwork/server.json",
    );
  });
});

describe("packaged Node runtime", () => {
  it("requires the bundled executable on every platform", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "legalwork-node-runtime-"));
    try {
      assert.throws(() => bundledNodeDirectory(root), /Bundled Node runtime is missing/);
      await mkdir(path.join(root, "node"));
      await writeFile(path.join(root, "node", "node"), "fixture");
      await writeFile(path.join(root, "node", "node.exe"), "fixture");
      /** @type {NodeJS.Platform[]} */
      const platforms = ["darwin", "linux", "win32"];
      for (const platform of platforms) assert.equal(bundledNodeDirectory(root, platform), path.join(root, "node"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("node shim", () => {
  it("names the shim node.cmd on Windows and node elsewhere", () => {
    assert.equal(nodeShimFileName("win32"), "node.cmd");
    assert.equal(nodeShimFileName("darwin"), "node");
    assert.equal(nodeShimFileName("linux"), "node");
  });

  it("re-execs the app binary in Node mode on posix", () => {
    assert.equal(
      nodeShimScriptContent("/Applications/LegalWork.app/Contents/MacOS/LegalWork", "darwin"),
      '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "/Applications/LegalWork.app/Contents/MacOS/LegalWork" "$@"\n',
    );
  });

  it("re-execs the app binary in Node mode on Windows", () => {
    assert.equal(
      nodeShimScriptContent("C:\\Program Files\\LegalWork\\LegalWork.exe", "win32"),
      '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"C:\\Program Files\\LegalWork\\LegalWork.exe" %*\r\n',
    );
  });
});

// 🟡 LAWOSS: pribalený Node musí v zabalenej appke vyhrať nad starým systémovým,
// inak ESM bundle OKF (okf.js, okf-memory.js) bez package.json nenaštartuje.
describe("PATH potomkov a pribalený Node", () => {
  async function layout() {
    const root = await mkdtemp(path.join(os.tmpdir(), "lawoss-child-path-"));
    const dirs = {
      root,
      sidecars: path.join(root, "sidecars"),
      node: path.join(root, "node"),
      shim: path.join(root, "node-shim"),
      systemNode: path.join(root, "system-node"),
      other: path.join(root, "other"),
    };
    for (const dir of [dirs.sidecars, dirs.node, dirs.shim, dirs.systemNode, dirs.other]) await mkdir(dir);
    return dirs;
  }

  it("zabalená appka dá pribalený Node hneď za sidecary, pred systémový PATH", async () => {
    const dirs = await layout();
    try {
      const missing = path.join(dirs.root, "missing-sidecars");
      const systemPath = [dirs.systemNode, dirs.other].join(path.delimiter);
      const entries = childProcessPath([missing, dirs.sidecars], systemPath, dirs.node, true).split(path.delimiter);
      assert.deepEqual(entries.slice(0, 2), [dirs.sidecars, dirs.node]);
      assert.ok(entries.indexOf(dirs.systemNode) > entries.indexOf(dirs.node));
      assert.ok(entries.includes(dirs.other));
      assert.ok(!entries.includes(missing));
    } finally {
      await rm(dirs.root, { recursive: true, force: true });
    }
  });

  it("pribalený Node už v PATH používateľa sa neopakuje", async () => {
    const dirs = await layout();
    try {
      const systemPath = [dirs.systemNode, dirs.node].join(path.delimiter);
      const entries = childProcessPath([dirs.sidecars], systemPath, dirs.node, true).split(path.delimiter);
      assert.equal(entries.indexOf(dirs.node), 1);
      assert.equal(entries.filter((entry) => entry === dirs.node).length, 1);
    } finally {
      await rm(dirs.root, { recursive: true, force: true });
    }
  });

  it("vo vývoji ostáva shim Electronu na konci ako v upstreame", async () => {
    const dirs = await layout();
    try {
      const entries = childProcessPath([dirs.sidecars], dirs.systemNode, dirs.shim, false).split(path.delimiter);
      assert.equal(entries[0], dirs.sidecars);
      assert.equal(entries.at(-1), dirs.shim);
      assert.ok(entries.indexOf(dirs.systemNode) < entries.indexOf(dirs.shim));
    } finally {
      await rm(dirs.root, { recursive: true, force: true });
    }
  });

  it("bez shimu vo vývoji pridá len sidecary", async () => {
    const dirs = await layout();
    try {
      const entries = childProcessPath([dirs.sidecars], dirs.systemNode, null, false).split(path.delimiter);
      assert.equal(entries[0], dirs.sidecars);
      assert.equal(entries.at(-1), dirs.systemNode);
    } finally {
      await rm(dirs.root, { recursive: true, force: true });
    }
  });
});


// LAWOSS v0.3.26: lokálne úložisko projektov je vypnuté a runtime.mjs ponecháva priečinok v Dokumentoch
// (upstream presunul projekty do dát aplikácie); test overuje správanie LAWOSS.
describe("desktop project storage", () => {
  it("keeps macOS projects in Documents outside the app installation and engine home", () => {
    assert.equal(desktopProjectsDirectory("/Users/chris/Documents", false, "darwin"), "/Users/chris/Documents/LegalWork/Projects");
  });
  it("uses the exact Windows known-folder location, including redirected Documents", () => {
    assert.equal(desktopProjectsDirectory("D:\\OneDrive - Firm\\Documents", false, "win32"), "D:\\OneDrive - Firm\\Documents\\LegalWork\\Projects");
    assert.equal(desktopProjectsDirectory("\\\\fileserver\\users\\chris\\Documents", false, "win32"), "\\\\fileserver\\users\\chris\\Documents\\LegalWork\\Projects");
  });
  it("keeps development-created projects separate from released app projects", () => {
    assert.equal(desktopProjectsDirectory("/Users/chris/Documents", true, "darwin"), "/Users/chris/Documents/LegalWork Dev/Projects");
  });
});


describe("selected existing project startup", () => {
  for (const appFiles of ["inside", "outside"]) {
    for (const kind of ["missing", "file"]) {
      it(`refuses ${kind} selected root before provisioning or runtime reset (${appFiles})`, async () => {
        const root=await mkdtemp(path.join(os.tmpdir(),"lawoss-runtime-missing-"));
        try {
          const selected=path.join(root,"selected-project");
          if(kind==="file")await writeFile(selected,"Synthetic source bytes");
          const manager=createRuntimeManager({app:{isPackaged:true,getPath:key=>key==="exe"?path.join(root,"app","Electron"):root},desktopRoot:path.join(root,"desktop"),listLocalWorkspacePaths:async()=>[],listLocalWorkspaceAppFiles:async()=>({}),listLocalWorkspaces:async()=>[],reconnectHostWorkspace:async()=>null,recorder:undefined,onSidecarExit:()=>{},getApprovalWindow:()=>null,modelDownloadFetch:undefined});
          const before=await manager.engineInfo();
          await assert.rejects(manager.engineStart(selected,{appFiles}),/Project folder is unavailable/);
          assert.deepEqual(await manager.engineInfo(),before,"Unavailable project must not disturb a runtime or its lifecycle");
          if(kind==="missing")assert.equal(await stat(selected).then(()=>true,()=>false),false,"No replacement empty directory may be created");
          else assert.equal(await readFile(selected,"utf8"),"Synthetic source bytes");
        } finally {await rm(root,{recursive:true,force:true});}
      });
    }
  }
});

for (const appFiles of ["inside","outside"]) it(`existing canonical aliases still reach ordinary runtime startup (${appFiles})`, async()=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),"lawoss-runtime-existing-")));
 // LAWOSS v2: startup and doctor verify the engine against the prepared selection; register an inert candidate.
 const ownedBinary=await registerInertOpencodeCandidate(root);
 const controlledCalls=[],unexpectedSync=[],unexpectedAsync=[];
 const syncMock=mock.method(childProcess,"spawnSync",(program,argv,options)=>{
  if(program==="/usr/libexec/path_helper"||program==="ps")return {status:0,stdout:"",stderr:""};
  if(program!==ownedBinary){unexpectedSync.push(program);throw new Error("Unowned diagnostic subprocess denied");}
  controlledCalls.push({argv,options});
  return {status:0,stdout:"synthetic-version",stderr:""};
 });
 const asyncMock=mock.method(childProcess,"spawn",()=>{unexpectedAsync.push(true);throw new Error("Unexpected startup child denied");});
 syncBuiltinESMExports();
 try {
  const target=path.join(root,"actual"),alias=path.join(root,"alias");await mkdir(target);await symlink(target,alias,process.platform==="win32"?"junction":"dir");
  const manager=createRuntimeManager({app:{isPackaged:true,getPath:key=>key==="exe"?path.join(root,"app","Electron"):root},desktopRoot:path.join(root,"desktop"),listLocalWorkspacePaths:async()=>[],listLocalWorkspaceAppFiles:async()=>({}),listLocalWorkspaces:async()=>[],reconnectHostWorkspace:async()=>null,recorder:undefined,onSidecarExit:()=>{},getApprovalWindow:()=>null,modelDownloadFetch:undefined});
  // This Node fixture has no packaged Node binary. The real existing-root
  // precondition must pass, without pretending the Electron engine launched.
  await assert.rejects(manager.engineStart(alias,{appFiles,opencodeBinPath:ownedBinary}),error=>!String(error).includes("Project folder is unavailable"));
  assert.equal((await manager.engineInfo()).lifecycleState,"error");
  assert.equal(unexpectedSync.length,0,"Automatic error diagnostics must not attempt an ambient binary");
  assert.equal(unexpectedAsync.length,0,"Startup must not attempt any real engine child");
  assert.deepEqual(controlledCalls,[
   {argv:["--version"],options:{encoding:"utf8",timeout:2000,maxBuffer:1048576,windowsHide:true}},
   {argv:["serve","--help"],options:{encoding:"utf8",timeout:2000,maxBuffer:1048576,windowsHide:true}},
  ],"Real startup-error catch must exercise both controlled doctor calls");
  assert.equal((await stat(target)).isDirectory(),true);
  assert.equal(await stat(path.join(target,".opencode")).then(()=>true,()=>false),appFiles==="inside");
 }finally{syncMock.mock.restore();asyncMock.mock.restore();syncBuiltinESMExports();await rm(root,{recursive:true,force:true});}
});

describe("Rust desktop proxy ownership", () => {
  it("reuses engine startup but returns the current server after fallback and restart", async () => {
    const first = { baseUrl: "http://127.0.0.1:18100", clientToken: "fixture-first" };
    const direct = { baseUrl: "http://127.0.0.1:18101", clientToken: "fixture-first" };
    const restarted = { baseUrl: "http://127.0.0.1:18102", clientToken: "fixture-next" };
    let active = first;
    let starts = 0;
    const engine = { running: true };
    const gate = createRuntimeBootstrapGate(async () => {
      starts++;
      return { ok: true, legalworkServer: first, engine };
    });
    const read = () => rustRuntimeBootstrap(gate, async () => active);
    for (const connection of [first, direct, restarted]) {
      active = connection;
      const current = await read();
      assert.equal(current.legalworkServer, connection);
      assert.equal(current.engine, engine);
    }
    assert.equal(starts, 1);
    const failure = { ok: false, error: "fixture" };
    assert.equal(await rustRuntimeBootstrap(async () => failure, () => assert.fail("failed boot")), failure);
  });

  const tokens = { clientToken: "fixture-client", hostToken: "fixture-host" };
  const node = { port: 18100, url: "http://127.0.0.1:18100" };
  const log = { warn() {}, info() {} };

  it("falls back on a missing executable without an unhandled spawn error", async () => {
    const published = [];
    const front = createRustFront(tokens, value => published.push(value), {
      binary: path.join(os.tmpdir(), "lawoss-missing-test-binary", "no-such-executable"), log,
    });
    try {
      await front.connect(node);
      assert.deepEqual(published, [node]);
    } finally { await front.stop(); }
  });

  it("publishes only ready ports, replaces a front once, and restores Node after a crash", { timeout: 15_000 }, async () => {
    const childScript = `
      const http = require("node:http");
      process.stdin.once("data", data => {
        const { clientToken, hostToken } = JSON.parse(data);
        if (clientToken !== "fixture-client" || hostToken !== "fixture-host") process.exit(2);
        const server = http.createServer((request, response) => {
          if (request.url === "/lawoss/rust/health" && request.method === "HEAD") {
            response.writeHead(200, {"x-lawoss-served-by": "rust"}).end();
          } else response.writeHead(404).end();
        });
        server.listen(0, "127.0.0.1", () => console.log(server.address().port));
      });
      process.stdin.on("end", () => process.exit(0));
    `;
    const spawn = childProcess.spawn;
    const children = [];
    const launches = [];
    const adapter = mock.method(childProcess, "spawn", (_binary, args, options) => {
      launches.push([args, options.env]);
      const child = spawn(process.execPath, ["-e", childScript], options);
      children.push(child);
      return child;
    });
    syncBuiltinESMExports();
    const published = [];
    let reportFallback;
    const fallback = new Promise(resolve => { reportFallback = () => resolve(undefined); });
    const next = { port: 18101, url: "http://127.0.0.1:18101" };
    const front = createRustFront(tokens, value => {
      published.push(value);
      if (value === next) reportFallback();
    }, { binary: "fixture", log });
    try {
      const first = front.connect(node);
      assert.deepEqual(published, []);
      await Promise.all([first, front.connect(node)]);
      assert.equal(launches.length, 1);
      assert.deepEqual(launches[0], [["--desktop-stdio", "--upstream", node.url], rustFrontEnv()]);
      assert.equal(published.length, 1);
      assert.notEqual(published[0].url, node.url);
      assert.equal(front.upstreamPort, node.port);
      await front.connect(next);
      assert.equal(children.length, 2);
      assert.equal(children[0].exitCode, 0);
      assert.equal(published.length, 2);
      assert.notEqual(published[1].url, next.url);
      children[1].kill("SIGKILL");
      await fallback;
      assert.deepEqual(published.slice(2), [next]);
      await front.connect(next); // delayed adoption of the original server handle
      assert.deepEqual(published.slice(2), [next]);
      assert.equal(children.length, 2);
      await front.connect(node);
      await front.stop();
      assert.equal(children[2].exitCode, 0);
      assert.equal(published.length, 4);
      await front.connect(next);
      assert.equal(children.length, 3);
    } finally {
      adapter.mock.restore();
      syncBuiltinESMExports();
      await front.stop();
    }
  });

  it("stops a silent startup and never publishes a retired generation", { timeout: 10_000 }, async () => {
    const spawn = childProcess.spawn;
    const children = [];
    const adapter = mock.method(childProcess, "spawn", (_binary, _args, options) => {
      const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], options);
      children.push(child);
      return child;
    });
    syncBuiltinESMExports();
    const published = [];
    const front = createRustFront(tokens, value => published.push(value), { binary: "fixture", log, timeoutMs: 200 });
    try {
      await front.connect(node);
      assert.deepEqual(published, [node]);
      const replaced = front.connect({ port: 18102, url: "http://127.0.0.1:18102" });
      await front.stop();
      await replaced;
      assert.equal(children.length, 1);
      assert.ok(children[0].exitCode !== null || children[0].signalCode !== null);
      assert.deepEqual(published, [node]);
    } finally {
      adapter.mock.restore();
      syncBuiltinESMExports();
      await front.stop();
    }
  });
});

it("rust front env passes only the non-secret feature switches", () => {
  const env = rustFrontEnv({ LAWOSS_DEADLINE_WORKFLOW: "1", OPENAI_API_KEY: "secret", HOME: "/x" });
  assert.deepEqual(env, { RUST_LOG: "warn", LAWOSS_DEADLINE_WORKFLOW: "1" });
});
