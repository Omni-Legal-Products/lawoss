/**
 * LAWOSS #530: engine nečíta ani nesleduje konfiguráciu nadradených priečinkov klienta.
 *
 * OpenCode 2.1.4 (`packages/core/src/config/discovery.ts`) prechádza od priečinka lokácie všetky nadradené
 * priečinky až po koreň disku a z každého načíta a sleduje `.opencode` a `opencode.json(c)` (skilly, agenti,
 * pluginy, príkazy, MCP). Engine má vlastný domov, takže skutočný domov používateľa (napr. `~/.opencode`)
 * je preň obyčajný nadradený priečinok klienta. Derivát `2.1.4-legalwork.lawoss-project-stop.1`
 * (`docs/patches/opencode-2.1.4-lawoss-project-stop.patch`) pridal premennú `OPENCODE_CONFIG_PROJECT_STOP`:
 * JSON zoznam koreňov, prechod každej lokácie skončí na najdlhšom koreni, ktorý ju obsahuje (koreň sa ešte
 * prehľadá), a lokácia mimo všetkých koreňov sa prehľadá len sama.
 *
 * Korene sú všetky miestne pracovné priestory (klienti, domovský priestor appky, wiki), koreň praxe
 * a pracovný priečinok enginu. Prípad vo vnútri klienta tak stále dostane `.opencode` klienta a nový
 * klient založený v praxi po štarte enginu skončí najneskôr na koreni praxe. Korene sa počítajú pri
 * každom (re)štarte enginu (`createConfiguredManagedEngine`). Prax alebo klient mimo koreňov, s ktorými engine
 * beží (typicky prvé nastavenie), vyžiada jeho výmenu v nečinnosti (`createEngineProjectStopRefresh`); inak by
 * chat prípadu nevidel `.opencode` klienta (skilly, nastavenia), kým sa appka nereštartuje. Prechod je lexikálny, preto každý koreň
 * ide v pôvodnom zápise aj ako skutočná cesta.
 */
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { ServerConfig } from "../types.js";
import { canonicalPath } from "./linked-folders-rules.js";
import { officeRoot } from "./linked-folders.js";
import { practiceRootOf } from "./unadopted-clients.js";

/** Premenná derivátu: JSON pole absolútnych koreňov, na ktorých končí prechod konfigurácie projektu. */
export const ENGINE_PROJECT_STOP_ENV = "OPENCODE_CONFIG_PROJECT_STOP";

/** Pôvodný zápis, skutočná cesta a jej NFC tvar; neexistujúci priečinok ostane v pôvodnom zápise. */
async function spellings(path: string): Promise<string[]> {
  const real = await realpath(path).catch(() => null);
  return [path, ...(real ? [real] : []), await canonicalPath(path)];
}

/** Korene prechodu konfigurácie: miestne pracovné priestory, koreň praxe a pracovný priečinok enginu. */
export async function engineProjectStopRoots(config: ServerConfig, engineCwd?: string): Promise<string[]> {
  const office = await officeRoot(config);
  const roots = [
    ...config.workspaces.flatMap((workspace) => (workspace.path ? [workspace.path] : [])),
    ...(office ? [practiceRootOf(office)] : []),
    ...(engineCwd ? [engineCwd] : []),
  ].filter((root) => isAbsolute(root));
  return [...new Set((await Promise.all(roots.map(spellings))).flat())];
}

/** Premenná pre engine; ide do `env` každého spusteného enginu. Zapíše aj korene, s ktorými engine beží. */
export async function engineProjectStopEnv(config: ServerConfig, engineCwd?: string): Promise<Record<string, string>> {
  const roots = await engineProjectStopRoots(config, engineCwd);
  config.managedEngineProjectStops = roots;
  return { [ENGINE_PROJECT_STOP_ENV]: JSON.stringify(roots) };
}

const contains = (root: string, path: string) => {
  const suffix = relative(root, path);
  return suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`));
};

/** Má niektorý dnešný koreň cestu, ktorú korene bežiaceho enginu nepokrývajú? Odobratý klient engine nemení. */
export async function engineProjectStopsStale(config: ServerConfig): Promise<boolean> {
  const applied = config.managedEngineProjectStops;
  if (!applied) return false;
  const current = await engineProjectStopRoots(config);
  // Resolve every spelling on each check. Only unmatched paths need an ancestor search.
  const exact = new Set(applied);
  return current.some((path) => !exact.has(path) && !applied.some((root) => contains(root, path)));
}

export const PROJECT_STOP_SETTLE_MS = 300;
export const PROJECT_STOP_RETRY_MS = 1_000;

/**
 * Po zmene klientov vymení engine za nový s aktuálnymi koreňmi. `replace` vráti false, kým engine pracuje
 * (chat, prihlásenie, štart); pokus sa zopakuje. Jeden časovač, len kým sú korene neaktuálne (RAM 2 GB, #367).
 */
export function createEngineProjectStopRefresh(options: {
  stale: () => Promise<boolean>;
  replace: () => Promise<boolean>;
  settleMs?: number;
  retryMs?: number;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let again = false, closed = false;
  const schedule = (ms: number) => {
    if (closed) return;
    if (running) { again = true; return; }
    if (timer) return;
    timer = setTimeout(() => { timer = undefined; run(); }, ms);
    timer.unref?.();
  };
  const run = () => {
    let retry = false;
    running = (async () => { if (await options.stale() && !closed) retry = !await options.replace(); })()
      .catch((error) => {
        retry = true;
        console.warn(`[managed-engine] project roots refresh failed: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        running = undefined;
        if (retry || again) { again = false; schedule(options.retryMs ?? PROJECT_STOP_RETRY_MS); }
      });
  };
  return {
    request: () => schedule(options.settleMs ?? PROJECT_STOP_SETTLE_MS),
    async close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await running;
    },
  };
}
