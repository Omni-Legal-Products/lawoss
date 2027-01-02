// LAWOSS #727: natívny hostiteľ Chrome, most v appke a obsluha požiadaviek rozšírenia. Syntetické súbory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHROME_ORIGIN, createChromeBridge, hostManifest, launcherScript, nativeHostManifestPaths, socketPath, WINDOWS_REGISTRY_KEYS } from "./lawoss-chrome-bridge.mjs";
import { acceptedRequest, frame, takeFrames } from "./lawoss-chrome-host.mjs";
import { checkedDownload, createChromeFilingHandlers, filingWorkspaces, fileSha256, matterFor } from "./lawoss-chrome-filing.mjs";

const hostFile = fileURLToPath(new URL("./lawoss-chrome-host.mjs", import.meta.url));

/** @param {any} t @param {(request: any) => Promise<object>} [handle] */
async function fixture(t, handle = async () => ({ status: "saved", inputId: "IN-001" })) {
  const root = await mkdtemp(path.join(tmpdir(), "lw-chr-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  await mkdir(home);
  const calls = [];
  const bridge = createChromeBridge({
    platform: "darwin", dataDir: path.join(root, "data"), home, version: "0.0.0-syn",
    node: () => ({ node: process.execPath }), hostSource: () => readFile(hostFile, "utf8"),
    handle: async request => { calls.push(request); return handle(request); },
  });
  t.after(() => bridge.dispose());
  return { root, home, bridge, calls };
}

/** Spustí spúšťač tak ako Chrome: pôvod ako prvý argument, rámované správy na stdin. */
function runLauncher(launcher, origin, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(launcher, [origin], { stdio: ["pipe", "pipe", "inherit"] });
    let out = Buffer.alloc(0);
    child.stdout.on("data", chunk => { out = Buffer.concat([out, chunk]); });
    child.on("error", reject);
    child.on("close", () => resolve(takeFrames(out).messages));
    for (const message of messages) child.stdin.write(frame(message));
    child.stdin.end();
  });
}

const rawSocket = (file, line) => new Promise(resolve => {
  const socket = connect(file, () => socket.write(`${line}\n`));
  let data = "";
  socket.on("data", chunk => { data += chunk; });
  socket.on("close", () => resolve(JSON.parse(data || "null")));
});

test("launcher quoting, manifest and accepted commands", () => {
  assert.equal(launcherScript({ node: "/Apps/L'X.app/node" }, "/d/host.mjs"), "#!/bin/sh\nexec '/Apps/L'\\''X.app/node' '/d/host.mjs' \"$@\"\n");
  assert.match(launcherScript({ node: "/e", runAsNode: true }, "/h"), /ELECTRON_RUN_AS_NODE=1 exec/);
  assert.deepEqual(hostManifest("/x").allowed_origins, [CHROME_ORIGIN]);
  assert.equal(acceptedRequest({ command: "deleteMessage" }), null);
  assert.equal(acceptedRequest({ command: "saveToMatter" }), null);
  assert.deepEqual(acceptedRequest({ command: "saveToMatter", download: { id: "3", path: "/a", host: "www.slovensko.sk", size: 1, html: "<x>" } }),
    { command: "saveToMatter", download: { id: 3, path: "/a", host: "www.slovensko.sk", size: 1 } });
  assert.throws(() => takeFrames(Buffer.from([0xff, 0xff, 0xff, 0x7f])));
});

test("Windows launcher is a .cmd with escaped percent signs and the bundled node.exe; the bridge uses a random named pipe", () => {
  assert.equal(launcherScript({ node: "C:\\Program Files\\LAWOSS\\resources\\node\\node.exe" }, "C:\\Users\\A%B\\host.mjs", "win32"),
    "@echo off\r\n\"%SystemRoot%\\System32\\chcp.com\" 65001 >nul\r\n\"C:\\Program Files\\LAWOSS\\resources\\node\\node.exe\" \"%~dp0host.mjs\" %*\r\n");
  assert.match(launcherScript({ node: "C:\\A%B\\e.exe" }, "h", "win32"), /\r\n"C:\\A%%B\\e\.exe" /);
  assert.match(launcherScript({ node: "e.exe", runAsNode: true }, "h", "win32"), /\r\nset ELECTRON_RUN_AS_NODE=1\r\n"e.exe"/);
  const pipe = socketPath("C:\\data", "C:\\tmp", "win32");
  assert.match(pipe, /^\\\\\.\\pipe\\lawoss-chrome-[0-9a-f]{24}$/);
  assert.notEqual(pipe, socketPath("C:\\data", "C:\\tmp", "win32"));
  assert.deepEqual(WINDOWS_REGISTRY_KEYS, [
    "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\sk.lawoss.slovensko_sk",
    "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\sk.lawoss.slovensko_sk",
    "HKCU\\Software\\Chromium\\NativeMessagingHosts\\sk.lawoss.slovensko_sk",
  ]);
});

test("on Windows enabling registers our manifest in HKCU for Chrome, Edge and Chromium and disabling removes only our keys", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "lw-chr-win-"));
  // Mimo Windows vznikne „rúra“ ako relatívny Unix socket v pracovnom priečinku; preto dočasný priečinok.
  const cwd = process.cwd();
  process.chdir(root);
  t.after(async () => { process.chdir(cwd); await rm(root, { recursive: true, force: true }); });
  const keys = new Map();
  const registry = { get: async key => keys.get(key) ?? null, set: async (key, value) => { keys.set(key, value); }, remove: async key => { keys.delete(key); } };
  const dataDir = path.join(root, "data");
  const bridge = createChromeBridge({
    platform: "win32", dataDir, home: root, registry, version: "0.0.0-syn",
    node: () => ({ node: "C:\\LAWOSS\\node.exe" }), hostSource: async () => "// host", handle: async () => ({ status: "saved" }),
  });
  t.after(() => bridge.dispose());
  assert.deepEqual(await bridge.enable(), { supported: true, enabled: true, listening: true, extensionId: "mijokdkhlcagmgedbdkpbnlpfggnpbod" });
  const manifest = path.join(dataDir, "sk.lawoss.slovensko_sk.json");
  assert.deepEqual([...keys.values()], [manifest, manifest, manifest]);
  const written = JSON.parse(await readFile(manifest, "utf8"));
  assert.equal(written.path, path.join(dataDir, "lawoss-chrome-host.cmd"));
  assert.deepEqual(written.allowed_origins, [CHROME_ORIGIN]);
  assert.match(await readFile(written.path, "utf8"), /\r\n"C:\\LAWOSS\\node\.exe" "%~dp0host\.mjs" %\*\r\n$/);
  const config = JSON.parse(await readFile(path.join(dataDir, "bridge.json"), "utf8"));
  assert.match(config.socket, /^\\\\\.\\pipe\\lawoss-chrome-/);
  assert.deepEqual(await rawSocket(config.socket, JSON.stringify({ token: config.token, request: { command: "status" } })), { status: "ready", app: "LAWOSS", version: "0.0.0-syn" });
  // Druhé zapnutie ponechá meno rúry aj token.
  await bridge.dispose();
  const again = createChromeBridge({ platform: "win32", dataDir, home: root, registry, node: () => ({ node: "n.exe" }), hostSource: async () => "", handle: async () => ({}) });
  t.after(() => again.dispose());
  await writeFile(written.path, "starý spúšťač");
  assert.equal(await again.start(), true);
  assert.match(await readFile(written.path, "utf8"), /"n\.exe" "%~dp0host\.mjs"/);
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, "bridge.json"), "utf8")), config);
  keys.set(WINDOWS_REGISTRY_KEYS[1], "C:\\Someone\\else.json");
  assert.equal((await again.disable()).enabled, false);
  assert.deepEqual([...keys.entries()], [[WINDOWS_REGISTRY_KEYS[1], "C:\\Someone\\else.json"]]);
  await assert.rejects(readFile(manifest));
});

test("the Windows launcher works for an account name with diacritics", { skip: process.platform !== "win32" }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "lw-chr-cmd-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = path.join(root, "Ľubomír Šťastný"), runtime = path.join(root, "Programy účtu");
  await mkdir(data);
  await symlink(path.dirname(process.execPath), runtime, "junction");
  const launcher = path.join(data, "lawoss-chrome-host.cmd");
  await writeFile(path.join(data, "host.mjs"), "process.stdout.write(process.argv[2]);");
  await writeFile(launcher, launcherScript({ node: path.join(runtime, path.basename(process.execPath)) }, path.join(data, "host.mjs"), "win32"));
  const out = await new Promise((resolve, reject) => {
    const child = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `""${launcher}" ${CHROME_ORIGIN}"`], { stdio: ["ignore", "pipe", "inherit"], windowsVerbatimArguments: true });
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    child.on("error", reject);
    child.on("close", () => resolve(text));
  });
  assert.equal(out, CHROME_ORIGIN);
});

test("enabling registers only for our extension; Chrome reaches the app only with our origin and token", { skip: process.platform === "win32" }, async t => {
  const { home, bridge, calls } = await fixture(t);
  assert.equal((await bridge.status()).enabled, false);
  await mkdir(path.join(home, "Library", "Application Support", "Chromium"), { recursive: true });
  const status = await bridge.enable();
  assert.deepEqual([status.enabled, status.listening], [true, true]);
  const [chrome, beta, chromium] = nativeHostManifestPaths(home);
  assert.equal(JSON.parse(await readFile(chrome, "utf8")).path, bridge.files.launcher);
  assert.equal(JSON.parse(await readFile(chromium, "utf8")).allowed_origins[0], CHROME_ORIGIN);
  await assert.rejects(stat(beta));
  assert.equal((await stat(bridge.files.config)).mode & 0o777, 0o600);
  assert.equal((await stat(bridge.files.socket)).mode & 0o077, 0);

  assert.deepEqual(await runLauncher(bridge.files.launcher, CHROME_ORIGIN, [
    { command: "status" },
    { command: "saveToMatter", download: { id: 1, path: "/Users/syn/Downloads/a.pdf", host: "www.slovensko.sk", size: 3 } },
    { command: "markDelivered" },
  ]), [{ status: "ready", app: "LAWOSS", version: "0.0.0-syn" }, { status: "saved", inputId: "IN-001" }, { status: "invalid" }]);
  assert.equal(calls.length, 1);
  assert.deepEqual(await runLauncher(bridge.files.launcher, "chrome-extension://abcdefghijklmnopabcdefghijklmnop/", [{ command: "status" }]), [{ status: "disconnected" }]);
  assert.deepEqual(await rawSocket(bridge.files.socket, JSON.stringify({ token: "x", request: { command: "status" } })), { status: "unauthorized" });

  await bridge.disable();
  for (const file of [chrome, chromium, bridge.files.config, bridge.files.launcher, bridge.files.socket]) await assert.rejects(stat(file));
  assert.equal((await bridge.status()).enabled, false);
});

test("a second request while the lawyer is answering a dialog is refused as busy", { skip: process.platform === "win32" }, async t => {
  /** @type {() => void} */
  let release = () => {};
  const { bridge } = await fixture(t, () => new Promise(resolve => { release = () => resolve({ status: "cancelled" }); }));
  await bridge.enable();
  const config = JSON.parse(await readFile(bridge.files.config, "utf8"));
  const request = JSON.stringify({ token: config.token, request: { command: "prepareForFiling" } });
  const first = rawSocket(bridge.files.socket, request);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(await rawSocket(bridge.files.socket, request), { status: "busy" });
  release();
  assert.deepEqual(await first, { status: "cancelled" });
});

test("other platforms never register a host", async () => {
  const bridge = createChromeBridge({ platform: "linux", dataDir: "/nonexistent", home: "/nonexistent", node: () => ({ node: "x" }), hostSource: async () => "", handle: async () => ({}) });
  assert.deepEqual(await bridge.enable(), { supported: false, enabled: false, listening: false, extensionId: "mijokdkhlcagmgedbdkpbnlpfggnpbod" });
});

async function office(t) {
  const root = await mkdtemp(path.join(tmpdir(), "lw-chr-off-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const client = path.join(home, "Kancelaria", "Klient SYN");
  await mkdir(path.join(client, "2026-001"), { recursive: true });
  await mkdir(path.join(home, "Downloads"), { recursive: true });
  await mkdir(path.join(home, "Library"), { recursive: true });
  await mkdir(path.join(home, "AppData", "Local"), { recursive: true });
  await writeFile(path.join(home, "AppData", "Local", "x.pdf"), "%PDF");
  const download = path.join(home, "Downloads", "SYN uznesenie.pdf");
  await writeFile(download, "%PDF-SYN");
  await writeFile(path.join(home, "Library", "x.pdf"), "%PDF");
  await writeFile(path.join(client, "2026-001", "SYN podanie.pdf"), "%PDF-PODANIE");
  await writeFile(path.join(client, "2026-001", "SYN priloha.docx"), "docx");
  return { root, home, client, download, workspaces: [{ id: "w-remote", path: home, remote: true }, { id: "w-office", path: path.join(home, "Kancelaria") }, { id: "w-client", path: client }] };
}

test("downloads must be real files in the home folder from slovensko.sk; the deepest client owns the case", async t => {
  const { root, home, client, download, workspaces } = await office(t);
  const ok = await checkedDownload({ path: download, host: "www.slovensko.sk" }, home);
  assert.equal(ok?.size, 8);
  assert.equal(await checkedDownload({ path: download, host: "example.com" }, home), null);
  assert.equal(await checkedDownload({ path: path.join(home, "Library", "x.pdf"), host: "www.slovensko.sk" }, home, "darwin"), null);
  // Na Windows sú dáta appiek v AppData.
  assert.equal(await checkedDownload({ path: path.join(home, "AppData", "Local", "x.pdf"), host: "www.slovensko.sk" }, home, "win32"), null);
  assert.equal((await checkedDownload({ path: download, host: "www.slovensko.sk" }, home, "win32"))?.size, 8);
  assert.equal(await checkedDownload({ path: "Downloads/SYN uznesenie.pdf", host: "www.slovensko.sk" }, home), null);
  await writeFile(path.join(root, "outside.pdf"), "x");
  assert.equal(await checkedDownload({ path: path.join(root, "outside.pdf"), host: "www.slovensko.sk" }, home), null);
  await symlink(path.join(root, "outside.pdf"), path.join(home, "Downloads", "link.pdf"));
  assert.equal(await checkedDownload({ path: path.join(home, "Downloads", "link.pdf"), host: "www.slovensko.sk" }, home), null);
  const matter = await matterFor(path.join(client, "2026-001"), workspaces);
  assert.deepEqual([matter?.workspaceId, matter?.spis], ["w-client", "2026-001"]);
  assert.equal(await matterFor(path.join(home, "Downloads"), workspaces), null);
});

function dialogs(answers) {
  const shown = [];
  return {
    shown,
    dialog: {
      showOpenDialog: async (_window, options) => { shown.push(["open", options.properties.join(",")]); return answers.open.shift(); },
      showMessageBox: async (_window, options) => { shown.push(["box", options.message, options.detail ?? ""]); return { response: answers.box.shift() ?? 0 }; },
    },
  };
}

test("saving asks for the case, shows the hash and stores only after confirmation", async t => {
  const { home, client, download, workspaces } = await office(t);
  const saved = [];
  const ui = dialogs({ open: [{ canceled: false, filePaths: [path.join(client, "2026-001")] }, { canceled: false, filePaths: [path.join(client, "2026-001")] }], box: [0, 1] });
  const handlers = createChromeFilingHandlers({
    home, locale: () => "sk", window: () => ({}), dialog: ui.dialog, shell: { showItemInFolder() {} }, workspaces: async () => workspaces,
    saveDownload: async input => { saved.push(input); return { inputId: "IN-001", folder: "2026-001/00_na_zatriedenie/IN-001" }; },
  });
  const request = { command: "saveToMatter", download: { path: download, host: "www.slovensko.sk", size: 8 } };
  assert.deepEqual(await handlers.handle(request), { status: "cancelled" });
  assert.equal(saved.length, 0);
  assert.deepEqual(await handlers.handle(request), { status: "saved", inputId: "IN-001", folder: "2026-001/00_na_zatriedenie/IN-001" });
  const sha256 = await fileSha256(download);
  assert.deepEqual(saved, [{ workspaceId: "w-client", spis: "2026-001", path: await checkedDownload({ path: download, host: "www.slovensko.sk" }, home).then(file => file.path), sha256, host: "www.slovensko.sk" }]);
  assert.match(ui.shown.find(entry => entry[0] === "box")?.[2] ?? "", new RegExp(sha256));
  assert.deepEqual(await handlers.handle({ command: "saveToMatter", download: { path: download, host: "evil.example" } }), { status: "invalid" });
});

test("the app's internal home folder is never offered as a client", () => {
  assert.deepEqual(filingWorkspaces([{ id: "home", path: "/Users/a/Library/Application Support/LAWOSS/lawoss-domov" }, { id: "c", path: "/Users/a/Klienti/C001", workspaceType: "local" }, { id: "r", workspaceType: "remote" }]),
    [{ id: "c", path: "/Users/a/Klienti/C001", remote: false }, { id: "r", path: undefined, remote: true }]);
});

test("filing signs chosen PDFs (Chevron7 or Autogram) and reveals the folder; files outside a client are refused", async t => {
  const { home, client, workspaces } = await office(t);
  const signed = [], revealed = [];
  const pdf = path.join(client, "2026-001", "SYN podanie.pdf");
  const ui = dialogs({ open: [{ canceled: false, filePaths: [pdf, path.join(client, "2026-001", "SYN priloha.docx")] }, { canceled: false, filePaths: [path.join(home, "Downloads", "SYN uznesenie.pdf")] }], box: [0] });
  const handlers = createChromeFilingHandlers({
    home, locale: () => "en", window: () => null, dialog: { showOpenDialog: options => ui.dialog.showOpenDialog(null, options), showMessageBox: options => ui.dialog.showMessageBox(null, options) },
    shell: { showItemInFolder: file => revealed.push(file) }, workspaces: async () => workspaces, saveDownload: async () => ({}),
    signingAvailable: async () => true, signPdf: async input => { signed.push(input); return { status: "returned" }; },
  });
  assert.deepEqual(await handlers.handle({ command: "prepareForFiling" }), { status: "prepared", count: 2, signed: 1 });
  assert.deepEqual(signed.map(item => item.relativePath), ["2026-001/SYN podanie.pdf"]);
  assert.deepEqual(revealed, [pdf]);
  assert.deepEqual(await handlers.handle({ command: "prepareForFiling" }), { status: "cancelled" });
  assert.equal(revealed.length, 1);
  const autogram = createChromeFilingHandlers({
    home, locale: () => "sk", window: () => null, dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [pdf] }), showMessageBox: async () => ({ response: 0 }) },
    shell: { showItemInFolder() {} }, workspaces: async () => workspaces, saveDownload: async () => ({}),
    signingAvailable: async () => true, signPdf: async () => ({ status: "signed", relativePath: "2026-001/SYN podanie_signed.pdf" }),
  });
  assert.deepEqual(await autogram.handle({ command: "prepareForFiling" }), { status: "prepared", count: 1, signed: 1 });
});
