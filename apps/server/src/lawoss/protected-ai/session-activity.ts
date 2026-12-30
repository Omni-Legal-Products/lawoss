type Active = Record<string, unknown>;
export type PendingActivity = { revision: number; signal: AbortSignal; result: Promise<Active>; joined: boolean };
type LiveSession = {
  sessionId: string;
  activityRevision: number;
  busy?: boolean;
  pendingActivity?: PendingActivity;
  assertCurrent(): Promise<void>;
};

/** A workspace poll and the chat snapshot can overlap on one guest. Share
 * only an in-flight running result. Idle is authoritative for releasing
 * resources and must always come from the caller's own guest request. */
export async function readSessionActivity(entry: LiveSession, signal: AbortSignal, read: () => Promise<Active>): Promise<Active> {
  signal.throwIfAborted();
  await entry.assertCurrent();
  signal.throwIfAborted();
  const pending = entry.pendingActivity;
  if (entry.busy && pending && !pending.joined && !pending.signal.aborted && entry.activityRevision === pending.revision) {
    // At most one extra waiter, even if a guest stalls and readers disconnect.
    pending.joined = true;
    const cancelled = Promise.withResolvers<never>();
    const abort = () => cancelled.reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      const active = await Promise.race([pending.result, cancelled.promise]);
      signal.throwIfAborted();
      const status = active[entry.sessionId];
      if (!pending.signal.aborted && entry.busy && entry.activityRevision === pending.revision && status && typeof status === "object" &&
        "type" in status && (status.type === "running" || status.type === "busy")) return active;
    } catch (error) {
      signal.throwIfAborted();
      if (!pending.signal.aborted) throw error;
    } finally { signal.removeEventListener("abort", abort); }
    // The first reader left, the guest advanced, or the result was idle.
    await entry.assertCurrent();
    signal.throwIfAborted();
    return read();
  }
  if (!entry.busy) return read();
  const current = { revision: entry.activityRevision, signal, result: read(), joined: false };
  entry.pendingActivity = current;
  try { return await current.result; }
  finally { if (entry.pendingActivity === current) delete entry.pendingActivity; }
}
