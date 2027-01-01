/**
 * LAWOSS: pripojené priečinky klienta na serveri (MČ 19. 10. 2026).
 *
 * - Spoločný súbor enginu (`OPENCODE_CONFIG`) je jeden pre všetkých klientov, preto do neho žiadne
 *   povolenie `external_directory` pracovného priestoru nejde (`withoutClientFolderGrants`; ostane len
 *   holé `*`, odmietnutia a otázky). Engine priečinky klienta dostane po chatoch: server zapíše vedľa
 *   neho mapu klientov a ich pripojených priečinkov a plugin `lawoss-linked-folders` podľa nej odpovie
 *   na otázku `external_directory` len v chatoch toho klienta.
 * - Natívny zápis zoznamu (Nastavenia, Domov klienta, PATCH konfigurácie) odmietne nový priečinok, ktorý
 *   je relatívny, obsahuje dáta aplikácie, leží v inom registrovanom klientovi alebo ho obsahuje, alebo
 *   leží v praxi (okrem pamäte kancelárie). Mapa aj plugin tie isté pravidlá uplatnia znova, takže ani
 *   položka zapísaná inou cestou (napr. migrácia starej konfigurácie) nič neotvorí.
 */
import { access, lstat, mkdir, opendir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { ApiError } from "../errors.js";
import { appliedOrgPolicy } from "../org-policy.js";
import { readRuntimeOpencodeConfig, runtimeExternalDirectory, runtimeStorageDir } from "../runtime-opencode-config-store.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { canonicalPath, commandMentionsFolder, folderOfGrant, isOfficeMemoryFolder, LINKED_FOLDERS_MAP_FILE, linkedFolderConflict, separateNestedClients, type LinkedFolderConflict, type LinkedFoldersMap } from "./linked-folders-rules.js";
import { surveyLinkedFolder } from "./linked-folder-survey.js";
import { clientSettingsReadable } from "./unreadable-client-settings.js";
import { isPathWithin } from "./path-within.js";
import { yoloModeActive } from "./yolo-mode.js";

export function linkedFoldersMapPath(config: ServerConfig): string {
  return join(runtimeStorageDir(config), LINKED_FOLDERS_MAP_FILE);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Bez povolení `external_directory` pracovného priestoru v spoločnom súbore: preč ide každé `allow`
 * (`<priečinok>/*`, `/**`, glob, holý priečinok, `~/…`) okrem holého `*`; odmietnutia a otázky ostanú.
 */
export function withoutClientFolderGrants(permission: Record<string, unknown>): Record<string, unknown> {
  const entries = permission.external_directory;
  if (!isRecord(entries)) return permission;
  const kept = Object.fromEntries(Object.entries(entries).filter(([key, value]) => value !== "allow" || key.trim() === "*"));
  const { external_directory: _grants, ...rest } = permission;
  return Object.keys(kept).length ? { ...rest, external_directory: kept } : rest;
}

async function existingCanonical(path: string): Promise<string | null> {
  return path ? await canonicalPath(path).catch(() => null) : null;
}

/** Profil kancelárie z onboardingu (koreň, jurisdikcia, jazyk). */
export const officeProfilePath = (config: ServerConfig): string => join(runtimeStorageDir(config), "lawoss-onboarding", "profile.json");

/** Koreň praxe z profilu onboardingu (ako `agent-client-boundary.ts`); bez profilu `null`. */
export async function officeRoot(config: ServerConfig): Promise<string | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(officeProfilePath(config), "utf8"));
    const root = raw && typeof raw === "object" && "officeRoot" in raw && typeof raw.officeRoot === "string" ? raw.officeRoot : null;
    return root ? await existingCanonical(root) : null;
  } catch {
    return null;
  }
}

/**
 * Meno advokáta z profilu onboardingu (koord. #115, B): podpis schválenia zápisu do pamäte kancelárie. Agent ho
 * nezadáva; bez profilu alebo mena `null`.
 */
export async function officeLawyerName(config: ServerConfig): Promise<string | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(officeProfilePath(config), "utf8"));
    const name = raw && typeof raw === "object" && "lawyerName" in raw && typeof raw.lawyerName === "string" ? raw.lawyerName.trim() : "";
    return name && !/[\u0000-\u001f\u007f]/.test(name) ? name.slice(0, 200) : null;
  } catch {
    return null;
  }
}

/** Lokálni klienti: bez vzdialených a bez wiki (wiki má vlastné pravidlá prístupu, nie je klient). */
const localWorkspaces = (config: ServerConfig): WorkspaceInfo[] => config.workspaces.filter((workspace) => workspace.preset !== "wiki" && Boolean(workspace.path));

/**
 * Interný domovský priestor appky (`lawoss-domov` v Electron userData vedľa `legalwork-workspaces.json`,
 * `apps/desktop/electron/lawoss-home-workspace.mjs`): nie je klient. Jeho rodič sú dáta aplikácie (N-20).
 */
async function appHomeDataDir(workspace: WorkspaceInfo): Promise<string | null> {
  if (!workspace.path || basename(workspace.path) !== "lawoss-domov") return null;
  const parent = await existingCanonical(dirname(workspace.path));
  if (parent && parent === await desktopUserData()) return parent;
  return await access(join(dirname(workspace.path), "legalwork-workspaces.json")).then(() => parent, () => null);
}

/**
 * Electron userData desktopu (`LAWOSS_USER_DATA`, nastaví `apps/desktop/electron/runtime.mjs` pred štartom servera):
 * dáta aplikácie aj na profile, ktorý domovský priestor nemá (starší profil s klientmi). Len absolútna cesta.
 */
async function desktopUserData(): Promise<string | null> {
  const value = process.env.LAWOSS_USER_DATA?.trim();
  return value && isAbsolute(value) ? existingCanonical(value) : null;
}

/** Klienti: lokálne priestory bez interného domovského priestoru appky. */
export async function clientWorkspaces(config: ServerConfig): Promise<WorkspaceInfo[]> {
  const home = await Promise.all(localWorkspaces(config).map(async (workspace) => ({ workspace, home: await appHomeDataDir(workspace) })));
  return home.filter((entry) => entry.home === null).map((entry) => entry.workspace);
}

/**
 * Dáta aplikácie: úložisko runtime (súbor enginu, mapa, pluginy), priečinok konfigurácie servera (tokeny),
 * Electron userData (zoznam priečinkov, profil) a userData s domovským priestorom.
 */
async function appDataDirs(config: ServerConfig): Promise<string[]> {
  const runtime = await existingCanonical(runtimeStorageDir(config)) ?? runtimeStorageDir(config);
  const configDir = config.configPath && isAbsolute(config.configPath) ? await existingCanonical(dirname(config.configPath)) : null;
  const homes = await Promise.all(localWorkspaces(config).map(appHomeDataDir));
  return [...new Set([runtime, configDir, await desktopUserData(), ...homes].filter((dir): dir is string => dir !== null))];
}

async function canonicalClientRoots(config: ServerConfig) {
  const clients = await clientWorkspaces(config);
  return Promise.all(clients.map(async (client) => ({ id: client.id, root: await existingCanonical(client.path) })));
}

/** Časť rozsahu spoločná pre všetkých klientov. Mapa ju číta raz, nie znova pre každého klienta (rástlo to s druhou mocninou). */
async function sharedConflictScope(config: ServerConfig) {
  const clients = await canonicalClientRoots(config);
  const wikis = await Promise.all(config.workspaces.filter((entry) => entry.preset === "wiki" && entry.path).map((entry) => existingCanonical(entry.path)));
  return {
    clients,
    contentRoots: wikis.filter((root): root is string => root !== null),
    officeRoot: await officeRoot(config),
    protectedDirs: await appDataDirs(config),
  };
}
type SharedConflictScope = Awaited<ReturnType<typeof sharedConflictScope>>;

async function clientScope(workspace: WorkspaceInfo, clients: SharedConflictScope["clients"]) {
  return {
    ownRoot: await existingCanonical(workspace.path),
    otherRoots: clients.flatMap((client) => client.id !== workspace.id && client.root !== null ? [client.root] : []),
  };
}

/** Rozsah pravidiel pre jeden pracovný priestor: jeho koreň, ostatní registrovaní, prax a dáta aplikácie. */
async function conflictScope(config: ServerConfig, workspace: WorkspaceInfo, shared?: SharedConflictScope) {
  const { clients, ...rest } = shared ?? await sharedConflictScope(config);
  return { ...rest, ...await clientScope(workspace, clients) };
}

const conflictErrors: Record<LinkedFolderConflict, () => ApiError> = {
  relative: () => new ApiError(400, "linked_folder_relative", "Use an absolute folder path."),
  app_data: () => new ApiError(409, "linked_folder_app_data", "This folder is inside or contains LAWOSS application data and cannot be linked."),
  other_client: () => new ApiError(409, "linked_folder_other_client", "This folder belongs to another client and cannot be linked."),
  practice: () => new ApiError(409, "linked_folder_practice", "Folders of the practice cannot be linked. Link a folder outside the practice."),
};

/** Mäkké odmietnutie: priečinok vyzerá ako prax; pripojí sa len s výslovným potvrdením tohto priečinka v aplikácii. */
const otherCodeError = (folder: string, code: string) => new ApiError(409, "linked_folder_other_code",
  "This folder is named with another client's code. Confirm in the app that it belongs to this client.", { folder, code });
const practiceLikeError = (folder: string, clients: string[]) => new ApiError(409, "linked_folder_practice_like",
  "This folder looks like it holds the folders of several clients. Link a specific folder, or confirm this folder in the app.", { folder, clients });

/** Karta klienta presne týmto menom (ako prehľad OKF v appke); odkaz ani priečinok sa nerátajú. */
const CLIENT_CARDS = new Set(["client.md", "klient.md"]);
/** Koľko úrovní nad registrovaným priečinkom sa hľadá karta (spis `Klienti/C001/Spisy/M001` = 2). */
const CLIENT_CARD_LEVELS = 4;

/** Výpis veľkého predka preskočíme iba pri preukázanej neprítomnosti oboch názvov. */
async function mayHaveClientCard(folder: string): Promise<boolean> {
  for (const name of CLIENT_CARDS) {
    try {
      await lstat(join(folder, name));
      return true;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) return true;
    }
  }
  return false;
}

/**
 * N-A7-14: priečinok klienta, ku ktorému registrovaný priečinok patrí: on sám alebo najbližší predok s kartou klienta,
 * nikdy koreň praxe ani nič nad ním. Registrovaný spis tak patrí klientovi, nie je „iný klient“. Bez karty `null`.
 */
export async function clientCardFolder(root: string, practice: string | null): Promise<string | null> {
  let folder = root;
  for (let level = 0; level <= CLIENT_CARD_LEVELS; level++) {
    // Koreň praxe ani jeho predok (napr. domov s registrovaným kontajnerom) nie je klient.
    if (practice && isPathWithin(folder, practice)) return null;
    if (await mayHaveClientCard(folder)) {
      // Aj na disku nerozlišujúcom veľkosť písmen rozhoduje presný názov a typ položky.
      try {
        for await (const entry of await opendir(folder)) {
          if (entry.isFile() && CLIENT_CARDS.has(entry.name)) return folder;
        }
      } catch { /* Nečitateľný priečinok ako doteraz preskočíme. */ }
    }
    const parent = dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
  return null;
}

/**
 * Mapa pre plugin: kanonický koreň každého lokálneho klienta, jeho pripojené priečinky bez kolízií, priečinok klienta
 * s kartou a či je zapnutý režim YOLO (zapíše sa s každým súborom enginu, teda aj po prepnutí YOLO).
 */
export async function buildLinkedFoldersMap(config: ServerConfig): Promise<LinkedFoldersMap> {
  const firm = await appliedOrgPolicy(config, "tools.permissions").catch(() => null);
  const practice = await officeRoot(config);
  // Priečinky mimo projektu určuje firma; korene a karty klientov plugin aj tak potrebuje pre vnorených klientov (#264).
  if (firm?.value.external_directory !== undefined) {
    const roots = await Promise.all((await clientWorkspaces(config)).map((workspace) => existingCanonical(workspace.path)));
    const clients = await Promise.all(roots.filter((root): root is string => root !== null).map(async (root) => ({ root, folders: [], client: await clientCardFolder(root, practice) })));
    return { version: 1, officeRoot: practice, clients, firmManaged: true };
  }
  const clients = [];
  const shared = await sharedConflictScope(config);
  for (const workspace of await clientWorkspaces(config)) {
    // #542: klient s nečitateľnými nastaveniami zostane hranicou pre ostatných, ale bez pripojených priečinkov.
    const linked = await clientSettingsReadable(config, workspace.id)
      ? await clientLinkedFolders(config, workspace, shared)
      : await existingCanonical(workspace.path).then((root) => root ? { root, folders: [] } : null);
    if (linked) clients.push({ ...linked, client: await clientCardFolder(linked.root, practice) });
  }
  return { version: 1, officeRoot: practice, clients, firmManaged: false, ...(await yoloModeActive(config) ? { yolo: true } : {}) };
}

/** Kanonický koreň klienta a jeho pripojené priečinky z natívneho zoznamu, ktoré prejdú pravidlami; bez koreňa `null`. */
async function clientLinkedFolders(config: ServerConfig, workspace: WorkspaceInfo, shared?: SharedConflictScope): Promise<{ root: string; folders: string[] } | null> {
  const scope = await conflictScope(config, workspace, shared);
  if (!scope.ownRoot) return null;
  const grants = runtimeExternalDirectory(await readRuntimeOpencodeConfig(config, workspace.id));
  const candidates = Object.entries(externalDirectoryMap(grants)).flatMap(([key, value]) => {
    const folder = folderOfGrant(key, value);
    return folder ? [folder] : [];
  });
  const folders: string[] = [];
  for (const folder of candidates) {
    if (linkedFolderConflict(folder, scope) === "relative") continue;
    const canonical = await canonicalPath(folder);
    if (linkedFolderConflict(canonical, scope) === null) folders.push(canonical);
  }
  return { root: scope.ownRoot, folders };
}

/**
 * Pripojené priečinky, z ktorých smie príprava dokumentov klienta čítať (kanonicky, bez koreňa klienta). Tie isté
 * pravidlá ako mapa pre plugin; volá sa pri každom čítaní, takže odpojený priečinok prestane platiť hneď.
 * Firma, ktorá spravuje priečinky mimo projektu, a wiki ich nemajú: dokumenty ostanú v koreni.
 */
export async function documentLinkedFolders(config: ServerConfig, workspace: WorkspaceInfo): Promise<string[]> {
  if (workspace.preset === "wiki") return [];
  const firm = await appliedOrgPolicy(config, "tools.permissions").catch(() => null);
  if (firm?.value.external_directory !== undefined) return [];
  if (!(await clientWorkspaces(config)).some((entry) => entry.id === workspace.id)) return [];
  return (await clientLinkedFolders(config, workspace))?.folders ?? [];
}

// Zápisy mapy idú za sebou a obsah sa skladá až v rade: staršie zostavenie nikdy nepremenuje posledné.
const mapWrites = new Map<string, Promise<void>>();

/** Atomický zápis mapy vedľa súboru enginu (plugin ju číta pri každej otázke). */
export async function writeLinkedFoldersMap(config: ServerConfig): Promise<void> {
  const path = linkedFoldersMapPath(config);
  const job = async () => {
    const content = JSON.stringify(await buildLinkedFoldersMap(config));
    await mkdir(runtimeStorageDir(config), { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, content, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  };
  const next = (mapWrites.get(path) ?? Promise.resolve()).then(job, job);
  mapWrites.set(path, next);
  try { await next; }
  finally { if (mapWrites.get(path) === next) mapWrites.delete(path); }
}

/**
 * Obnova mapy pri registrácii, odobratí či presune klienta (háčik `onWorkspacesChanged`). Len ak mapu
 * už zapísal engine tohto servera; prebiehajúce zápisy počká zastavenie servera.
 */
export function linkedFoldersMapRefresher(config: ServerConfig): { refresh: () => void; stop: () => Promise<void> } {
  const pending = new Set<Promise<void>>();
  let stopped = false;
  return {
    refresh: () => {
      if (stopped) return;
      const job = access(linkedFoldersMapPath(config)).then(() => writeLinkedFoldersMap(config), () => undefined).catch(() => undefined);
      pending.add(job);
      void job.finally(() => pending.delete(job));
    },
    stop: async () => {
      stopped = true;
      await Promise.all(pending);
    },
  };
}

/**
 * Natívny zápis zoznamu: nový priečinok nesmie byť relatívny ani zasahovať do iného klienta, praxe či dát aplikácie.
 * Priečinok mimo klienta sa ešte prezrie (`linked-folder-survey.ts`): značky OKF iného klienta alebo kancelárie
 * ho odmietnu vždy, podoba praxe a kód iného klienta len bez potvrdenia (`confirmedPracticeLike` z aplikácie po otázke advokátovi).
 */
export async function requireLinkableFolders(config: ServerConfig, workspace: WorkspaceInfo, folders: readonly string[], existing: readonly string[], confirmedPracticeLike: readonly string[] = []): Promise<void> {
  const added = folders.filter((folder) => !existing.includes(folder));
  if (added.length === 0) return;
  const scope = await conflictScope(config, workspace);
  const confirmed = await Promise.all(confirmedPracticeLike.filter((folder) => linkedFolderConflict(folder, scope) !== "relative").map(canonicalPath));
  for (const folder of added) {
    const relative = linkedFolderConflict(folder, scope);
    if (relative === "relative") throw conflictErrors.relative();
    const canonical = await canonicalPath(folder);
    const conflict = linkedFolderConflict(canonical, scope);
    if (conflict) throw conflictErrors[conflict]();
    if ((scope.ownRoot && isPathWithin(scope.ownRoot, canonical)) || isOfficeMemoryFolder(canonical, scope.officeRoot)) continue;
    const survey = await surveyLinkedFolder(canonical, scope.ownRoot);
    if (survey?.kind === "practice_like") { if (!confirmed.includes(canonical)) throw practiceLikeError(folder, survey.clients); }
    else if (survey?.kind === "other_code") { if (!confirmed.includes(canonical)) throw otherCodeError(folder, survey.code); }
    else if (survey) throw conflictErrors[survey.kind]();
  }
}

/**
 * PATCH konfigurácie pracovného priestoru: nové `allow` v `external_directory` smie byť len holé `*`
 * alebo `<absolútny priečinok>/*`, ktorý prejde tými istými pravidlami ako natívny zoznam.
 */
export async function requireLinkableExternalDirectory(config: ServerConfig, workspace: WorkspaceInfo, update: unknown, existing: Record<string, unknown>): Promise<void> {
  if (!isRecord(update)) return;
  const folders: string[] = [];
  for (const [key, value] of Object.entries(update)) {
    if (value !== "allow" || existing[key] === "allow" || key.trim() === "*") continue;
    const folder = folderOfGrant(key, value);
    if (!folder) throw new ApiError(400, "linked_folder_pattern", "Folder access can only be granted as <absolute folder>/*.");
    folders.push(folder);
  }
  await requireLinkableFolders(config, workspace, folders, []);
}

/**
 * Kanonické korene iných klientov zaregistrovaných vnútri koreňa tohto klienta. Súborové nástroje klienta
 * ich obchádzajú rovnako ako `externalDirectoryAllowed` (najhlbší registrovaný koreň vlastní cieľ, review #221).
 */
export async function nestedClientRoots(config: ServerConfig, workspace: WorkspaceInfo): Promise<string[]> {
  const { ownRoot, otherRoots } = await clientScope(workspace, await canonicalClientRoots(config));
  return ownRoot ? otherRoots.filter((root) => root !== ownRoot && isPathWithin(ownRoot, root)) : [];
}

/**
 * Vnorení klienti, ktorým nepatria chaty nadradeného klienta (#264): `nestedClientRoots` okrem registrovaných spisov
 * toho istého klienta (N-A7-14, review #295), teda vnútorných priečinkov, ktorých najbližšia karta klienta je karta
 * tohto klienta. Bez karty (ani jednej strany) sa vnorený priečinok berie prísne ako iný klient.
 */
export async function foreignNestedClientRoots(config: ServerConfig, workspace: WorkspaceInfo): Promise<string[]> {
  const nested = await nestedClientRoots(config, workspace);
  if (!nested.length) return nested;
  const practice = await officeRoot(config);
  const own = await existingCanonical(workspace.path);
  const ownCard = own ? await clientCardFolder(own, practice) : null;
  if (!ownCard) return nested;
  const cards = await Promise.all(nested.map((root) => clientCardFolder(root, practice)));
  return nested.filter((_, index) => cards[index] !== ownCard);
}

/** Priečinky klienta na zdieľanie do sandboxu: len tie, ktoré pravidlá pripojených priečinkov dovolia. */
export async function linkableFolders(config: ServerConfig, workspace: WorkspaceInfo, folders: readonly string[]): Promise<string[]> {
  // Wiki nie je klient: jej povolenia projektov majú vlastné pravidlá (wiki/access.ts).
  if (workspace.preset === "wiki") return [...folders];
  const scope = await conflictScope(config, workspace);
  const kept: string[] = [];
  for (const folder of folders) {
    if (linkedFolderConflict(folder, scope) === "relative") continue;
    if (linkedFolderConflict(await canonicalPath(folder), scope) === null) kept.push(folder);
  }
  return kept;
}

/** Engine v2 form of `withoutClientFolderGrants`: every folder `allow` rule except the bare `*` goes; denials and asks stay. */
export function withoutClientFolderGrantRules<R extends { action: string; resource: string; effect: string }>(rules: readonly R[]): R[] {
  return rules.filter(rule => !(rule.action === "external_directory" && rule.effect === "allow" && rule.resource.trim() !== "*"));
}

/** Engine v2 folder rules as the v1 `{ pattern: effect }` map that the portable OKF readers take: the last rule per pattern wins. */
export function externalDirectoryMap(rules: readonly { action: string; resource: string; effect: string }[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const rule of rules) if (rule.action === "external_directory") { delete map[rule.resource]; map[rule.resource] = rule.effect; }
  return map;
}

/**
 * #264: kanonické korene klientov, ktoré sú s týmto klientom vnorené (vnútri neho alebo on v nich) a pritom sú iným
 * klientom (pravidlo `separateNestedClients`, rovnaké ako v plugine `lawoss-linked-folders`). Kontajner praxe sa nepočíta.
 */
export async function separateNestedClientRoots(config: ServerConfig, workspace: WorkspaceInfo): Promise<string[]> {
  const practice = await officeRoot(config);
  const entries = await Promise.all((await clientWorkspaces(config)).map(async (entry) => {
    const root = await existingCanonical(entry.path);
    return root ? { id: entry.id, client: { root, folders: [], client: await clientCardFolder(root, practice) } } : null;
  }));
  const clients = entries.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const own = clients.find((entry) => entry.id === workspace.id)?.client;
  if (!own) return [];
  const map: LinkedFoldersMap = { version: 1, officeRoot: practice, clients: clients.map((entry) => entry.client), firmManaged: false };
  return map.clients.filter((client) => separateNestedClients(map, own, client)).map((client) => client.root);
}

/**
 * Príkaz spravovaného shellu (`legalwork_shell`), ktorý spomína priečinok vnoreného iného klienta (`commandMentionsFolder`,
 * v príkaze alebo pracovnom priečinku): koreň toho klienta, inak `null`. Server potom ukáže kartu s varovaním aj v YOLO.
 */
export async function nestedClientInCommand(config: ServerConfig, workspace: WorkspaceInfo, command: { command: string; workdir?: string }, cwd: string, guestRoot?: string): Promise<string | null> {
  if (workspace.preset === "wiki") return null;
  const roots = await separateNestedClientRoots(config, workspace);
  if (!roots.length) return null;
  const host = await existingCanonical(workspace.path) ?? workspace.path;
  const hostCwd = await existingCanonical(cwd) ?? cwd;
  const text = `${command.command}\n${command.workdir ?? ""}`;
  return roots.find((root) => commandMentionsFolder(text, hostCwd, [root], guestRoot ? { host, guest: guestRoot } : undefined)
    || (workspace.path !== host && commandMentionsFolder(text, cwd, [join(workspace.path, relative(host, root))]))) ?? null;
}
