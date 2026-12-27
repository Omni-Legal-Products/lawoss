/**
 * Posledná mapa stavov MCP vybraného priečinka, ako ju už číta stavový riadok appky (`useMcpConnectedCount`,
 * raz za minútu, počas spúšťania po 2 s). Zoznam nástrojov v stavovom riadku ju len zobrazí: žiadne ďalšie čítanie
 * MCP, ktoré by engine prebudilo (rozpočet RAM, `engine-mcp-budget.ts`).
 */
import { useSyncExternalStore } from "react";
import type { McpStatusMap } from "@/app/types";

let current: McpStatusMap | null = null;
const listeners = new Set<() => void>();

/** `null`: priečinok nie je vybraný alebo čítanie zlyhalo (stav registrov je neznámy). */
export function publishMcpStatuses(next: McpStatusMap | null): void {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function useMcpStatuses(): McpStatusMap | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

const STARTING_MS = 2_000;
/** Zaseknutý nástroj neostane v rýchlom čítaní: po 15 pokusoch za sebou (asi 30 s) znova raz za minútu. */
const MAX_STARTING_READS = 15;

/**
 * Kedy čítať stav nabudúce. Po otvorení klienta sú nástroje pripojené do pár sekúnd, no čítanie raz za minútu
 * ukazovalo „spúšťa sa“ ešte minútu (test alfy 27. 12. 2026). Priečinok už beží, ďalšie čítanie nič nové nespustí.
 */
export function mcpRefreshInterval(settledMs: number) {
  let starting = false, reads = 0;
  return {
    seen(statuses: McpStatusMap) {
      starting = Object.values(statuses).some((entry) => entry.status === "pending");
      if (!starting) reads = 0;
    },
    next: () => starting && reads++ < MAX_STARTING_READS ? STARTING_MS : settledMs,
  };
}
