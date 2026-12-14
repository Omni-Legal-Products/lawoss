// LAWOSS #727: most medzi rozšírením „LAWOSS pre slovensko.sk“ v Chrome a bežiacou appkou (návrh 87).
// Hostiteľa natívnych správ registruje appka v Chrome len po zapnutí v Nastaveniach a len pre ID nášho
// rozšírenia. Hostiteľ sa s appkou spojí cez Unix socket v priečinku appky (práva len pre používateľa)
// s náhodným tokenom. Prijímajú sa len pevné príkazy; o zápise do spisu rozhoduje advokát v natívnom dialógu.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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

const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;

/** Spúšťač, ktorý Chrome volá: pribalený Node s naším hostiteľom; argumenty od Chrome idú ďalej bez zmeny. */
export function launcherScript({ node, runAsNode = false }, hostPath) {
  return `#!/bin/sh\n${runAsNode ? "ELECTRON_RUN_AS_NODE=1 " : ""}exec ${shellQuote(node)} ${shellQuote(hostPath)} "$@"\n`;
}

export function hostManifest(launcher) {
  return { name: CHROME_HOST_NAME, description: "LAWOSS pre slovensko.sk", path: launcher, type: "stdio", allowed_origins: [CHROME_ORIGIN] };
}

/** Socket v priečinku appky; pri príliš dlhej ceste (limit Unix socketu) v dočasnom priečinku používateľa. */
export function socketPath(dataDir, tmp = os.tmpdir()) {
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
  const info = await lstat(file).catch(() => null);
  if (info?.isSocket()) await rm(file, { force: true });
  else if (info) throw new Error("The bridge socket path is occupied by another file.");
}

/**
 * @param {{ platform: string, dataDir: string, home: string,
 *   node: () => { node: string, runAsNode?: boolean },
 *   hostSource: () => Promise<string>,
 *   handle: (request: { command: string, download?: object }) => Promise<object>,
 *   version?: string }} options
 */
export function createChromeBridge(options) {
  const supported = options.platform === "darwin";
  const files = {
    host: path.join(options.dataDir, "host.mjs"),
    launcher: path.join(options.dataDir, "lawoss-chrome-host"),
    config: path.join(options.dataDir, "bridge.json"),
    socket: socketPath(options.dataDir),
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

  async function start() {
    if (!supported || disposed || server || !await readConfig()) return false;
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
    await chmod(files.socket, 0o600);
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
      await writeFile(files.launcher, launcherScript(options.node(), files.host), { mode: 0o700 });
      await chmod(files.launcher, 0o700);
      const existing = await readConfig();
      const config = { origin: CHROME_ORIGIN, socket: files.socket, token: existing?.token ?? randomBytes(32).toString("base64url") };
      await writeFile(files.config, JSON.stringify(config), { mode: 0o600 });
      await chmod(files.config, 0o600);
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
      for (const manifest of nativeHostManifestPaths(options.home)) await removeIfOurs(manifest, files.launcher);
      for (const file of [files.config, files.launcher, files.host]) await rm(file, { force: true });
      return this.status();
    },
    start,
    async dispose() { disposed = true; await stop(); },
  };
}
