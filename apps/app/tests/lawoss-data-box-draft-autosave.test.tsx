import { afterAll, expect, jest, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import { parseDataBoxDraft } from "../src/lawoss/domains/integrations/data-box-drafts";

// Keep the real composer mounted without relying on the portal's animation clock.
const dialogPath = "../src/components/ui/dialog";
const dialog = { ...await import(dialogPath) };
const inline = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
mock.module(dialogPath, () => ({ ...dialog, Dialog: inline, DialogContent: inline, DialogHeader: inline, DialogDescription: inline, DialogTitle: inline }));
afterAll(() => { mock.module(dialogPath, () => dialog); });
const { DataBoxComposer } = await import("../src/lawoss/domains/integrations/data-box-composer");

async function exerciseComposer(run: (actions: {
  choose: (sender: string) => Promise<void>;
  advance: () => Promise<void>;
  complete: () => Promise<void>;
  close: () => Promise<void>;
  discard: () => Promise<void>;
  send: () => Promise<void>;
  writes: string[];
}) => Promise<void>) {
  const browser = new Window({ url: "http://localhost/" });
  const globals = { window: browser, document: browser.document, HTMLElement: browser.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.keys(globals).map(key => ({ key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key) }));
  const slow = Promise.withResolvers<void>();
  const writes: string[] = [];
  const accounts = ["first", "second"].map(id => ({
    id, label: id, environment: "test", username: "fixture", ownDbId: "test001", ownName: null,
    allowSend: true, credentialState: "ok", passwordSavedAt: "2026-01-01",
  }));
  const unused = async () => { throw new Error("Unexpected request"); };
  const client = {
    findDataBoxes: unused, downloadWorkspaceFile: unused, listWorkspaceDirectory: unused,
    sendDataBoxMessage: async () => ({ state: "sent", messageId: "123", record: { note: null, signedCopy: null, problem: null } }),
    async lawossDataBoxRequest(method: string, path = "", body?: unknown) {
      if (method === "GET") return path.startsWith("/koncepty") ? { drafts: [] } : { accounts };
      if (method === "DELETE") {
        writes.push("delete");
        return { deleted: true };
      }
      const draft = parseDataBoxDraft(body);
      if (!draft) throw new Error("Invalid draft");
      writes.push(draft.sender);
      if (writes.length === 1) await slow.promise;
      return { draft: { ...draft, updatedAt: Date.now() } };
    },
  };
  try {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    const root = createRoot(container);
    let open = true;
    const close = async () => {
      if (open) await act(async () => root.unmount());
      open = false;
    };
    jest.useFakeTimers();
    try {
      await act(async () => root.render(<DataBoxComposer startOpen client={client} workspaceId="ws_1" matterPath="case" matterTitle="Case"
        initial={{ subject: "Dopis", recipient: "test002", files: [{ path: "case/test.pdf", size: 12 }] }} revalidate={async () => {}} />));
      const select = container.querySelector("select");
      if (!select) throw new Error("Composer did not open");
      await run({
        choose: async sender => {
          await act(async () => {
            select.value = sender;
            select.dispatchEvent(new window.Event("change", { bubbles: true }));
          });
        },
        advance: async () => { await act(async () => { jest.advanceTimersByTime(400); }); },
        complete: async () => { await act(async () => { slow.resolve(); }); },
        discard: async () => { await act(async () => container.querySelector<HTMLButtonElement>("[data-lawoss-data-box-draft-bar] button")!.click()); },
        send: async () => { await act(async () => [...container.querySelectorAll("button")].at(-1)!.click()); },
        close,
        writes,
      });
    } finally {
      slow.resolve();
      await close();
    }
  } finally {
    jest.useRealTimers();
    await browser.happyDOM.close();
    for (const { key, descriptor } of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("closing the composer flushes an edit even if the previous save completed during its debounce", async () => {
  await exerciseComposer(async ({ choose, advance, complete, close, writes }) => {
    await choose("first");
    await advance();
    expect(writes).toEqual(["first"]);
    await choose("second");
    await complete();
    await close();
    expect(writes).toEqual(["first", "second"]);
  });
});

test("closing with an older save still running queues the latest edit exactly once", async () => {
  await exerciseComposer(async ({ choose, advance, complete, close, writes }) => {
    await choose("first");
    await advance();
    await choose("second");
    await advance();
    await close();
    expect(writes).toEqual(["first"]);
    await complete();
    expect(writes).toEqual(["first", "second"]);
  });
});

for (const action of ["discard", "send"] as const) {
  test(`${action} removes the draft after an outstanding autosave, without resurrecting it on close`, async () => {
    await exerciseComposer(async (composer) => {
      await composer.choose("first");
      await composer.advance();
      await composer.choose("second");
      await composer[action]();
      expect(composer.writes).toEqual(["first"]);
      await composer.complete();
      await composer.advance();
      await composer.close();
      expect(composer.writes).toEqual(["first", "delete"]);
    });
  });
}
