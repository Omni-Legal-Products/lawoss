// LAWOSS: „Obsah spisu“ po zápise asistenta (alfa 47) a skok na stranu v už otvorenom PDF. Syntetické údaje.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { FolderIntake } from "@legalwork/types/folder-intake";
import type { LegalworkServerClient } from "../src/app/lib/legalwork-server";
import type { ArtifactPanelProps } from "../src/react-app/domains/session/artifacts/artifact-panel";

const happy = new Window({ url: "http://localhost/" });
const names = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "IS_REACT_ACT_ENVIRONMENT"];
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
const { QueryClient, QueryClientProvider, useQuery } = await import("@tanstack/react-query");
const { CaseContentsPanel } = await import("../src/lawoss/lite/case-contents");
const { revalidateOkfAfterAgentTurn, revalidateOkfOnFocus, useOkfRevalidateOnMissingFolder } = await import("../src/lawoss/okf/overview-refresh");
const { createDocumentRuntime } = await import("../src/react-app/domains/session/artifacts/document-runtime-store");
restoreGlobals();

beforeAll(installGlobals);
afterAll(async () => { await happy.happyDOM.close(); restoreGlobals(); });

test("súbor, ktorý zapísal asistent, sa v Obsahu spisu ukáže bez kliknutia; návrat do okna priečinok nečíta", async () => {
  const folder = "Spisy/M001", files = ["2026-01-10 zmluva.pdf"], actions: string[] = [];
  // Skutočný klient má desiatky metód; panel volá len túto.
  const client = { baseUrl: "http://synthetic", clientFolderIntake: async (_workspace: string, { action }: { action: string }) => {
    actions.push(action);
    return { state: "ready", run: String(actions.length), files: files.length, sources: files.map((name) => ({ path: `${folder}/${name}`, state: "indexed", modified: 0 })) } as unknown as FolderIntake;
  } } as unknown as LegalworkServerClient;
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const shown = () => [...host.querySelectorAll("[data-lawoss-document]")].map((row) => row.getAttribute("data-lawoss-document"));
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  try {
    await act(async () => { root.render(<QueryClientProvider client={queries}>
      <CaseContentsPanel client={client} workspaceId="w" root="/k" folder={folder} records={[]} revision={null} locale="sk" onOpen={() => {}} />
    </QueryClientProvider>); });
    await settle();
    expect(shown()).toEqual([`${folder}/2026-01-10 zmluva.pdf`]);
    files.push("2026-01-12 dodatok.docx");
    await act(async () => { revalidateOkfOnFocus(queries, 1_000_000); });
    await settle();
    expect(actions).toEqual(["refresh"]);
    await act(async () => { revalidateOkfAfterAgentTurn(queries, "ses"); });
    await settle();
    // `refresh`: server prejde priečinok znova, nestačí mu posledný výsledok.
    expect(actions).toEqual(["refresh", "refresh"]);
    expect(shown()).toEqual([`${folder}/2026-01-10 zmluva.pdf`, `${folder}/2026-01-12 dodatok.docx`]);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    queries.clear();
  }
});

test("keď priečinok otvoreného klienta zmizne, prehľad sa prečíta hneď a len raz", async () => {
  let reads = 0;
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Page = ({ missing }: { missing: boolean }) => {
    useOkfRevalidateOnMissingFolder(missing, "w");
    useQuery({ queryKey: ["okf-overview", "synthetic"], queryFn: async () => ++reads, staleTime: Infinity });
    return null;
  };
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = async (missing: boolean) => {
    await act(async () => { root.render(<QueryClientProvider client={queries}><Page missing={missing} /></QueryClientProvider>); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    return reads;
  };
  try {
    expect([await show(false), await show(false), await show(true), await show(true), await show(false)]).toEqual([1, 1, 2, 2, 2]);
  } finally {
    await act(async () => { root.unmount(); });
    queries.clear();
  }
});

test("odkaz na stranu zmení stranu aj v už otvorenom PDF a dokument pritom ostáva", () => {
  const runtime = createDocumentRuntime(() => ({ className: "" }) as unknown as HTMLDivElement);
  const props = (sourcePage?: number, sourcePageAt?: number): ArtifactPanelProps => ({ client: null, workspaceId: "w", workspaceRoot: "/k", sessionId: "workspace:w", onClose: () => {},
    tab: { id: "file:spisy/m001/x.pdf", type: "artifact", label: "x.pdf", preview: "pdf", value: "Spisy/M001/x.pdf", sourcePage, sourcePageAt } });
  const entry = runtime.ensure(props());
  expect(entry.props.tab.sourcePage).toBeUndefined();
  const before = runtime.version();
  expect(runtime.ensure(props(4))).toBe(entry);
  expect(entry.props.tab.sourcePage).toBe(4);
  expect(runtime.version()).toBeGreaterThan(before);
  // Otvorenie bez strany nechá čitateľa tam, kde je; opakovaný odkaz na tú istú stranu nič neprekresľuje.
  const jumped = runtime.version();
  runtime.ensure(props());
  runtime.ensure(props(4));
  expect(entry.props.tab.sourcePage).toBe(4);
  expect(runtime.version()).toBe(jumped);
  runtime.ensure(props(2));
  expect(entry.props.tab.sourcePage).toBe(2);
  // Test alfy 50: po ručnom posune má nové kliknutie na ten istý odkaz znova skočiť, staršia karta nie.
  runtime.ensure(props(2, 200));
  expect(entry.props.tab.sourcePageAt).toBe(200);
  const clicked = runtime.version();
  runtime.ensure(props(2, 100));
  runtime.ensure(props(2));
  expect(runtime.version()).toBe(clicked);
});
