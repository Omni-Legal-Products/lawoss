// LAWOSS #727: zapojenie rozšírenia „LAWOSS pre slovensko.sk“ do appky (most, obsluha, nastavenia).
// main.mjs volá len `createChromeExtension(...)`, tri IPC a `dispose()`.
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createChromeBridge } from "./lawoss-chrome-bridge.mjs";
import { createChromeFilingHandlers } from "./lawoss-chrome-filing.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Rozbalené rozšírenie: v balíku appky v Resources, pri vývoji priamo z repa. */
export const chromeExtensionDirectory = (packaged, resourcesPath) =>
  packaged ? path.join(resourcesPath, "chrome-extension") : path.resolve(here, "../../../lawoss/chrome-extension");

/**
 * `signer` je podpisovač PDF pre danú platformu (Chevron7 na Macu, Autogram na Windows) alebo null:
 * vtedy sa súbory na podanie len ukážu v priečinku.
 * @param {{ signer?: { available: () => Promise<boolean>, sign: (input: { root: string, relativePath: string }) => Promise<{ status: string }> } | null } & Record<string, any>} deps
 */
export function createChromeExtension({ app, dialog, shell, getMainWindow, focusMainWindow, readWorkspaceState, serverInfo, signer = null, locale, nodeExecutable }) {
  const window = () => { const current = getMainWindow(); return current && !current.isDestroyed() ? current : null; };
  const filing = createChromeFilingHandlers({
    home: os.homedir(), locale, window, dialog, shell,
    workspaces: async () => (await readWorkspaceState()).workspaces.map(item => ({ id: item.id, path: item.path, remote: item.workspaceType === "remote" })),
    async saveDownload(input) {
      const info = await serverInfo();
      if (!info?.running || !info.baseUrl || !info.hostToken) throw new Error("The LAWOSS server is not running.");
      const response = await fetch(`${info.baseUrl.replace(/\/+$/, "")}/lawoss/slovensko-sk/stiahnuty-subor`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-LegalWork-Host-Token": info.hostToken }, body: JSON.stringify(input),
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`The case did not accept the file (${response.status}).`);
      return response.json();
    },
    signingAvailable: async () => Boolean(await signer?.available().catch(() => false)),
    signPdf: input => signer ? signer.sign(input) : Promise.resolve({ status: "unavailable" }),
  });
  // Most vzniká lenivo: main.mjs prepisuje userData (testovacie profily) až po vytvorení tohto objektu.
  let created = null;
  const bridge = () => created ??= createChromeBridge({
    platform: process.platform, dataDir: path.join(app.getPath("userData"), "chrome-bridge"), home: os.homedir(), version: app.getVersion(),
    node: nodeExecutable, hostSource: () => readFile(path.join(here, "lawoss-chrome-host.mjs"), "utf8"),
    handle: async request => {
      await focusMainWindow();
      return filing.handle(request);
    },
  });
  const directory = chromeExtensionDirectory(app.isPackaged, process.resourcesPath);
  return {
    async status() { return { ...await bridge().status(), extensionPath: directory }; },
    async setEnabled(enabled) { await (enabled === true ? bridge().enable() : bridge().disable()); return this.status(); },
    reveal() { shell.showItemInFolder(path.join(directory, "manifest.json")); return true; },
    start: () => bridge().start().catch(error => { console.warn("[chrome-extension] bridge did not start", error); return false; }),
    dispose: () => created?.dispose() ?? Promise.resolve(),
  };
}
