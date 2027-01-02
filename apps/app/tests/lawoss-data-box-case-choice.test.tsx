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
const { MatterDataBoxPanel } = await import("../src/lawoss/domains/integrations/matter-data-box-panel");
const { localMatter } = await import("../src/lawoss/okf/read-model");
const { initialCaseKey } = await import("../src/lawoss/domains/integrations/data-box-case-search");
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

async function openMessage(ref: string, sender: string, options: {
  imported?: { workspaceId: string; matterPath: string; inputId: string };
  duplicateRef?: boolean;
} = {}) {
  const imported = options.imported ?? null;
  const envelope = message(ref, sender), local = { read: true, process: "nevyrizeno" };
  const posts: unknown[] = [];
  const client = {
    hasDataBoxHostAccess: true,
    searchContents: async () => ({ items: [] }),
    lawossDataBoxRequest: async (_method: string, path = "") => path.includes("koncepty") ? { drafts: [] }
      : { accounts: [{ id: "box1", label: "Kancelář", environment: "test", username: "u", ownDbId: "adv0001", ownName: null, passwordSavedAt: "2026-12-01", allowSend: true, credentialState: "ok" }], productionAvailable: false },
    lawossDataBoxMailbox: async (method: string, path: string, body?: unknown) => {
      if (method === "POST") { posts.push(body); return { inputId: "IN-001" }; }
      if (path.includes("/cache")) return { messages: [{ ...envelope, local, hasZfo: true, hasDelivery: false, imported }], total: 1, nextOffset: null, syncedAt: 1, openUntil: null, counts: { total: 1, unread: 0, openProcess: 1, unimported: imported ? 0 : 1 } };
      if (path.includes("/zpravy/9001")) return { envelope, files: [], unreadableFiles: [], delivery: null, signedSize: 1, local };
      return { openUntil: null };
    },
  };
  const scope = { anchor: workspaces[0], members: workspaces.map((workspace) => ({ workspace, prefix: workspace.name })) };
  const cases = options.duplicateRef ? matters.map((m) => ({ ...m, matterRef: ref, court: sender })) : matters;
  const nav = { scope, data: { clients: [], matters: cases, inputs: [], coverage: { status: "complete" } }, groups: [], connection: { client, workspaces } } as unknown as React.ComponentProps<typeof ClientNavTestProvider>["value"];
  const target = options.duplicateRef && nav.scope && nav.data
    ? localMatter(nav.scope, nav.data.matters[0], nav.data.matters)
    : null;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  unmount = async () => { await act(async () => root.unmount()); container.remove(); };
  await act(async () => {
    root.render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><ClientNavTestProvider value={nav}>
      <Mailbox client={client as unknown as React.ComponentProps<typeof Mailbox>["client"]} locale="cs" />
      {target && nav.scope && nav.connection && <MatterDataBoxPanel scope={nav.scope} connection={nav.connection} target={target} />}
    </ClientNavTestProvider></MemoryRouter></QueryClientProvider>);
  });
  // Čaká na skutočný stav, nie na pevný čas; pomalší beh (Windows) nesmie zmeniť výsledok.
  const until = async <T,>(read: () => T | null | undefined | false): Promise<T> => {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const value = read();
      if (value) return value;
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
    throw new Error("The expected state did not appear");
  };
  const button = (text: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.includes(text));
  const click = async (find: () => Element | null | undefined) => {
    const target = await until(find);
    await act(async () => { target.dispatchEvent(new happy.MouseEvent("click", { bubbles: true }) as unknown as Event); });
  };
  await click(() => document.querySelector('[data-lawoss-data-box-mail-row="9001"]'));
  await until(() => button("Uložit do případu"));
  return { button, click, until, posts };
}

test("without a match neither client nor case is preselected and nothing can be saved until the lawyer picks both", async () => {
  const { button, click, until, posts } = await openMessage("12 C 4/2026", "Krajský soud v Brně");
  expect(button("Uložit do:")).toBeUndefined();
  await click(() => button("Uložit do případu"));
  const panel = () => document.querySelector('[data-lawoss-data-box-case-action="save"]');
  const select = await until(() => panel()?.querySelector("select"));
  expect(select.value).toBe("");
  expect(button("Uložit jako nový vstup")).toBeUndefined();

  await act(async () => {
    select.value = "ws_1";
    select.dispatchEvent(new happy.Event("change", { bubbles: true }) as unknown as Event);
  });
  expect(panel()?.textContent).toContain("Nevybráno");
  expect(button("Uložit jako nový vstup")?.disabled).toBe(true);

  await click(() => document.querySelector("[data-lawoss-data-box-case-picker-toggle]"));
  await click(() => document.querySelector("[data-lawoss-data-box-case-results] button"));
  await until(() => button("Uložit jako nový vstup")?.disabled === false);
  await click(() => button("Uložit jako nový vstup"));
  await until(() => posts.length > 0);
  expect(posts).toEqual([{ workspaceId: "ws_1", spis: "2026-02", smer: "prijate" }]);
});

// Dialóg Base UI sa v spoločnom behu nevykreslí (moduly sa načítali bez DOM), preto sa tu overuje rozhodnutie pred ním.
test("forwarding or answering an unmatched message preselects no case and prepares nothing", async () => {
  const choice = (workspaceId: string, matterPath: string) => ({
    key: `${workspaceId}::${matterPath}`, workspaceId, matterPath, clientLabel: "", label: "", matterRef: null, isRoot: matterPath === "",
  });
  const choices = [choice("ws_0", "Lípa/2026-01"), choice("ws_0", ""), choice("ws_1", "Novák/2026-02")];
  expect(initialCaseKey(choices, undefined, "")).toBe("");
  expect(initialCaseKey(choices, undefined, "Novák/neznámy")).toBe("");
  expect(initialCaseKey(choices, undefined, "Novák/2026-02")).toBe("ws_1::Novák/2026-02");
  expect(initialCaseKey(choices, "ws_0", "")).toBe("ws_0::");
  expect(initialCaseKey(choices, "ws_retired", "Novák/2026-02")).toBe("");
  expect(initialCaseKey(choices, "ws_1", "Novák/2026-02")).toBe("ws_1::Novák/2026-02");
  expect(initialCaseKey([choice("ws_0", "Spisy/001"), choice("ws_1", "Spisy/001")], undefined, "Spisy/001")).toBe("");

  const { click, posts } = await openMessage("12 C 4/2026", "Krajský soud v Brně");
  await click(() => document.querySelector("[data-lawoss-data-box-forward]"));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(posts).toEqual([]);
});

test("an unavailable import never preselects another client with the same path or prepares forwarded files there", async () => {
  const { click, button, posts, until } = await openMessage("2 C 4/2026", "Okresní soud Praha-východ", {
    imported: { workspaceId: "ws_retired", matterPath: "Novák/2026-02", inputId: "IN-001" },
  });
  expect(button("Uložit do:")).toBeUndefined();
  await click(() => button("Uložit do případu"));
  const select = await until(() => document.querySelector<HTMLSelectElement>('[data-lawoss-data-box-case-action="save"] select'));
  expect(select.value).toBe("");
  expect(button("Uložit jako nový vstup")).toBeUndefined();
  await click(() => document.querySelector("[data-lawoss-data-box-forward]"));
  expect(posts).toEqual([]);
});

test("the open case panel and the mailbox both withhold one-click filing for duplicate references", async () => {
  const { click, button, posts, until } = await openMessage("2 C 4/2026", "Okresní soud Praha-východ", { duplicateRef: true });
  expect(button("Uložit do:")).toBeUndefined();
  const panel = () => document.querySelector("[data-lawoss-matter-data-box]");
  await click(() => panel()?.querySelector("button[aria-expanded]"));
  await until(() => panel()?.querySelector("li")?.textContent?.includes("Písemnost"));
  expect(panel()?.querySelector("button[aria-expanded]")?.textContent).toContain("(0)");
  expect(panel()?.querySelector("li button")).toBeNull();
  expect(posts).toEqual([]);
});

test("a full case number match offers one-click saving with its reason; the same mark at another court is only possible", async () => {
  const certain = await openMessage("2 C 4/2026-31", "Okresní soud Praha-východ");
  expect(certain.button("Uložit do: Náhrada škody")?.textContent).toContain("stejná spisová značka");
  await unmount();
  const possible = await openMessage("2 C 4/2026", "Okresní soud v Chebu");
  expect(possible.button("Uložit do:")).toBeUndefined();
  expect(document.querySelector("[data-lawoss-data-box-possible-matches]")?.textContent).toContain("Možná souvisí: Náhrada škody (stejná spisová značka, jiný soud");
});
