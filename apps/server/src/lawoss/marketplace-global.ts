/**
 * LAWOSS: pluginy z LAWOSS Marketplace nainštalované raz pre advokáta (rozhodnutie MČ 5. 10. 2026,
 * ADR 0015 body 4, 5 a 7).
 *
 * - Inštalácia ide cez upstream importér (`resolveClaudePluginBundle` + `installCloudPlugin`)
 *   s globálnym cieľom (`plugin-install-target.ts`): skilly v globálnom priečinku OpenCode,
 *   MCP v spoločnom riadku, záznam pôvodu pod `GLOBAL_PLUGIN_RECORD_ID`.
 * - Doterajšie inštalácie do jedného priečinka ostávajú funkčné. Presun je výslovná akcia:
 *   najprv sa stiahne balík (pri chybe sa nič nezmení), potom sa podľa voľby advokáta zálohujú
 *   alebo prenesú jeho úpravy, publikuje sa globálny cieľ a až potom sa odstráni kópia v priečinku.
 * - Aktualizácia porovná SHA-256 súborov so záznamom pôvodu. Upravený alebo odstránený súbor
 *   bez rozhodnutia advokáta vráti `needs_decision`; nič sa neprepíše bez opýtania.
 *   Voľby: `keep` (ponechať moju úpravu), `replace` (prevziať novú verziu), `backup`
 *   (prevziať novú a moju úpravu uložiť bokom do `lawoss-zalohy/`).
 * - Vypnuté MCP ostane po aktualizácii, presune aj opätovnej inštalácii (#441) vypnuté.
 * - #510: aktualizácia sa ponúkne z novšieho z dvoch zdrojov, posledného vydania alebo katalógu pribaleného
 *   v appke (`BUNDLED_MARKETPLACE_REF`), aj keď kontrola vydaní neprebehla (offline, bez vydania).
 */
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

import { resolveClaudePluginBundle, type ClaudePluginBundle } from "../claude-plugin-bundle.js";
import { installCloudPlugin, readInstalledCloudPlugins, removeCloudPlugin, type CloudImportedPlugin } from "../cloud-plugins.js";
import { ApiError } from "../errors.js";
import { addMcp, setMcpEnabled } from "../mcp.js";
import { GLOBAL_MCP_ID, readRuntimeOpencodeConfig, runtimeMcpMap } from "../runtime-opencode-config-store.js";
import type { ServerConfig } from "../types.js";
import { contentSha256, type PluginProvenance } from "./plugin-provenance.js";
import { globalPluginTarget, installLocation, type PluginInstallTarget } from "./plugin-install-target.js";
import { isNewerVersion, MARKETPLACE_OWNER, MARKETPLACE_REPO, marketplacePluginUrl, marketplaceStatePath, readUpdateState, type MarketplaceReleasePlugin, type MarketplaceUpdateState } from "./marketplace-updates.js";
import { BUNDLED_MARKETPLACE_PLUGINS, BUNDLED_MARKETPLACE_REF } from "./marketplace-bundled-ref.js";
import { isTrustedMarketplaceSource, trustedReleaseRefs } from "./marketplace-limits.js";

export type FileResolution = "keep" | "replace" | "backup";
export type FileChange = { path: string; title: string; state: "modified" | "missing" };
/** #510: `source` says where the update comes from; `ref` is the commit it installs from. */
export type PluginUpdate = { pluginId: string; name: string; installed: string | null; available: string; path: string; source: "release" | "bundled"; ref: string };
/** #510: the catalog bundled with the app (generated next to `BUNDLED_MARKETPLACE_REF`); a parameter only for tests. */
export type BundledCatalog = { ref: string; plugins: readonly MarketplaceReleasePlugin[] };
export const BUNDLED_CATALOG: BundledCatalog = { ref: BUNDLED_MARKETPLACE_REF, plugins: BUNDLED_MARKETPLACE_PLUGINS };

const MCP_PATH_PREFIX = "opencode.jsonc#mcp.";
const MARKETPLACE_ID_PREFIX = `github:${MARKETPLACE_OWNER}/${MARKETPLACE_REPO}#`;
const PLUGIN_URL = new RegExp(`^https://github\\.com/${MARKETPLACE_OWNER}/${MARKETPLACE_REPO}/tree/[a-f0-9]{40}/plugins/[a-z0-9-]+$`);

export function isMarketplacePlugin(plugin: Pick<CloudImportedPlugin, "pluginId" | "provenance" | "lawossProvenance">): boolean {
  if (plugin.pluginId.startsWith(MARKETPLACE_ID_PREFIX)) return true;
  if (plugin.lawossProvenance?.source.owner === MARKETPLACE_OWNER && plugin.lawossProvenance?.source.repo === MARKETPLACE_REPO) return true;
  const prov = plugin.provenance;
  return prov?.kind === "github" && prov.location.startsWith(`https://github.com/${MARKETPLACE_OWNER}/${MARKETPLACE_REPO}`);
}

/** Globálne sa inštaluje len z LAWOSS Marketplace, z pripnutého commitu. */
export function assertMarketplaceUrl(url: string): void {
  if (!PLUGIN_URL.test(url)) throw new ApiError(400, "invalid_marketplace_url", "Only LAWOSS Marketplace plugins pinned to a commit can be installed for all clients.");
}

/**
 * #420: SHA vydania, ktoré zistila vlastná kontrola aktualizácií (stav na disku), dostane vyšší limit
 * prostriedkov. URL z požiadavky to nerozhoduje; commit pribaleného katalógu pozná importér sám.
 */
async function savedReleaseRefs(config: ServerConfig): Promise<string[]> {
  return trustedReleaseRefs(await readUpdateState(marketplaceStatePath(config)));
}

export function workspaceTarget(workspaceId: string, root: string): PluginInstallTarget {
  return { recordId: workspaceId, root, global: false };
}

function mcpNames(plugin: CloudImportedPlugin): string[] {
  return plugin.files.flatMap((file) => (file.objectType === "mcp" && file.path.startsWith(MCP_PATH_PREFIX) ? [file.path.slice(MCP_PATH_PREFIX.length)] : []));
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** Súbory, ktoré advokát po inštalácii upravil alebo odstránil (porovnanie SHA-256 so záznamom). */
export async function pluginFileChanges(target: PluginInstallTarget, plugin: CloudImportedPlugin): Promise<FileChange[]> {
  const changes: FileChange[] = [];
  for (const file of plugin.files) {
    if (!file.contentSha256 || !file.path.startsWith(".opencode/")) continue;
    const content = await readText(installLocation(target.root, file.path, target.global));
    if (content === null) changes.push({ path: file.path, title: file.title, state: "missing" });
    else if (contentSha256(content) !== file.contentSha256) changes.push({ path: file.path, title: file.title, state: "modified" });
  }
  return changes;
}

export async function listInstalled(config: ServerConfig, recordId: string): Promise<CloudImportedPlugin[]> {
  return Object.values((await readInstalledCloudPlugins(config, recordId)).plugins);
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)$/;

/** #510: strict semver comparison of two catalog versions; anything unparsable is never "newer". */
function strictlyNewer(available: string, than: string): boolean {
  const next = SEMVER.exec(available), current = SEMVER.exec(than);
  if (!next || !current) return false;
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(next[index]) - Number(current[index]);
    if (difference) return difference > 0;
  }
  return false;
}

/**
 * Dostupné aktualizácie globálnych pluginov (bez siete). #510: kandidát je posledné vydanie (len po úspešnej
 * kontrole) a katalóg pribalený v appke; vyhrá vyššia verzia, pri rovnosti vydanie (ako doteraz).
 */
export function availableUpdates(plugins: readonly CloudImportedPlugin[], state: MarketplaceUpdateState, bundled: BundledCatalog = BUNDLED_CATALOG): PluginUpdate[] {
  const release = state.lastCheck?.status === "ok" ? state.lastCheck.release : null;
  return plugins.flatMap((plugin) => {
    if (!isMarketplacePlugin(plugin)) return [];
    const dir = plugin.lawossProvenance?.source.dir ?? plugin.pluginId.slice(MARKETPLACE_ID_PREFIX.length);
    const fromRelease = release?.plugins.find((item) => item.path === dir);
    const fromBundled = bundled.plugins.find((item) => item.path === dir);
    const next = fromBundled && (!fromRelease || strictlyNewer(fromBundled.version, fromRelease.version))
      ? { ...fromBundled, source: "bundled" as const, ref: bundled.ref }
      : fromRelease && release ? { ...fromRelease, source: "release" as const, ref: release.sha } : null;
    const installed = plugin.lawossProvenance?.version ?? null;
    if (!next || !isNewerVersion(next.version, installed)) return [];
    return [{ pluginId: plugin.pluginId, name: plugin.name, installed, available: next.version, path: next.path, source: next.source, ref: next.ref }];
  });
}

function backupName(path: string): string {
  const name = basename(path);
  const extension = extname(name);
  return `${extension ? name.slice(0, -extension.length) : name}.moja-uprava${extension}`;
}

/** Úpravu advokáta uloží bokom do `lawoss-zalohy/<čas>/…` v globálnom priečinku (mimo priečinkov skillov). */
async function backupFiles(source: PluginInstallTarget, paths: readonly string[], stamp: string): Promise<string[]> {
  const root = join(globalPluginTarget().root, "lawoss-zalohy", stamp);
  const saved: string[] = [];
  for (const path of paths) {
    const from = installLocation(source.root, path, source.global);
    const relative = path.slice(".opencode/".length);
    const to = join(root, dirname(relative), backupName(relative));
    await mkdir(dirname(to), { recursive: true });
    // Zlyhanie zálohy zastaví celú akciu ešte pred zápisom: úprava advokáta sa nesmie stratiť.
    await copyFile(from, to);
    saved.push(to);
  }
  return saved;
}

function unresolved(changes: readonly FileChange[], resolutions: Readonly<Record<string, FileResolution>>): FileChange[] {
  return changes.filter((change) => !resolutions[change.path]);
}

/** #441: the record says whether the server trusted this commit (`trustedRefs` of this install, never the request URL). */
function provenanceOf(bundle: ClaudePluginBundle, trustedRefs: readonly string[]): PluginProvenance {
  const source = bundle.preview.source;
  const trusted = source.dir !== null && isTrustedMarketplaceSource(source, source.ref, `${source.dir}/`, trustedRefs);
  return { source, version: bundle.preview.version, ...(trusted ? { trustedRef: true as const } : {}) };
}

/** Vypnuté MCP z daného riadku, aby ho reinštalácia znova nezapla (engine v2: `disabled: true`, starší tvar `enabled: false`). */
async function disabledMcp(config: ServerConfig, rowId: string, names: readonly string[]): Promise<string[]> {
  const map = runtimeMcpMap(await readRuntimeOpencodeConfig(config, rowId));
  return names.filter((name) => map[name]?.disabled === true || map[name]?.enabled === false);
}

async function restoreDisabled(config: ServerConfig, names: readonly string[]): Promise<void> {
  const target = globalPluginTarget();
  for (const name of names) await setMcpEnabled(config, target.recordId, name, false).catch(() => false);
}

async function installGlobal(config: ServerConfig, bundle: ClaudePluginBundle, trustedRefs: readonly string[], preserve?: ReadonlySet<string>, disabledMcpNames?: ReadonlySet<string>): Promise<CloudImportedPlugin> {
  const target = globalPluginTarget();
  return installCloudPlugin({
    serverConfig: config,
    workspaceId: target.recordId,
    workspaceRoot: target.root,
    marketplaceId: null,
    resolved: bundle.resolved,
    provenance: provenanceOf(bundle, trustedRefs),
    global: true,
    preserve,
    disabledMcpNames,
    // #441: an update keeps the lawyer's setup of each connection (merged onto the new defaults); the defaults are
    // recorded so the next update can tell the lawyer's values from the old version's.
    preserveConnectorSetup: true,
  });
}

/** #510: `update` when the plugin was already installed in an older version than the one available. */
export type InstallOutcome = { status: "installed" | "already_installed"; item: CloudImportedPlugin; update?: PluginUpdate };

/**
 * Nová globálna inštalácia z LAWOSS Marketplace. Už nainštalovaný plugin sa tu nemení
 * (ani neprepíše, ani nevráti na staršiu verziu); mení ho len `updateGlobalPlugin`.
 */
export async function installGlobalPlugin(config: ServerConfig, url: string, bundled: BundledCatalog = BUNDLED_CATALOG): Promise<InstallOutcome> {
  assertMarketplaceUrl(url);
  const pluginId = `${MARKETPLACE_ID_PREFIX}${url.replace(/^.*\/tree\/[a-f0-9]{40}\//, "")}`;
  const existing = (await readInstalledCloudPlugins(config, globalPluginTarget().recordId)).plugins[pluginId];
  // #510: the installed version stays (only an update changes it); the outcome says a newer one is available.
  const update = existing ? availableUpdates([existing], await readUpdateState(marketplaceStatePath(config)), bundled)[0] : undefined;
  const pending = update ? { update } : {};
  if (existing && !(await missingMcp(config, existing)).length) return { status: "already_installed", item: existing, ...pending };
  if (existing) return { status: "installed", item: await reinstallRemovedMcp(config, existing, url), ...pending };
  const trustedRefs = await savedReleaseRefs(config);
  return { status: "installed", item: await installGlobal(config, await resolveClaudePluginBundle({ url, trustedRefs }), trustedRefs) };
}

/** The commit of the installed version, when its provenance names this marketplace. */
function installedRef(plugin: CloudImportedPlugin): { ref: string; dir: string } | null {
  const source = plugin.lawossProvenance?.source;
  if (!source || source.owner !== MARKETPLACE_OWNER || source.repo !== MARKETPLACE_REPO || !source.dir || !/^[a-f0-9]{40}$/.test(source.ref)) return null;
  return { ref: source.ref, dir: source.dir };
}

/**
 * #436, #441: a plugin whose connection was removed in Settings installs again, which brings the connection back. The
 * rest stays as the lawyer left it, like the other two install paths: the installed version (not the catalog's), the
 * edited files (as `keep` in an update), and every connection still in the shared row with its own settings, turned
 * off ones off from the publication on (`disabledMcpNames`).
 */
async function reinstallRemovedMcp(config: ServerConfig, existing: CloudImportedPlugin, url: string): Promise<CloudImportedPlugin> {
  const target = globalPluginTarget();
  const installed = installedRef(existing);
  // The installed commit is trusted again only when the server itself trusted it at install time (`trustedRef` in the
  // record: bundled catalog commit or a release SHA it resolved), e.g. after a newer release moved the trusted SHA. A
  // commit that came only from a request URL (possibly fork-only), or an older record without the flag, stays generic.
  const trustedRefs = [...await savedReleaseRefs(config), ...(installed && existing.lawossProvenance?.trustedRef ? [installed.ref] : [])];
  // Network before any change on disk: on failure everything stays as it was.
  const bundle = await resolveClaudePluginBundle({ url: installed ? marketplacePluginUrl(installed.ref, installed.dir) : url, trustedRefs });
  const kept = (await pluginFileChanges(target, existing)).filter((change) => change.state === "modified").map((change) => change.path);
  const names = mcpNames(existing);
  const shared = runtimeMcpMap(await readRuntimeOpencodeConfig(config, GLOBAL_MCP_ID));
  const disabled = await disabledMcp(config, GLOBAL_MCP_ID, names);
  const item = await installGlobal(config, bundle, trustedRefs, kept.length ? new Set(kept) : undefined, new Set(disabled));
  // The publication wrote the plugin's defaults; connections that stayed get back exactly their own entries.
  for (const name of names) {
    const entry = Object.hasOwn(shared, name) ? shared[name] : undefined;
    if (entry) await addMcp(config, target.recordId, name, entry, "global");
  }
  return item;
}

/**
 * #436: connections of a plugin installed for all clients that are no longer in the shared row (removed in
 * Settings › Integrations). Such a plugin is not shown as installed, so the lawyer can install it again.
 */
export async function missingMcp(config: ServerConfig, plugin: CloudImportedPlugin): Promise<string[]> {
  const names = mcpNames(plugin);
  if (!names.length) return [];
  const map = runtimeMcpMap(await readRuntimeOpencodeConfig(config, GLOBAL_MCP_ID));
  return names.filter((name) => !Object.hasOwn(map, name));
}

export type UpdateOutcome =
  | { status: "needs_decision"; changes: FileChange[] }
  | { status: "updated"; item: CloudImportedPlugin; backups: string[]; kept: string[] };

/** Aktualizácia globálneho pluginu na verziu z posledného vydania alebo z novšieho pribaleného katalógu (#510). */
export async function updateGlobalPlugin(
  config: ServerConfig,
  pluginId: string,
  state: MarketplaceUpdateState,
  resolutions: Readonly<Record<string, FileResolution>>,
  now: Date = new Date(),
  bundled: BundledCatalog = BUNDLED_CATALOG,
): Promise<UpdateOutcome> {
  const target = globalPluginTarget();
  const installed = (await readInstalledCloudPlugins(config, target.recordId)).plugins[pluginId];
  if (!installed) throw new ApiError(404, "plugin_not_installed", "This plugin is not installed for all clients.");
  const update = availableUpdates([installed], state, bundled)[0];
  if (!update) throw new ApiError(409, "no_update", "No update is available for this plugin. Check for updates first.");
  const changes = await pluginFileChanges(target, installed);
  if (unresolved(changes, resolutions).length) return { status: "needs_decision", changes };
  // Sieť (GitHub) pred akoukoľvek zmenou na disku: pri chybe ostane všetko, ako bolo.
  // #510: the commit of the update (release SHA or the bundled catalog's), both trusted by the server itself.
  const releaseRefs = [...trustedReleaseRefs(state), ...(update.source === "bundled" ? [update.ref] : [])];
  const bundle = await resolveClaudePluginBundle({ url: marketplacePluginUrl(update.ref, update.path), trustedRefs: releaseRefs });
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const backups = await backupFiles(target, changes.filter((change) => change.state === "modified" && resolutions[change.path] === "backup").map((change) => change.path), stamp);
  const kept = changes.filter((change) => resolutions[change.path] === "keep").map((change) => change.path);
  const disabled = await disabledMcp(config, GLOBAL_MCP_ID, mcpNames(installed));
  const item = await installGlobal(config, bundle, releaseRefs, new Set(kept), new Set(disabled));
  return { status: "updated", item, backups, kept };
}

/** Odinštalovanie globálneho pluginu. Upravené súbory bez rozhodnutia nevymaže (`needs_decision`). */
export async function removeGlobalPlugin(
  config: ServerConfig,
  pluginId: string,
  resolutions: Readonly<Record<string, FileResolution>>,
  now: Date = new Date(),
): Promise<{ status: "removed"; item: CloudImportedPlugin; backups: string[] } | { status: "needs_decision"; changes: FileChange[] }> {
  const target = globalPluginTarget();
  const installed = (await readInstalledCloudPlugins(config, target.recordId)).plugins[pluginId];
  if (!installed) throw new ApiError(404, "plugin_not_installed", "This plugin is not installed for all clients.");
  const changes = (await pluginFileChanges(target, installed)).filter((change) => change.state === "modified");
  if (unresolved(changes, resolutions).length) return { status: "needs_decision", changes };
  const backups = await backupFiles(target, changes.filter((change) => resolutions[change.path] !== "replace").map((change) => change.path), now.toISOString().replace(/[:.]/g, "-"));
  const item = await removeCloudPlugin({ serverConfig: config, workspaceId: target.recordId, workspaceRoot: target.root, pluginId, global: true });
  return { status: "removed", item, backups };
}

export type MoveOutcome =
  | { status: "needs_decision"; changes: FileChange[] }
  | { status: "moved"; item: CloudImportedPlugin; backups: string[]; carried: string[] };

/**
 * Presun inštalácie z jedného priečinka (doterajší spôsob) na všetkých klientov. Voľby pri
 * upravenom súbore: `keep` prenesie úpravu do globálneho súboru, `backup` ju uloží bokom,
 * `replace` použije verziu z marketplace.
 */
export async function moveWorkspacePlugin(
  config: ServerConfig,
  workspace: PluginInstallTarget,
  pluginId: string,
  url: string,
  resolutions: Readonly<Record<string, FileResolution>>,
  now: Date = new Date(),
): Promise<MoveOutcome> {
  assertMarketplaceUrl(url);
  const legacy = (await readInstalledCloudPlugins(config, workspace.recordId)).plugins[pluginId];
  if (!legacy) throw new ApiError(404, "plugin_not_installed", "This plugin is not installed in this folder.");
  const changes = (await pluginFileChanges(workspace, legacy)).filter((change) => change.state === "modified");
  if (unresolved(changes, resolutions).length) return { status: "needs_decision", changes };

  const target = globalPluginTarget();
  const existing = (await readInstalledCloudPlugins(config, target.recordId)).plugins[pluginId];
  // Sieť len vtedy, keď plugin pre všetkých klientov ešte nie je; pri chybe sa nič nezmení.
  const moveRefs = await savedReleaseRefs(config);
  const bundle = existing ? null : await resolveClaudePluginBundle({ url, trustedRefs: moveRefs });
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const backups = await backupFiles(workspace, changes.filter((change) => resolutions[change.path] === "backup").map((change) => change.path), stamp);
  const carriedContent = new Map<string, string>();
  for (const change of changes.filter((item) => resolutions[item.path] === "keep")) {
    const content = await readText(installLocation(workspace.root, change.path, false));
    if (content !== null) carriedContent.set(change.path, content);
  }

  const names = mcpNames(legacy);
  const disabled = [...await disabledMcp(config, workspace.recordId, names), ...await disabledMcp(config, GLOBAL_MCP_ID, names)];
  // Destination publication can fail. Keep the active source and its registry
  // until the global files, carried edits and backups have all been written.
  const item = bundle ? await installGlobal(config, bundle, moveRefs, undefined, new Set(disabled)) : existing!;

  // Prenesená úprava: prepíše globálny súbor, len ak ho advokát globálne neupravil; inak ide bokom.
  const globalChanged = new Set((await pluginFileChanges(target, item)).map((change) => change.path));
  const carried: string[] = [];
  for (const [path, content] of carriedContent) {
    if (bundle || !globalChanged.has(path)) {
      const location = installLocation(target.root, path, true);
      await mkdir(dirname(location), { recursive: true });
      await writeFile(location, content, "utf8");
      carried.push(path);
    } else {
      const to = join(target.root, "lawoss-zalohy", stamp, dirname(path.slice(".opencode/".length)), backupName(path));
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, content, "utf8");
      backups.push(to);
    }
  }
  // Source removal clears matching MCPs in both rows. Restore the freshly
  // published global entries, rather than the old workspace resource paths.
  const sharedPublished = runtimeMcpMap(await readRuntimeOpencodeConfig(config, GLOBAL_MCP_ID));
  await removeCloudPlugin({ serverConfig: config, workspaceId: workspace.recordId, workspaceRoot: workspace.root, pluginId, scope: "workspace" });
  for (const name of names) {
    const entry = sharedPublished[name];
    if (entry) await addMcp(config, target.recordId, name, entry, "global");
  }
  await restoreDisabled(config, [...new Set(disabled)]);
  return { status: "moved", item, backups, carried };
}
