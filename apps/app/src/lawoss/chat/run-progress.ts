/**
 * LAWOSS (24. 12. 2026): model alebo spojenie môže prestať posielať dáta uprostred kroku. Engine čaká na ďalší
 * kúsok 15 minút a appka dovtedy ukazuje „Premýšľam…“, akoby sa pracovalo. Tu sa z udalostí enginu eviduje len
 * čas poslednej udalosti behu a to, či práve pracuje nástroj; upozornenie kreslí `stalled-run.tsx`.
 *
 * Keď model píše vstup nástroja (napríklad celý dokument), engine 2.1.4 pošle len začiatok a koniec, priebeh nie.
 * Dokument na 900 slov trvá aj 100 sekúnd, preto sa tu na ticho čaká dlhšie a text upozornenia je iný.
 */
export const RUN_SILENT_AFTER_MS = 60_000;
export const INPUT_SILENT_AFTER_MS = 5 * 60_000;

type RunProgress = { lastAt: number; working: Set<string>; writing: Set<string> };
const runs = new Map<string, RunProgress>();
const runKey = (workspaceId: string, sessionId: string) => `${workspaceId}:${sessionId}`;

/** Udalosť enginu k behu. Bežiaci nástroj ani zhutňovanie histórie nie sú ticho modelu, trvajú aj minúty. */
export function noteRunEvent(workspaceId: string, sessionId: string, type: string, callId?: string, now = Date.now()) {
  const key = runKey(workspaceId, sessionId);
  if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(type) || type === "session.deleted") { runs.delete(key); return; }
  if (!/^session\.(execution|step|text|reasoning|tool|compaction|retry)\./.test(type)) return;
  const run = runs.get(key) ?? { lastAt: now, working: new Set<string>(), writing: new Set<string>() };
  run.lastAt = now;
  if (type === "session.execution.started") { run.working.clear(); run.writing.clear(); }
  if (type === "session.tool.input.started" && callId) run.writing.add(callId);
  else if (type.startsWith("session.tool.") && type !== "session.tool.input.delta" && callId) run.writing.delete(callId);
  if (type === "session.tool.called" && callId) run.working.add(callId);
  if ((type === "session.tool.success" || type === "session.tool.failed") && callId) run.working.delete(callId);
  if (type === "session.compaction.started") run.working.add("compaction");
  if (type === "session.compaction.ended" || type === "session.compaction.failed") run.working.delete("compaction");
  runs.set(key, run);
}

/**
 * Čaká beh na model bez jedinej udalosti aspoň minútu (`model`), alebo aspoň päť minút píše vstup nástroja (`input`)?
 * Beh, ktorého udalosti okno nevidelo, sa neposudzuje.
 */
export function runSilence(workspaceId: string, sessionId: string, now = Date.now()): "model" | "input" | null {
  const run = runs.get(runKey(workspaceId, sessionId));
  if (!run || run.working.size) return null;
  if (run.writing.size) return now - run.lastAt >= INPUT_SILENT_AFTER_MS ? "input" : null;
  return now - run.lastAt >= RUN_SILENT_AFTER_MS ? "model" : null;
}
