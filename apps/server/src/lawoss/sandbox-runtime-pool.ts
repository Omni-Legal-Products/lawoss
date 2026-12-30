type Slot<T> = {
  ready: Promise<T>;
  users: number;
};

/** Restricted and unrestricted VMs never share a transport. Keep the current
 * mode warm, but reclaim an unused peer before allocating a second guest. */
export class SandboxRuntimePool<T extends { close(): Promise<void> }> {
  private readonly slots = new Map<string, Slot<T>>();
  private readonly closing = new Map<string, Promise<void>>();

  acquire(scope: string, direct: boolean, start: (onClose: () => void, current: () => boolean) => Promise<T>) {
    const key = `${scope}:${direct}`;
    const other = `${scope}:${!direct}`;
    const peer = this.slots.get(other);
    if (peer && !peer.users) {
      this.slots.delete(other);
      // Two warm peers can retire in quick succession after concurrent use.
      // The last waiter may have cancelled while the guest was booting.
      const stop = peer.ready.then(runtime => runtime.close(), () => {});
      const closed = Promise.all([this.closing.get(scope), stop]).then(() => {});
      this.closing.set(scope, closed);
      const forget = () => { if (this.closing.get(scope) === closed) this.closing.delete(scope); };
      void closed.then(forget, forget);
    }
    let slot = this.slots.get(key);
    if (!slot) {
      // A caller switching back during close must also wait for process exit.
      const barrier = this.closing.get(scope);
      const current = (): boolean => this.slots.get(key) === created;
      const remove = () => { if (current()) this.slots.delete(key); };
      const created: Slot<T> = {
        users: 0,
        ready: Promise.resolve(barrier).then(() => {
          if (!current()) throw new Error("Sandbox retired before startup.");
          return start(remove, current);
        }),
      };
      this.slots.set(key, created);
      void created.ready.catch(remove);
      slot = created;
    }
    // Reserve synchronously. A resolved promise can have a waiter that has
    // not yet entered execute(), so the runtime's active count alone is unsafe.
    slot.users++;
    let released = false;
    return {
      ready: slot.ready,
      release() {
        if (released) return;
        released = true;
        slot.users--;
      },
    };
  }

  async waitForClosures(): Promise<void> {
    await Promise.all(this.closing.values());
  }

  drain(): Promise<T>[] {
    const pending = Array.from(this.slots.values(), (slot) => slot.ready);
    this.slots.clear();
    return pending;
  }
}
