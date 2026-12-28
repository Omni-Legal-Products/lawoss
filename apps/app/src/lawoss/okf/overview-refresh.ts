/**
 * LAWOSS #460: kedy sa prehľad OKF číta znova. Každé čítanie prejde strom všetkých klientov praxe (pri 24 klientoch
 * ~400 výpisov priečinkov), preto sa pri nečinnosti nečíta každých 15 s, ale:
 *
 * - po zápise agenta v chate: nástroj, ktorý mení súbory (najviac raz za `OKF_AGENT_WRITE_MIN_INTERVAL_MS`, rozbehnuté
 *   čítanie sa nepreruší), a hneď na konci ťahu, ktorý použil nástroj (`session-sync.ts` pre chaty zobrazeného klienta,
 *   `session-route.tsx` pre chat ktoréhokoľvek klienta, ktorý prestal bežať a appka jeho koniec nevidela),
 * - pri návrate do okna (`focus`, najviac raz za `OKF_FOCUS_REVALIDATE_MS`) a pri zobrazení okna (react-query
 *   `refetchOnWindowFocus` počúva len `visibilitychange`),
 * - pri otvorení stránky, ktorá prehľad používa (react-query `refetchOnMount`), a po zmene nastavení servera,
 * - keď appka zistí, že priečinok otvoreného klienta zmizol (karta „Nájsť presunutý priečinok“ je v prehľade),
 * - inak najviac raz za `OKF_IDLE_REFRESH_MS` (zmeny mimo appky, napr. Finder alebo synchronizácia disku).
 *
 * Obnova len označí dopyty `okf-overview` za neaktuálne (`invalidateQueries`); kľúč ani posledný prehľad (#418) sa
 * nemenia a číta sa len dopyt, ktorý niekto zobrazuje.
 */
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

/** Tichá obnova pri nečinnosti: zmeny mimo appky (Finder, synchronizácia disku). */
export const OKF_IDLE_REFRESH_MS = 5 * 60_000;
/** Strop pre veľkú kanceláriu, keď čítanie trvá dlho (desaťnásobok čítania). */
export const OKF_IDLE_REFRESH_MAX_MS = 15 * 60_000;
/** Zápisy agenta tesne po sebe (zápis pamäte, potom registra) vyvolajú jedno čítanie. */
export const OKF_AGENT_WRITE_SETTLE_MS = 1_500;
/** Počas ťahu s mnohými príkazmi najviac jedno čítanie praxe za tento čas; koniec ťahu číta hneď. */
export const OKF_AGENT_WRITE_MIN_INTERVAL_MS = 15_000;
/** Prepínanie okien tam a späť nečíta prax zakaždým. */
export const OKF_FOCUS_REVALIDATE_MS = 30_000;

/**
 * Nástroje chatu, ktoré môžu zmeniť súbory v praxi: nástroje LAWOSS so zápisom (kategórie `write`, `edit`, `command`
 * v `lawoss/chat/tool-labels.ts`), nový klient a zapisujúce nástroje enginu. Čítanie dokumentov a zdroje nie.
 */
const WRITING_TOOLS = new Set([
  "lawoss_files", "lawoss_memory_write", "lawoss_memory_write_many", "lawoss_memory_deadline", "lawoss_office_memory_write", "lawoss_documents_export", "lawoss_new_client", "lawoss_client_card_update", "legalwork_shell",
  "write", "edit", "multiedit", "patch", "apply_patch", "bash",
]);
export const writesPracticeFiles = (tool: string): boolean => WRITING_TOOLS.has(tool);

const OVERVIEW = { queryKey: ["okf-overview"] } as const;
/** Počítadlo obnov po práci agenta; len v pamäti, nikdy sa nenačítava zo servera. */
const AGENT_READS = { queryKey: ["okf-agent-reads"], queryFn: () => 0, enabled: false, initialData: 0, staleTime: Infinity } as const;
const pending = new WeakMap<QueryClient, ReturnType<typeof setTimeout>>();
const focusedAt = new WeakMap<QueryClient, number>();
const toolReadAt = new WeakMap<QueryClient, number>();

function revalidate(queries: QueryClient): void {
  const timer = pending.get(queries);
  if (timer !== undefined) clearTimeout(timer);
  pending.delete(queries);
  void queries.invalidateQueries(OVERVIEW);
}

const countAgentRead = (queries: QueryClient) => { queries.setQueryData<number>(AGENT_READS.queryKey, (count) => (count ?? 0) + 1); };

/**
 * Číslo, ktoré sa zmení pri každej obnove prehľadu po práci agenta (nie pri návrate do okna ani pri nečinnosti).
 * Časť stránky s vlastným zdrojom, ako „Obsah spisu“, podľa neho načíta súbory, ktoré agent práve zapísal.
 */
export const useOkfAgentReads = (): number => useQuery<number>(AGENT_READS).data ?? 0;

/**
 * Nástroj chatu skončil úspešne: po zapisujúcom nástroji sa prehľad o chvíľu prečíta. Naplánované čítanie sa
 * neodkladá, za `minIntervalMs` je najviac jedno a rozbehnuté čítanie sa nepreruší (`cancelRefetch: false`), takže
 * aj na pomalom disku dobehne; čo zmeškalo, prečíta koniec ťahu.
 */
export function revalidateOkfAfterAgentTool(queries: QueryClient, tool: string,
  options: { settleMs?: number; minIntervalMs?: number; now?: () => number } = {}): void {
  if (!writesPracticeFiles(tool) || pending.has(queries)) return;
  const now = options.now ?? Date.now, last = toolReadAt.get(queries);
  const wait = Math.max(options.settleMs ?? OKF_AGENT_WRITE_SETTLE_MS, last === undefined ? 0 : last + (options.minIntervalMs ?? OKF_AGENT_WRITE_MIN_INTERVAL_MS) - now());
  pending.set(queries, setTimeout(() => {
    pending.delete(queries);
    toolReadAt.set(queries, now());
    countAgentRead(queries);
    void queries.invalidateQueries(OVERVIEW, { cancelRefetch: false });
  }, wait));
}

/** Ťah, ktorého udalosti appka sleduje: videla jeho začiatok, použil nástroj, spracovala jeho koniec. */
type AgentTurn = { started: boolean; tools: boolean; ended: boolean };
const turns = new WeakMap<QueryClient, Map<string, AgentTurn>>();
const turnsOf = (queries: QueryClient): Map<string, AgentTurn> => {
  const known = turns.get(queries) ?? new Map<string, AgentTurn>();
  turns.set(queries, known);
  return known;
};

/** Udalosť enginu k ťahu: začiatok behu alebo spustený nástroj (akýkoľvek, súbory môže zmeniť aj príkaz či MCP). */
export function noteOkfTurnEvent(queries: QueryClient, sessionId: string, type: string): void {
  const known = turnsOf(queries);
  if (type === "session.deleted") known.delete(sessionId);
  else if (type === "session.execution.started") known.set(sessionId, { started: true, tools: false, ended: false });
  else if (type === "session.tool.called") known.set(sessionId, { started: known.get(sessionId)?.started ?? false, tools: true, ended: false });
}

/**
 * Ťah agenta skončil (aj zlyhaním alebo zastavením): súbory sa mohli zmeniť aj príkazom, prehľad sa prečíta hneď.
 * Čistá textová odpoveď nič nezapísala, preto sa po nej prax nečíta; platí len pre ťah videný od začiatku.
 */
export function revalidateOkfAfterAgentTurn(queries: QueryClient, sessionId: string): void {
  const known = turnsOf(queries), turn = known.get(sessionId);
  known.set(sessionId, { started: false, tools: false, ended: true });
  if (turn?.started && !turn.tools) return;
  countAgentRead(queries);
  revalidate(queries);
}

/** Skončené chaty zo zoznamu: prehľad sa prečíta, len ak koniec niektorého nespracovali jeho udalosti. */
export function revalidateOkfAfterFinishedChats(queries: QueryClient, finished: readonly string[]): void {
  const known = turnsOf(queries);
  const unseen = finished.filter(id => !known.get(id)?.ended);
  for (const id of finished) known.delete(id);
  if (!unseen.length) return;
  countAgentRead(queries);
  revalidate(queries);
}

/**
 * Chat ktoréhokoľvek klienta prestal bežať (zoznam chatov v trase, aj keď jeho klient nie je zobrazený a jeho udalosti
 * appka nesleduje): prehľad sa prečíta ako po konci ťahu. `active` sú id bežiacich chatov.
 */
export function useOkfRevalidateOnFinishedChats(active: readonly string[]): void {
  const queries = useQueryClient();
  const previous = useRef<readonly string[]>([]);
  useEffect(() => {
    const finished = chatsFinished(previous.current, active);
    if (finished.length) revalidateOkfAfterFinishedChats(queries, finished);
    previous.current = active;
  }, [active, queries]);
}

/**
 * Priečinok otvoreného klienta zmizol: prehľad sa prečíta hneď. Kartu „Nájsť presunutý priečinok“ ukazuje prehľad
 * a ten by o zmiznutí inak vedel až po prepnutí klienta alebo pri tichej obnove (test alfy 51, 27. 12. 2026).
 */
export function useOkfRevalidateOnMissingFolder(missing: boolean, workspaceId: string): void {
  const queries = useQueryClient();
  useEffect(() => { if (missing) revalidate(queries); }, [missing, workspaceId, queries]);
}

/** Chaty, ktoré predtým bežali a už nebežia. */
export function chatsFinished(before: readonly string[], now: readonly string[]): string[] {
  const running = new Set(now);
  return before.filter(id => !running.has(id));
}

/** Návrat do okna: prehľad sa prečíta, ak sa naposledy pri návrate nečítal pred menej než `minimumMs`. */
export function revalidateOkfOnFocus(queries: QueryClient, now = Date.now(), minimumMs = OKF_FOCUS_REVALIDATE_MS): boolean {
  const last = focusedAt.get(queries);
  if (last !== undefined && now - last < minimumMs) return false;
  focusedAt.set(queries, now);
  revalidate(queries);
  return true;
}

/** Jeden poslucháč `focus` okna na každé použitie prehľadu; obnovu obmedzuje spoločný čas posledného návratu. */
export function listenOkfFocus(queries: QueryClient): () => void {
  if (typeof window === "undefined") return () => {};
  const onFocus = () => { revalidateOkfOnFocus(queries); };
  window.addEventListener("focus", onFocus);
  return () => window.removeEventListener("focus", onFocus);
}

/** Pri nečinnosti `OKF_IDLE_REFRESH_MS`, alebo desaťnásobok posledného čítania, najviac `OKF_IDLE_REFRESH_MAX_MS`. */
export function okfIdleRefreshInterval(lastReadMs: number | undefined): number {
  return Math.min(OKF_IDLE_REFRESH_MAX_MS, Math.max(OKF_IDLE_REFRESH_MS, Math.round((lastReadMs ?? 0) * 10)));
}
