type Slot<T> = {
  ready: Promise<T>;
  users: number;
};

// A brokered engine may have a smaller memory ceiling than a general
// restricted command. Neither profile may use the direct network transport.
export type SandboxMode = "restricted" | "direct" | "protected";
const modes: SandboxMode[] = ["restricted", "direct", "protected"];

export class SandboxRuntimePool<T extends { close(): Promise<void> }> {
  private readonly slots = new Map<string, Slot<T>>();
  private readonly closing = new Map<string, Promise<void>>();

  acquire(scope: string, mode: SandboxMode, start: (onClose: () => void, current: () => boolean) => Promise<T>) {
    const key = `${scope}:${mode}`;
    let activePeers = 0;
    for (const candidate of modes) {
      if (candidate === mode) continue;
      const other = `${scope}:${candidate}`;
      const peer = this.slots.get(other);
      if (!peer) continue;
      if (peer.users) {
        activePeers++;
        continue;
      }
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
      // Keep the existing two-guest ceiling. Do not evict an active command,
      // borrow a NIC, or start a third VM when both other profiles are busy.
      if (activePeers >= 2) {
        return { ready: Promise.reject<T>(new Error("Both sandbox environments are in use.")), release() {} };
      }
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
