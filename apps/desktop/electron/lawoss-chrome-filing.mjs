// LAWOSS #727: čo appka urobí na požiadavku rozšírenia „LAWOSS pre slovensko.sk“.
// Uloženie do spisu: advokát vyberie spis a potvrdí súbor s jeho SHA-256, zápis robí server (IN-00N, VSTUPY.md).
// Podanie: advokát vyberie súbory v spise, PDF môže podpísať (Chevron7 na Macu, Autogram na Windows)
// a LAWOSS otvorí priečinok vo Finderi alebo v Prieskumníkovi.
// Do portálu sa nič nevkladá; nahráva advokát sám (čl. 3 ods. 3 VP ÚPVS).
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { LAWOSS_HOME_DIR_NAME } from "./lawoss-home-workspace.mjs";

export const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const HOST = /^(?:[a-z0-9-]+\.)*slovensko\.sk$/;

const COPY = {
  sk: {
    pickMatter: "Vyberte prípad pre súbor zo slovensko.sk", pick: "Vybrať",
    notMatter: "Vybraný priečinok nie je v žiadnom klientovi LAWOSS.", notMatterDetail: "Vyberte priečinok prípadu (alebo klienta), ktorý máte v LAWOSS otvorený.",
    confirm: "Uložiť súbor zo slovensko.sk do prípadu?", save: "Uložiť do prípadu", cancel: "Zrušiť",
    file: "Súbor", size: "Veľkosť", target: "Prípad", receipt: "Doručenku potvrdzujete vy v portáli. LAWOSS schránku nečíta.",
    pickFiling: "Vyberte súbory z prípadu na podanie",
    outside: "Súbory musia byť v prípade klienta LAWOSS.",
  },
  cs: {
    pickMatter: "Vyberte případ pro soubor ze slovensko.sk", pick: "Vybrat",
    notMatter: "Vybraná složka není v žádném klientovi LAWOSS.", notMatterDetail: "Vyberte složku případu (nebo klienta), kterou máte v LAWOSS otevřenou.",
    confirm: "Uložit soubor ze slovensko.sk do případu?", save: "Uložit do případu", cancel: "Zrušit",
    file: "Soubor", size: "Velikost", target: "Případ", receipt: "Doručenku potvrzujete vy v portálu. LAWOSS schránku nečte.",
    pickFiling: "Vyberte soubory z případu k podání",
    outside: "Soubory musí být v případu klienta LAWOSS.",
  },
  en: {
    pickMatter: "Choose the case for the file from slovensko.sk", pick: "Choose",
    notMatter: "The chosen folder is not inside any LAWOSS client.", notMatterDetail: "Choose a case (or client) folder that is open in LAWOSS.",
    confirm: "Save the file from slovensko.sk to the case?", save: "Save to case", cancel: "Cancel",
    file: "File", size: "Size", target: "Case", receipt: "You confirm the delivery receipt yourself in the portal. LAWOSS does not read the mailbox.",
    pickFiling: "Choose case files for filing",
    outside: "The files must be inside a LAWOSS client case.",
  },
};
COPY.de = COPY.en;

export const filingCopy = locale => COPY[String(locale ?? "").slice(0, 2)] ?? COPY.en;

const inside = (root, file) => {
  const relative = path.relative(root, file);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
};

// Priečinky v domovskom priečinku s dátami appiek, odkiaľ sa nič neukladá.
const PRIVATE_DIRS = { win32: ["AppData"], default: ["Library"] };

/** Stiahnutý súbor: absolútna cesta v domovskom priečinku (mimo Library, na Windows mimo AppData), bežný súbor bez odkazu, ohraničená veľkosť. */
export async function checkedDownload(download, home, platform = process.platform) {
  if (!download || typeof download.path !== "string" || !path.isAbsolute(download.path) || !HOST.test(String(download.host ?? ""))) return null;
  try {
    const info = await lstat(download.path);
    if (!info.isFile() || info.size > MAX_DOWNLOAD_BYTES) return null;
    const [file, canonicalHome] = await Promise.all([realpath(download.path), realpath(home)]);
    const hidden = PRIVATE_DIRS[platform] ?? PRIVATE_DIRS.default;
    if (!inside(canonicalHome, file) || hidden.some(dir => inside(path.join(canonicalHome, dir), file))) return null;
    return { path: file, host: download.host, size: info.size };
  } catch { return null; }
}

export async function fileSha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** Priečinky, do ktorých sa dá uložiť: interný domovský priestor appky (lawoss-domov) nie je klient. */
export const filingWorkspaces = workspaces => workspaces
  .filter(item => path.basename(String(item.path ?? "").trim()) !== LAWOSS_HOME_DIR_NAME)
  .map(item => ({ id: item.id, path: item.path, remote: item.workspaceType === "remote" }));

/** Lokálny klient LAWOSS, v ktorom je priečinok (najhlbší, ak sú vnorené), a relatívna cesta spisu. */
export async function matterFor(folder, workspaces) {
  let target;
  try { target = await realpath(folder); } catch { return null; }
  let best = null;
  for (const workspace of workspaces) {
    if (workspace.remote || typeof workspace.path !== "string") continue;
    let root;
    try { root = await realpath(workspace.path); } catch { continue; }
    if (inside(root, target) && (!best || root.length > best.root.length)) best = { workspaceId: workspace.id, root, spis: path.relative(root, target).split(path.sep).join("/") };
  }
  return best;
}

const formatSize = bytes => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} kB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/**
 * @param {{ home: string, locale: () => string, window: () => unknown,
 *   dialog: { showOpenDialog: Function, showMessageBox: Function }, shell: { showItemInFolder: Function },
 *   workspaces: () => Promise<{ id: string, path: string, remote?: boolean }[]>,
 *   saveDownload: (input: { workspaceId: string, spis: string, path: string, sha256: string, host: string }) => Promise<{ inputId?: string, folder?: string }>,
 *   signPdf?: (input: { root: string, relativePath: string }) => Promise<{ status: string }>,
 *   signingAvailable?: () => Promise<boolean> }} deps
 */
export function createChromeFilingHandlers(deps) {
  let lastFolder = null;
  const box = (options) => deps.window() ? deps.dialog.showMessageBox(deps.window(), options) : deps.dialog.showMessageBox(options);
  const open = (options) => deps.window() ? deps.dialog.showOpenDialog(deps.window(), options) : deps.dialog.showOpenDialog(options);
  const defaultFolder = async () => lastFolder ?? (await deps.workspaces()).find(workspace => !workspace.remote)?.path;

  async function saveToMatter(download) {
    const copy = filingCopy(deps.locale());
    const file = await checkedDownload(download, deps.home);
    if (!file) return { status: "invalid" };
    const picked = await open({ title: copy.pickMatter, message: copy.pickMatter, buttonLabel: copy.pick, defaultPath: await defaultFolder(), properties: ["openDirectory"] });
    const folder = picked.canceled ? null : picked.filePaths?.[0];
    if (!folder) return { status: "cancelled" };
    const matter = await matterFor(folder, await deps.workspaces());
    if (!matter) {
      await box({ type: "warning", message: copy.notMatter, detail: copy.notMatterDetail, buttons: ["OK"], noLink: true });
      return { status: "cancelled" };
    }
    const sha256 = await fileSha256(file.path);
    const answer = await box({
      type: "question", message: copy.confirm, buttons: [copy.cancel, copy.save], defaultId: 1, cancelId: 0, noLink: true,
      detail: [`${copy.file}: ${file.path}`, `${copy.size}: ${formatSize(file.size)}`, `SHA-256: ${sha256}`, `${copy.target}: ${path.join(matter.root, matter.spis)}`, "", copy.receipt].join("\n"),
    });
    if (answer.response !== 1) return { status: "cancelled" };
    lastFolder = path.join(matter.root, matter.spis);
    const result = await deps.saveDownload({ workspaceId: matter.workspaceId, spis: matter.spis, path: file.path, sha256, host: file.host });
    return { status: "saved", inputId: result?.inputId ?? null, folder: result?.folder ?? null };
  }

  async function prepareForFiling() {
    const copy = filingCopy(deps.locale());
    const picked = await open({ title: copy.pickFiling, message: copy.pickFiling, defaultPath: await defaultFolder(), properties: ["openFile", "multiSelections"] });
    const files = picked.canceled ? [] : picked.filePaths ?? [];
    if (!files.length) return { status: "cancelled" };
    const workspaces = await deps.workspaces();
    const located = [];
    for (const file of files) {
      const matter = await matterFor(path.dirname(file), workspaces);
      if (!matter) {
        await box({ type: "warning", message: copy.outside, buttons: ["OK"], noLink: true });
        return { status: "cancelled" };
      }
      located.push({ file, root: matter.root, relativePath: path.relative(matter.root, await realpath(file)).split(path.sep).join("/") });
    }
    lastFolder = path.dirname(files[0]);
    let signed = 0;
    const pdfs = located.filter(item => path.extname(item.file).toLowerCase() === ".pdf");
    if (pdfs.length && deps.signPdf && await deps.signingAvailable?.()) {
      // Podpisovač sa pri každom PDF opýta sám (natívne potvrdenie z #593, #724); zrušenie znamená podanie bez podpisu.
      for (const item of pdfs) {
        const result = await deps.signPdf({ root: item.root, relativePath: item.relativePath });
        // Chevron7 vracia „returned“, Autogram „signed“.
        if (result?.status === "returned" || result?.status === "signed") signed += 1;
      }
    }
    deps.shell.showItemInFolder(files[0]);
    return { status: "prepared", count: files.length, signed };
  }

  return {
    handle(request) {
      if (request.command === "saveToMatter") return saveToMatter(request.download);
      if (request.command === "prepareForFiling") return prepareForFiling();
      return Promise.resolve({ status: "invalid" });
    },
  };
}
