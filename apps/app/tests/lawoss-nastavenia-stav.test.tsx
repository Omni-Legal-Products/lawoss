/** @jsxImportSource react */
// Audit 1. 1. 2027: zlyhané načítanie nesmie prepísať uložené (L025-29, L026-36), viditeľné chyby a menej čítaní.
import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import { createLegalworkServerClient } from "../src/app/lib/legalwork-server";
import { dispositionFilename } from "../src/lawoss/shell/disposition-filename";
import { parseTokenCount } from "../src/lawoss/domains/ai/token-count";

const window = new Window({ url: "http://localhost/" });
Object.assign(window, { __LEGALWORK_ELECTRON__: {} });
const previous = new Map(["window", "document", "navigator", "localStorage", "HTMLElement", "Element", "Node", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "Event", "CustomEvent", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "IS_REACT_ACT_ENVIRONMENT"]
  .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const));
for (const key of previous.keys()) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : (key.endsWith("AnimationFrame") || key === "getComputedStyle") ? Reflect.get(window, key).bind(window) : Reflect.get(window, key) });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { HashRouter, Route, Routes, useNavigate } = await import("react-router-dom");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { toast } = await import("../src/components/ui/sonner");
const { LocalProvider } = await import("../src/react-app/kernel/local-provider");
const { PersonalisationView } = await import("../src/react-app/domains/settings/pages/personalisation-view");
const { AuthorizedFoldersPanel } = await import("../src/react-app/domains/settings/panels/authorized-folders-panel");
const { notifyAlert } = await import("../src/react-app/shell/notifications");
const { BootStateProvider } = await import("../src/react-app/shell/boot-state");
const { useWorkspaceRouteState } = await import("../src/react-app/shell/use-workspace-route-state");

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); window.localStorage.clear(); });
afterAll(() => { for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key); });

/** Server, ktorý odpovedá podľa `METÓDA cesta`; neznáma cesta vráti 500. */
function server(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input)), call = `${init?.method ?? "GET"} ${url.pathname}`;
    calls.push(call);
    return call in routes ? Response.json(routes[call]) : Response.json({ code: "internal_error", message: "Načítanie zlyhalo" }, { status: 500 });
  };
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(respond, { preconnect: fetch.preconnect }));
  const quiet = [spyOn(console, "warn"), spyOn(console, "error")].map((spy) => spy.mockImplementation(() => {}));
  closers.push(() => { fetchSpy.mockRestore(); for (const spy of quiet) spy.mockRestore(); });
  return calls;
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

async function mount(node: React.ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container), queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  closers.push(async () => { await act(async () => root.unmount()); container.remove(); queries.clear(); });
  await act(async () => root.render(<QueryClientProvider client={queries}><LocalProvider>{node}</LocalProvider></QueryClientProvider>));
  await settle();
  return container;
}
const client = () => createLegalworkServerClient({ baseUrl: "http://127.0.0.1:4321", token: "token", hostToken: "host" });

test("osobné pokyny sa dajú meniť až po načítaní", async () => {
  server({});
  const failed = await mount(<PersonalisationView client={client()} onSettingsApplied={() => {}} />);
  expect(failed.textContent).toContain("Načítanie zlyhalo");
  const textareas = () => [...failed.querySelectorAll("textarea")];
  expect(textareas().length).toBeGreaterThan(0);
  expect(textareas().every((area) => area.disabled)).toBe(true);
  expect(failed.querySelector<HTMLButtonElement>("[role=combobox]")?.disabled ?? failed.querySelector("[role=combobox]")?.getAttribute("aria-disabled") === "true").toBe(true);
});

test("načítané osobné pokyny ostávajú upraviteľné", async () => {
  server({ "GET /personalization": { settings: { customInstructions: "Píš stručne.", personality: "friendly" } } });
  const loaded = await mount(<PersonalisationView client={client()} onSettingsApplied={() => {}} />);
  const area = loaded.querySelector("textarea");
  expect(area?.value).toBe("Píš stručne.");
  expect(area?.disabled).toBe(false);
});

test("povolený priečinok sa dá pridať až po načítaní zoznamu", async () => {
  const panel = () => <AuthorizedFoldersPanel legalworkServerClient={client()} legalworkServerStatus="connected" legalworkServerCapabilities={{ config: { read: true, write: true } } as never}
    runtimeWorkspaceId="ws" selectedWorkspaceRoot="/Klienti/C001" activeWorkspaceType="local" onConfigUpdated={() => {}} />;
  const add = (container: HTMLElement) => [...container.querySelectorAll("button")].filter((button) => !button.getAttribute("aria-label"))[0]!;
  server({});
  const failed = await mount(panel());
  expect(failed.textContent).toContain("Načítanie zlyhalo");
  expect(add(failed).disabled).toBe(true);
  for (const close of closers.splice(0).reverse()) await close();
  server({ "GET /workspace/ws/authorized-folders": { workspaceRoot: "/Klienti/C001", folders: ["/Zdieľané"], hiddenCount: 0 } });
  const loaded = await mount(panel());
  expect(loaded.textContent).toContain("Zdieľané");
  expect(add(loaded).disabled).toBe(false);
});

test("dve upozornenia po sebe ostanú čitateľné obe", () => {
  const shown = spyOn(toast, "error").mockImplementation(mock(() => "id"));
  closers.push(() => shown.mockRestore());
  notifyAlert({ kind: "system", title: "Obnovenie zlyhalo", body: "a" });
  notifyAlert({ kind: "system", title: "Pripojenie zlyhalo", body: "b" });
  expect(shown.mock.calls.map(([title]) => title)).toEqual(["Obnovenie zlyhalo", "Pripojenie zlyhalo"]);
  expect(new Set(shown.mock.calls.map(([, options]) => options?.id)).size).toBe(2);
});

test("prepnutie chatu znova nečíta klientov, prepnutie klienta načíta jeho chaty", async () => {
  const workspace = (id: string) => ({ id, name: id, displayName: id, path: `/Klienti/${id}`, preset: "starter", workspaceType: "local" });
  const calls = server({ "GET /workspaces": { items: [workspace("a"), workspace("b")], activeId: "a" },
    "GET /workspace/a/sessions": { items: [{ id: "s1", directory: "/Klienti/a" }, { id: "s2", directory: "/Klienti/a" }] }, "GET /workspace/b/sessions": { items: [{ id: "s3", directory: "/Klienti/b" }] } });
  window.localStorage.setItem("legalwork.server.urlOverride", "http://127.0.0.1:4321");
  window.localStorage.setItem("legalwork.server.token", "token");
  window.location.hash = "#/workspace/a/session/s1";
  let go: ReturnType<typeof useNavigate> | undefined, state: ReturnType<typeof useWorkspaceRouteState> | undefined;
  function Probe() { go = useNavigate(); state = useWorkspaceRouteState({ onServerSettingsChanged: () => {}, onHostInfo: () => {} }); return null; }
  Reflect.deleteProperty(window, "__LEGALWORK_ELECTRON__");
  closers.push(() => { Object.assign(window, { __LEGALWORK_ELECTRON__: {} }); });
  await mount(<BootStateProvider><HashRouter><Routes><Route path="/workspace/:workspaceId/session/:sessionId" element={<Probe />} /></Routes></HashRouter></BootStateProvider>);
  await settle();
  expect(state?.selectedWorkspaceId).toBe("a");
  const count = (path: string) => calls.filter((call) => call === `GET ${path}`).length;
  const before = calls.length;
  await act(async () => go!("/workspace/a/session/s2"));
  await settle();
  expect(calls.length).toBe(before);
  await act(async () => go!("/workspace/b/session/s3"));
  await settle();
  expect(state?.selectedWorkspaceId).toBe("b");
  expect(count("/workspaces")).toBe(1);
  expect(count("/workspace/b/sessions")).toBe(1);
});

test("počet tokenov s medzerou, bodkou alebo „k“ sa neskráti", () => {
  for (const value of ["128000", "128 000", "128\u00a0000", "128.000", "128,000", "128k", "128K"]) expect(parseTokenCount(value)).toBe(128_000);
  expect(parseTokenCount("1M")).toBe(1_000_000);
  expect(parseTokenCount("1,5k")).toBe(1_500);
  expect(parseTokenCount("1.048.576")).toBe(1_048_576);
  for (const value of ["", " ", "abc", "0", "-5", "128 tis", "12.8", "1.2.3"]) expect(parseTokenCount(value)).toBeNull();
});

test("názov stiahnutého súboru s percentom a diakritikou", () => {
  expect(dispositionFilename(`attachment; filename="Zlava 50% zmluva.pdf"; filename*=UTF-8''Z%C4%BEava%2050%25%20zmluva.pdf`)).toBe("Zľava 50% zmluva.pdf");
  expect(dispositionFilename(`attachment; filename="50% zmluva.pdf"`)).toBe("50% zmluva.pdf");
  expect(dispositionFilename(`attachment; filename=a.pdf; filename*=UTF-8''%ZZ`)).toBe("a.pdf");
  expect(dispositionFilename("inline")).toBeNull();
});
