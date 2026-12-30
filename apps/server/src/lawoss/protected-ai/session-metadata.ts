// Concurrent snapshot, sandbox and SDK lookups can otherwise occupy every
// VM credit before the queued prompt arrives. Share only a live read, never
// an idle decision, a body stream, or a previous turn's session record.
type Reply = () => Response;
type Pending = {
  revision: number;
  accept: string;
  controller: AbortController;
  result: Promise<Reply>;
  readers: number;
  admitted: number;
};
export type MetadataOwner = {
  activityRevision: number;
  tools: Set<Promise<unknown>>;
  pendingMetadata?: Pending;
};

export async function readSessionMetadata(
  owner: MetadataOwner, accept: string, signal: AbortSignal, read: (signal: AbortSignal) => Promise<Reply>,
): Promise<Response> {
  signal.throwIfAborted();
  let pending = owner.pendingMetadata;
  if (!pending || pending.revision !== owner.activityRevision || pending.accept !== accept || pending.controller.signal.aborted) {
    const controller = new AbortController();
    const result = read(controller.signal);
    pending = { revision: owner.activityRevision, accept, controller, result, readers: 0, admitted: 0 };
    owner.pendingMetadata = pending;
    // Keep teardown/eviction behind the actual body read even if every
    // renderer cancels before the guest acknowledges cancellation.
    owner.tools.add(result);
    const release = () => {
      owner.tools.delete(result);
      if (owner.pendingMetadata?.result === result) delete owner.pendingMetadata;
    };
    void result.then(release, release);
  }
  // Promise reactions cannot detach from a stalled producer. Count all
  // admissions, including departed callers, and retain normal VM limits
  // for overflow instead of building another wait queue.
  if (pending.admitted >= 12) return (await read(signal))();
  pending.admitted++;
  pending.readers++;
  const cancelled = Promise.withResolvers<never>();
  const onAbort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    signal.throwIfAborted();
    const reply = await Promise.race([pending.result, cancelled.promise]);
    signal.throwIfAborted();
    return reply();
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (--pending.readers === 0 && signal.aborted) pending.controller.abort(signal.reason);
  }
}
