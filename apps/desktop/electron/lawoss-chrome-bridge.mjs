// LAWOSS #727: most medzi rozšírením „LAWOSS pre slovensko.sk“ v Chrome a bežiacou appkou (návrh 87).
// Hostiteľa natívnych správ registruje appka v Chrome len po zapnutí v Nastaveniach a len pre ID nášho
// rozšírenia. Hostiteľ sa s appkou spojí cez Unix socket v priečinku appky (práva len pre používateľa),
// na Windows cez pomenovanú rúru s náhodným menom, vždy s náhodným tokenom. Na Windows je hostiteľ
// zaregistrovaný v HKCU (Chrome, Edge, Chromium), na macOS manifestom v Application Support. Prijímajú sa len pevné príkazy; o zápise do spisu rozhoduje advokát v natívnom dialógu.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { acceptedRequest, MAX_MESSAGE_BYTES } from "./lawoss-chrome-host.mjs";

export const CHROME_HOST_NAME = "sk.lawoss.slovensko_sk";
// Odvodené z verejného kľúča v lawoss/chrome-extension/manifest.json (pole `key`).
export const CHROME_EXTENSION_ID = "mijokdkhlcagmgedbdkpbnlpfggnpbod";
export const CHROME_ORIGIN = `chrome-extension://${CHROME_EXTENSION_ID}/`;
const BROWSERS = ["Google/Chrome", "Google/Chrome Beta", "Chromium"];
const MAX_SOCKET_PATH = 100;

export const nativeHostManifestPaths = home =>
  BROWSERS.map(browser => path.join(home, "Library", "Application Support", browser, "NativeMessagingHosts", `${CHROME_HOST_NAME}.json`));

// Kľúče v HKCU, kde Chrome, Edge a Chromium na Windows hľadajú natívneho hostiteľa (predvolená hodnota = cesta k manifestu).
export const WINDOWS_REGISTRY_KEYS = ["Google\\Chrome", "Microsoft\\Edge", "Chromium"]
  .map(browser => `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${CHROME_HOST_NAME}`);

const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
// V .cmd súbore sa `%` rozbaľuje aj v úvodzovkách; úvodzovky v ceste Windows nepovoľuje.
const cmdQuote = value => `"${String(value).replace(/%/g, "%%")}"`;

/** Spúšťač, ktorý Chrome volá: pribalený Node s naším hostiteľom; argumenty od Chrome idú ďalej bez zmeny. */
export function launcherScript({ node, runAsNode = false }, hostPath, platform = "darwin") {
  if (platform === "win32") {
    // cmd.exe číta súbor v kódovej stránke konzoly, no cesta k Node môže mať diakritiku („C:\Users\Marián“): riadky za
    // `chcp 65001` už číta ako UTF-8. Hostiteľ leží vedľa spúšťača, `%~dp0` jeho priečinok doplní bez prekódovania.
    return `@echo off\r\n"%SystemRoot%\\System32\\chcp.com" 65001 >nul\r\n${runAsNode ? "set ELECTRON_RUN_AS_NODE=1\r\n" : ""}${cmdQuote(node)} "%~dp0${path.win32.basename(hostPath).replace(/%/g, "%%")}" %*\r\n`;
  }
  return `#!/bin/sh\n${runAsNode ? "ELECTRON_RUN_AS_NODE=1 " : ""}exec ${shellQuote(node)} ${shellQuote(hostPath)} "$@"\n`;
}

const regExe = () => path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
const runReg = args => new Promise(resolve => {
  execFile(regExe(), args, { windowsHide: true, timeout: 15_000 }, (error, stdout) => resolve(error ? null : String(stdout)));
});

/** Register Windows cez reg.exe (len HKCU, bez práv správcu). */
export const windowsRegistry = {
  async get(key) {
    const out = await runReg(["query", key, "/ve"]);
    return out?.match(/REG_SZ\s+(.+?)\s*$/m)?.[1] ?? null;
  },
  async set(key, value) {
    if (await runReg(["add", key, "/ve", "/t", "REG_SZ", "/d", value, "/f"]) === null) throw new Error(`Registry key ${key} was not written.`);
  },
  async remove(key) { await runReg(["delete", key, "/f"]); },
};

export function hostManifest(launcher) {
  return { name: CHROME_HOST_NAME, description: "LAWOSS pre slovensko.sk", path: launcher, type: "stdio", allowed_origins: [CHROME_ORIGIN] };
}

/**
 * Socket v priečinku appky; pri príliš dlhej ceste (limit Unix socketu) v dočasnom priečinku používateľa. Na Windows pomenovaná rúra.
 * @param {string} dataDir @param {string} [tmp] @param {string} [platform]
 */
export function socketPath(dataDir, tmp = os.tmpdir(), platform = process.platform) {
  if (platform === "win32") return `\\\\.\\pipe\\lawoss-chrome-${randomBytes(12).toString("hex")}`;
  const preferred = path.join(dataDir, "bridge.sock");
  return preferred.length <= MAX_SOCKET_PATH ? preferred : path.join(tmp, `lawoss-chrome-${process.getuid?.() ?? "u"}.sock`);
}

const tokensMatch = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function removeIfOurs(file, launcher) {
  try {
    const manifest = JSON.parse(await readFile(file, "utf8"));
    if (manifest?.name === CHROME_HOST_NAME && manifest.path === launcher) await rm(file, { force: true });
  } catch { /* Nie je náš alebo neexistuje. */ }
}

async function removeStaleSocket(file) {
  if (file.startsWith("\\\\.\\pipe\\")) return; // Rúra zanikne so serverom.
  const info = await lstat(file).catch(() => null);
  if (info?.isSocket()) await rm(file, { force: true });
  else if (info) throw new Error("The bridge socket path is occupied by another file.");
}

/**
 * @param {{ platform: string, dataDir: string, home: string,
 *   registry?: { get: (key: string) => Promise<string | null>, set: (key: string, value: string) => Promise<void>, remove: (key: string) => Promise<void> },
 *   node: () => { node: string, runAsNode?: boolean },
 *   hostSource: () => Promise<string>,
 *   handle: (request: { command: string, download?: object }) => Promise<object>,
 *   version?: string }} options
 */
export function createChromeBridge(options) {
  const windows = options.platform === "win32";
  const supported = options.platform === "darwin" || windows;
  const registry = options.registry ?? windowsRegistry;
  const files = {
    host: path.join(options.dataDir, "host.mjs"),
    launcher: path.join(options.dataDir, windows ? "lawoss-chrome-host.cmd" : "lawoss-chrome-host"),
    config: path.join(options.dataDir, "bridge.json"),
    // Na Windows manifest leží pri appke a register naň ukazuje.
    manifest: path.join(options.dataDir, `${CHROME_HOST_NAME}.json`),
    socket: socketPath(options.dataDir, os.tmpdir(), options.platform),
  };
  let server = null;
  let busy = false;
  let disposed = false;

  const readConfig = async () => {
    try {
      const config = JSON.parse(await readFile(files.config, "utf8"));
      return typeof config?.token === "string" && config.origin === CHROME_ORIGIN ? config : null;
    } catch { return null; }
  };

  async function answer(line) {
    let message;
    try { message = JSON.parse(line); } catch { return { status: "invalid" }; }
    const config = await readConfig();
    if (!config || !tokensMatch(message?.token, config.token)) return { status: "unauthorized" };
    const request = acceptedRequest(message.request);
    if (!request) return { status: "invalid" };
    if (request.command === "status") return { status: "ready", app: "LAWOSS", version: options.version ?? null };
    if (busy) return { status: "busy" };
    busy = true;
    try { return await options.handle(request); }
    catch { return { status: "failed" }; }
    finally { busy = false; }
  }

  const writeLauncher = () => writeFile(files.launcher, launcherScript(options.node(), files.host, options.platform), { mode: 0o700 });

  async function start() {
    const config = supported && !disposed && !server ? await readConfig() : null;
    if (!config) return false;
    // Opravený spúšťač dostanú aj tí, čo rozšírenie zapli v staršej verzii.
    if (windows) await writeLauncher().catch(error => console.warn("[chrome-extension] launcher was not updated", error));
    // Rúra na Windows má náhodné meno uložené v bridge.json; spúšťač hostiteľa ho číta odtiaľ.
    if (windows && typeof config.socket === "string") files.socket = config.socket;
    await removeStaleSocket(files.socket);
    const listening = createServer(socket => {
      let received = Buffer.alloc(0);
      socket.setTimeout(30 * 60_000, () => socket.destroy());
      socket.on("error", () => socket.destroy());
      socket.on("data", chunk => {
        received = Buffer.concat([received, chunk]);
        if (received.length > MAX_MESSAGE_BYTES) { socket.destroy(); return; }
        const end = received.indexOf(0x0a);
        if (end < 0) return;
        socket.pause();
        void answer(received.subarray(0, end).toString("utf8")).then(response => socket.end(`${JSON.stringify(response)}\n`));
      });
    });
    await new Promise((resolve, reject) => { listening.once("error", reject); listening.listen(files.socket, () => resolve(undefined)); });
    if (!windows) await chmod(files.socket, 0o600);
    server = listening;
    return true;
  }

  async function stop() {
    const current = server;
    server = null;
    if (current) await new Promise(resolve => current.close(() => resolve(undefined)));
    await removeStaleSocket(files.socket).catch(() => undefined);
  }

  return {
    files,
    async status() {
      const enabled = supported && Boolean(await readConfig());
      return { supported, enabled, listening: Boolean(server), extensionId: CHROME_EXTENSION_ID };
    },
    async enable() {
      if (!supported || disposed) return this.status();
      await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
      await chmod(options.dataDir, 0o700);
      await writeFile(files.host, await options.hostSource(), { mode: 0o600 });
      await writeLauncher();
      await chmod(files.launcher, 0o700);
      const existing = await readConfig();
      if (windows && typeof existing?.socket === "string") files.socket = existing.socket;
      const config = { origin: CHROME_ORIGIN, socket: files.socket, token: existing?.token ?? randomBytes(32).toString("base64url") };
      await writeFile(files.config, JSON.stringify(config), { mode: 0o600 });
      await chmod(files.config, 0o600);
      if (windows) {
        await writeFile(files.manifest, `${JSON.stringify(hostManifest(files.launcher), null, 2)}\n`);
        for (const key of WINDOWS_REGISTRY_KEYS) await registry.set(key, files.manifest);
        await start();
        return this.status();
      }
      for (const manifest of nativeHostManifestPaths(options.home)) {
        const browserDir = path.dirname(path.dirname(manifest));
        // Chrome sa zaregistruje vždy; ostatné prehliadače len vtedy, keď sú nainštalované.
        if (!manifest.includes(`${path.sep}Google${path.sep}Chrome${path.sep}`) && !await lstat(browserDir).catch(() => null)) continue;
        await mkdir(path.dirname(manifest), { recursive: true });
        await writeFile(manifest, `${JSON.stringify(hostManifest(files.launcher), null, 2)}\n`);
      }
      await start();
      return this.status();
    },
    async disable() {
      await stop();
      if (windows) {
        // Kľúč zmažeme len vtedy, keď ukazuje na náš manifest.
        for (const key of WINDOWS_REGISTRY_KEYS) if (await registry.get(key) === files.manifest) await registry.remove(key);
        await rm(files.manifest, { force: true });
      } else {
        for (const manifest of nativeHostManifestPaths(options.home)) await removeIfOurs(manifest, files.launcher);
      }
      for (const file of [files.config, files.launcher, files.host]) await rm(file, { force: true });
      return this.status();
    },
    start,
    async dispose() { disposed = true; await stop(); },
  };
}
