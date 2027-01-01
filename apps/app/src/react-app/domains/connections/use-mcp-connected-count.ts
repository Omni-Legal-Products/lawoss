import { useEffect, useState } from "react";

import { pollMcpStatuses, readMcpStatuses } from "./native-mcp";
import type { Client } from "../../../app/types";
import { startRequestPolling } from "@/app/lib/request-poller";
import { mcpRefreshInterval, publishMcpStatuses } from "@/lawoss/lite/mcp-status-store"; // 🟡 LAWOSS: zoznam nástrojov v stavovom riadku

const REFRESH_INTERVAL_MS = 60_000;

/**
 * Live count of connected MCP servers for the active workspace, polled from
 * OpenCode's native MCP catalog. Used by the session status bar so it reflects real
 * connectivity instead of a hardcoded value.
 */
export function useMcpConnectedCount(client: Client | null, directory: string): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!client || !directory.trim()) {
      setCount(0);
      publishMcpStatuses(null); // 🟡 LAWOSS
      return;
    }

    let cancelled = false;
    const interval = mcpRefreshInterval(REFRESH_INTERVAL_MS); // 🟡 LAWOSS: kým sa nástroje spúšťajú, číta častejšie
    let first = true;
    const refresh = async (signal: AbortSignal) => {
      try {
        const read = first ? readMcpStatuses : pollMcpStatuses;
        first = false;
        const status = await read(client, directory, signal);
        if (cancelled) return;
        publishMcpStatuses(status); interval.seen(status); // 🟡 LAWOSS
        const values = Object.values(status);
        setCount(values.filter((entry) => entry.status === "connected").length);
      } catch (error) {
        if (!cancelled) { setCount(0); publishMcpStatuses(null); } // 🟡 LAWOSS: neznámy stav, nie „pripravené“
        throw error;
      }
    };

    const poller = startRequestPolling(refresh, { intervalMs: interval.next }); // 🟡 LAWOSS
    return () => {
      cancelled = true;
      poller.stop();
      publishMcpStatuses(null); // 🟡 LAWOSS: mapa iného priečinka nepatrí novému
    };
  }, [client, directory]);

  return count;
}
