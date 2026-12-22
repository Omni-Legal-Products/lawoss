// LAWOSS: výber případu v Poště DS (#767, #768). Syntetické údaje, bez ISDS.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";

const happy = new Window({ url: "http://localhost/" });
const names = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "IS_REACT_ACT_ENVIRONMENT"] as const;
const originals = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
function restoreGlobals() {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
}
function installGlobals() {
  for (const name of names) {
    const value: unknown = name === "IS_REACT_ACT_ENVIRONMENT" ? true : name === "window" ? happy : Reflect.get(happy, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: typeof value === "function" && !/^[A-Z]/.test(name) ? value.bind(happy) : value });
  }
}
installGlobals();
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ClientNavTestProvider } = await import("../src/lawoss/lite/client-nav");
const { Mailbox } = await import("../src/lawoss/domains/integrations/data-box-mail-page");
restoreGlobals();

beforeAll(installGlobals);
afterAll(async () => { await happy.happyDOM.close(); restoreGlobals(); });
let unmount = async () => {};
afterEach(async () => { await unmount(); unmount = async () => {}; });

const workspaces = ["Lípa", "Novák"].map((name, index) => ({ id: `ws_${index}`, path: `/k/${name}`, name, displayNameResolved: name, workspaceType: "local" }));
const counts = { records: 0, evidence: 0, subjects: 0 };
const matters = [
  { path: "Lípa/2026-01", title: "Vyklizení bytu", matterRef: "9 C 1/2026", deadlines: [], openTasks: [], counts },
  { path: "Novák/2026-02", title: "Náhrada škody", matterRef: "2 C 4/2026", court: "Okresní soud Praha-východ", deadlines: [], openTasks: [], counts },
];
const message = (senderRefNumber: string, senderName: string) => ({
  id: "9001", annotation: "Písemnost", senderName, senderBoxId: "soud001", senderAddress: null, senderType: 10, recipientName: "Advokát", recipientBoxId: "adv0001",
  recipientAddress: null, senderRefNumber, senderIdent: null, recipientRefNumber: null, recipientIdent: null, toHands: null, personalDelivery: false,
  allowSubstDelivery: true, legalTitle: null, deliveryTime: "2026-12-10T10:00:00.000+01:00", acceptanceTime: "2026-12-10T11:00:00.000+01:00", status: 6,
  statusText: null, messageType: "V", largeVolume: false, attachmentSizeKb: 1,
});

async function openMessage(ref: string, sender: string) {
  const envelope = message(ref, sender), local = { read: true, process: "nevyrizeno" };
  const posts: unknown[] = [];
  const client = {
    hasDataBoxHostAccess: true,
    searchContents: async () => ({ items: [] }),
    lawossDataBoxRequest: async (_method: string, path = "") => path.includes("koncepty") ? { drafts: [] }
      : { accounts: [{ id: "box1", label: "Kancelář", environment: "test", username: "u", ownDbId: "adv0001", ownName: null, passwordSavedAt: "2026-12-01", allowSend: true, credentialState: "ok" }], productionAvailable: false },
    lawossDataBoxMailbox: async (method: string, path: string, body?: unknown) => {
      if (method === "POST") { posts.push(body); return { inputId: "IN-001" }; }
      if (path.includes("/cache")) return { messages: [{ ...envelope, local, hasZfo: true, hasDelivery: false, imported: null }], total: 1, nextOffset: null, syncedAt: 1, openUntil: null, counts: { total: 1, unread: 0, openProcess: 1, unimported: 1 } };
      if (path.includes("/zpravy/9001")) return { envelope, files: [], unreadableFiles: [], delivery: null, signedSize: 1, local };
      return { openUntil: null };
    },
  };
  const scope = { anchor: workspaces[0], members: workspaces.map((workspace) => ({ workspace, prefix: workspace.name })) };
  const nav = { scope, data: { clients: [], matters, inputs: [] }, groups: [], connection: { client, workspaces } } as unknown as React.ComponentProps<typeof ClientNavTestProvider>["value"];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  unmount = async () => { await act(async () => root.unmount()); container.remove(); };
  await act(async () => {
    root.render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><ClientNavTestProvider value={nav}>
      <Mailbox client={client as unknown as React.ComponentProps<typeof Mailbox>["client"]} locale="cs" />
    </ClientNavTestProvider></MemoryRouter></QueryClientProvider>);
  });
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
  await settle();
  const button = (text: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.includes(text));
  const click = async (target: Element | null | undefined) => { if (!target) throw new Error("Missing control"); await act(async () => { target.dispatchEvent(new happy.MouseEvent("click", { bubbles: true }) as unknown as Event); }); await settle(); };
  await click(document.querySelector('[data-lawoss-data-box-mail-row="9001"]'));
  return { button, click, posts };
}

test("without a match neither client nor case is preselected and nothing can be saved until the lawyer picks both", async () => {
  const { button, click, posts } = await openMessage("12 C 4/2026", "Krajský soud v Brně");
  expect(button("Uložit do:")).toBeUndefined();
  await click(button("Uložit do případu"));
  const panel = () => document.querySelector('[data-lawoss-data-box-case-action="save"]');
  const select = panel()?.querySelector("select");
  expect(select?.value).toBe("");
  expect(button("Uložit jako nový vstup")).toBeUndefined();

  await act(async () => {
    if (!select) throw new Error("Missing client select");
    select.value = "ws_1";
    select.dispatchEvent(new happy.Event("change", { bubbles: true }) as unknown as Event);
  });
  expect(panel()?.textContent).toContain("Nevybráno");
  expect(button("Uložit jako nový vstup")?.disabled).toBe(true);

  await click(document.querySelector("[data-lawoss-data-box-case-picker-toggle]"));
  await click(document.querySelector("[data-lawoss-data-box-case-results] button"));
  expect(button("Uložit jako nový vstup")?.disabled).toBe(false);
  await click(button("Uložit jako nový vstup"));
  expect(posts).toEqual([{ workspaceId: "ws_1", spis: "2026-02", smer: "prijate" }]);
});

test("forwarding or answering an unmatched message asks for the case first and prepares nothing", async () => {
  const { click, posts } = await openMessage("12 C 4/2026", "Krajský soud v Brně");
  for (const control of ["[data-lawoss-data-box-forward]", "[data-lawoss-data-box-reply]", "[data-lawoss-data-box-new-message]"]) {
    await click(document.querySelector(control));
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Nevybráno");
    expect(posts).toEqual([]);
    await click([...(dialog?.querySelectorAll("button") ?? [])].find((item) => item.textContent === "Zavřít"));
  }
});

test("a full case number match offers one-click saving with its reason; the same mark at another court is only possible", async () => {
  const certain = await openMessage("2 C 4/2026-31", "Okresní soud Praha-východ");
  expect(certain.button("Uložit do: Náhrada škody")?.textContent).toContain("stejná spisová značka");
  await unmount();
  const possible = await openMessage("2 C 4/2026", "Okresní soud v Chebu");
  expect(possible.button("Uložit do:")).toBeUndefined();
  expect(document.querySelector("[data-lawoss-data-box-possible-matches]")?.textContent).toContain("Možná souvisí: Náhrada škody (stejná spisová značka, jiný soud");
});
