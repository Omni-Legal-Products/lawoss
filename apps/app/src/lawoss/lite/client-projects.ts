/**
 * Klient = natívny projekt (registrovaný priečinok klienta), rozhodnutie MČ 19. 10. 2026.
 * Čistý model bez Reactu: ktoré priečinky sa v sekcii klientov neukážu, ktorý viditeľný projekt
 * vlastní ktorého klienta z prehľadu OKF (podľa cesty na disku) a od ktorého priečinka sa číta prax.
 */
import { isRetiredRemoteWorkspace } from "@legalwork/types/workspace";
import { addDays, deadlineKey, type MatterOverview } from "../../../../../lawoss/okf/read";
import type { RouteWorkspace } from "@/react-app/shell/route-workspaces";
import { locateInScope, type OkfReadResult, type OkfScope } from "../okf/read-model";
import { clientFolderFor } from "./client-tree";
import { comparable, folderPath, within } from "./matter-conversations";
import type { ClientGroup } from "./today-model";

type Group = Pick<ClientGroup, "key" | "matters">;
type Workspace = Pick<RouteWorkspace, "id" | "path" | "workspaceType">;

/** Stav prehľadu OKF: číta sa, nedá sa prečítať, alebo je načítaný (rozsah, klienti, veci). */
export type ClientOverviewState =
  | { status: "pending" }
  | { status: "unavailable" }
  | { status: "ready"; scope: OkfScope; groups: readonly Group[]; matters: readonly Pick<MatterOverview, "path">[] };

export type ClientNavModel = {
  /** Projekty, ktoré sekcia klientov (aj pripnuté) neukáže. */
  hidden: ReadonlySet<string>;
  /** Viditeľný projekt, ktorý vlastní klienta z prehľadu (kľúč skupiny → id projektu). */
  ownerOf: ReadonlyMap<string, string>;
  /** Viditeľné projekty, ktoré sú klienti OKF (vlastnia klienta alebo sú členom rozsahu praxe). */
  clients: ReadonlySet<string>;
  /** Registrovaný koreň praxe (jeden priečinok pre všetko alebo kancelária), ak je. */
  practiceRootId: string | null;
  /** Viditeľné lokálne projekty; vlastník priečinka je najhlbší z nich. */
  visible: readonly Workspace[];
};

const isLocal = (w: Workspace): boolean => !isRetiredRemoteWorkspace(w) && Boolean(w.path);
const strictlyWithin = (outer: string, inner: string): boolean => outer !== inner && within(outer, inner);

/** Absolútny priečinok cesty z prehľadu (voči koreňu rozsahu); mimo rozsahu `null`. */
/** Priečinok klienta z prehľadu na disku (karta, tvar cesty, inak jeho vec), v pôvodnom tvare pre engine; mimo rozsahu `null`. */
export function clientGroupDirectory(scope: OkfScope, group: Group): string | null {
  // Vec bez klienta nemá priečinok klienta; priečinok veci nie je miesto pre chat klienta.
  if (group.key.startsWith("matter:")) return null;
  const folder = groupFolder(group);
  const at = folder === null ? null : locateInScope(scope, folder);
  // Prázdna cesta = koreň priečinka rozsahu (napr. koreň praxe), nie priečinok klienta.
  return at?.workspace.path && at.path ? folderPath(at.workspace, at.path) : null;
}

export function overviewFolder(scope: OkfScope, relative: string): string | null {
  const at = locateInScope(scope, relative);
  return at?.workspace.path ? comparable(folderPath(at.workspace, at.path)) : null;
}

/** Priečinok skupiny klienta v prehľade: karta alebo tvar cesty klienta, inak jej (jediná) vec. */
const groupFolder = (group: Group): string | null =>
  clientFolderFor(group.key, group.matters[0]?.path ?? "") ?? group.matters[0]?.path ?? null;

/**
 * Kandidáti na vlastníka priečinka prípadu pre domov klienta (review #246, P2): viditeľné projekty a k nim skrytí
 * zaregistrovaní vnorení klienti, ktorí majú vlastnú skupinu klienta (karta). Ich prípady, termíny a vstupy tak patria
 * im, nie vonkajšiemu klientovi; zaregistrovaná staršia vec (bez karty klienta) ostáva vonkajšiemu klientovi.
 */
export function overviewOwners(model: Pick<ClientNavModel, "visible" | "hidden">, workspaces: readonly Workspace[], scope: OkfScope, groups: readonly Group[]): Workspace[] {
  const clientDirs = new Set(groups.flatMap((group) => clientGroupDirectory(scope, group) ?? []).map(comparable));
  const nested = workspaces.filter((w) => model.hidden.has(w.id) && isLocal(w) && clientDirs.has(comparable(w.path)));
  return [...model.visible, ...nested];
}

/** Najhlbší viditeľný projekt, v ktorom priečinok leží; `null` = žiadny. */
export function ownerOfFolder(visible: readonly Workspace[], folder: string): string | null {
  let best: Workspace | null = null;
  for (const w of visible) {
    const dir = comparable(w.path);
    if (within(dir, folder) && (!best || dir.length > comparable(best.path).length)) best = w;
  }
  return best?.id ?? null;
}

// Comparable paths have no trailing slash except for the filesystem root.
// Walk whole path segments only, exactly as within() does.
function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  if (slash < 0 || path === "/") return "";
  return path.slice(0, slash || 1);
}

function closestFolder(roots: ReadonlySet<string> | ReadonlyMap<string, string>, path: string): string | null {
  for (let dir = path; dir; dir = parentFolder(dir)) {
    if (roots.has(dir)) return dir;
  }
  return null;
}

type ProjectPath = { id: string; dir: string };

function indexedOwners(projects: readonly ProjectPath[]) {
  const owners = new Map<string, string>();
  for (const { id, dir } of projects) {
    // As in ownerOfFolder, the first registered spelling wins a tie.
    if (!owners.has(dir)) owners.set(dir, id);
  }
  return (dir: string) => {
    const closest = closestFolder(owners, dir);
    return closest === null ? null : owners.get(closest) ?? null;
  };
}

/** Resolve comparable folders against one snapshot of registered owners. */
export function folderOwnerLookup(owners: readonly Workspace[]) {
  return indexedOwners(owners.map(({ id, path }) => ({ id, dir: comparable(path) })));
}

/**
 * Čo sekcia klientov ukáže a kto koho vlastní (oprava po review 19. 10. 2026):
 * - bez praxe sa neskrýva nič;
 * - kým sa spojenie, koreň praxe alebo prehľad praxe číta, skryjú sa kandidáti (priečinok s iným
 *   registrovaným v sebe alebo v inom), aby sa nič neukázalo a hneď nezmizlo (radšej neskôr než bliknúť);
 * - registrovaná staršia vec (priečinok veci z prehľadu) nie je klient; skryje sa, keď ju pokrýva iný
 *   viditeľný projekt (jej klient alebo koreň), a ani nevlastní klientov;
 * - registrovaný podpriečinok iného klienta sa skryje;
 * - koreň praxe sa skryje, len keď všetkých klientov z prehľadu vlastnia viditeľné registrované projekty
 *   klientov; inak ostane a jeho Prípady ukážu len klientov, ktorých nevlastní nikto iný.
 */
export function clientNavModel(workspaces: readonly Workspace[], practiceRoot: string | null | undefined, overview: ClientOverviewState): ClientNavModel {
  const local = workspaces.filter(isLocal).map((w) => ({ workspace: w, id: w.id, dir: comparable(w.path) }));
  const ready = overview.status === "ready" ? overview : null;
  const groups = ready?.groups.map((group) => {
    const folder = groupFolder(group);
    return { key: group.key, dir: folder === null ? null : overviewFolder(ready.scope, folder) };
  }) ?? [];
  const hidden = new Set<string>();
  const root = practiceRoot ? comparable(practiceRoot) : null;
  const practiceRootId = root === null ? null : local.find((w) => w.dir === root)?.id ?? null;
  const holdCandidates = (paths: readonly ProjectPath[]) => {
    if (paths.length < 2) return;
    // A registered office followed by its descendants needs no index.
    const first = paths[0];
    if (paths.every(({ id, dir }, i) => i === 0 || (id !== first.id && strictlyWithin(first.dir, dir)))) {
      for (const { id } of paths) hidden.add(id);
      return;
    }
    const ids = new Set<string>();
    const dirs = new Set<string>();
    for (const { id, dir } of paths) {
      ids.add(id);
      dirs.add(dir);
    }
    if (ids.size !== paths.length) {
      // A repeated project cannot hide itself, even at a different path.
      for (const { id, dir } of paths) {
        if (paths.some((o) => o.id !== id && (strictlyWithin(o.dir, dir) || strictlyWithin(dir, o.dir)))) hidden.add(id);
      }
      return;
    }
    // Each registered ancestor is itself visited, so the nearest one suffices.
    const nested = new Set<string>();
    for (const dir of dirs) {
      const parent = closestFolder(dirs, parentFolder(dir));
      if (parent === null) continue;
      nested.add(dir);
      nested.add(parent);
    }
    for (const { id, dir } of paths) if (nested.has(dir)) hidden.add(id);
  };
  if (practiceRoot === undefined) {
    // Prax ešte nie je známa (len kým sa číta profil): ktorýkoľvek z vnorených by mohol byť koreň praxe alebo jeho vec.
    holdCandidates(local);
  } else if (root && overview.status === "pending") {
    // Prax je známa, prehľad sa číta: len kandidáti pod koreňom praxe; nesúvisiace vnorené projekty ostanú.
    holdCandidates(local.filter((w) => within(root, w.dir)));
  } else if (root) {
    const inside = local.filter((w) => within(root, w.dir));
    const roots = inside.filter((w) => w.dir === root);
    const others = inside.filter((w) => w.dir !== root);
    const matterDirs = new Set(ready?.matters.flatMap((m) => overviewFolder(ready.scope, m.path) ?? []));
    const isMatter = (w: ProjectPath) => closestFolder(matterDirs, w.dir) !== null;
    const clients = others.filter((w) => !isMatter(w));
    const clientDirs = new Set(clients.map((w) => w.dir));
    for (const w of clients) {
      if (closestFolder(clientDirs, parentFolder(w.dir)) !== null) hidden.add(w.id);
    }
    const visibleClients = clients.filter((w) => !hidden.has(w.id));
    if (visibleClients.length > 0) {
      // Prázdny prehľad (žiadny klient) koreň neskryje: nie je čím doložiť, že ho nikto nepotrebuje.
      const owner = indexedOwners(visibleClients);
      const allOwned = groups.length > 0 && groups.every(({ dir }) => dir !== null && owner(dir) !== null);
      // Prehľad sa nedá prečítať: koreň ostane, nikto nezmizne.
      if (allOwned) for (const w of roots) hidden.add(w.id);
    }
    const containers = new Set([...visibleClients, ...roots.filter((w) => !hidden.has(w.id))].map((w) => w.dir));
    for (const w of others.filter(isMatter)) {
      if (closestFolder(containers, parentFolder(w.dir)) !== null) hidden.add(w.id);
    }
  }
  const visible = local.filter((w) => !hidden.has(w.id));
  const ownerOf = new Map<string, string>();
  const owner = indexedOwners(visible);
  for (const { key, dir } of groups) {
    const id = dir === null ? null : owner(dir);
    if (id) ownerOf.set(key, id);
  }
  const clients = new Set(ownerOf.values());
  for (const m of ready?.scope.members ?? []) if (!hidden.has(m.workspace.id)) clients.add(m.workspace.id);
  return { hidden, ownerOf, clients, practiceRootId, visible: visible.map((w) => w.workspace) };
}

/**
 * Od ktorého priečinka sa číta prax: otvorený priečinok, ak leží v praxi, inak prvý priečinok praxe;
 * bez praxe otvorený priečinok. Nesúvisiaci otvorený projekt tak neskryje Prípady klientov praxe.
 */
export function clientNavAnchor<W extends Workspace>(workspaces: readonly W[], practiceRoot: string | null | undefined, fallback: W | null): W | null {
  if (!practiceRoot) return fallback;
  const root = comparable(practiceRoot);
  const inPractice = (w: Workspace) => isLocal(w) && within(root, comparable(w.path));
  if (fallback && inPractice(fallback)) return fallback;
  return workspaces.find(inPractice) ?? fallback;
}

/** Register lehôt len pre veci klienta (`owns` podľa priečinka veci); súčty sa počítajú znova ako `buildOverview`. */
export function clientDeadlines(data: OkfReadResult, scope: OkfScope, owns: (matterFolder: string) => boolean, todayIso: string): OkfReadResult {
  const matters = data.matters.filter((m) => {
    const folder = overviewFolder(scope, m.path);
    return folder !== null && owns(folder);
  });
  const own = new Set(matters.map((m) => m.path));
  const upcomingDeadlines = data.upcomingDeadlines.filter((d) => own.has(d.matter.path));
  const overdue = data.overdue.filter((d) => own.has(d.matter.path));
  const week = addDays(todayIso, 7);
  return {
    ...data,
    matters,
    upcomingDeadlines,
    overdue,
    totals: {
      ...data.totals,
      matters: matters.length,
      deadlinesWithin7Days: new Set(upcomingDeadlines.filter((d) => !d.invalid && d.date <= week).map(deadlineKey)).size,
      overdue: new Set(overdue.map(deadlineKey)).size,
      openTasks: matters.reduce((sum, m) => sum + m.openTasks.length, 0),
    },
  };
}
