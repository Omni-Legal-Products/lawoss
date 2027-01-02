/** @jsxImportSource react */
// Audit 1. 1. 2027: stav, ktorý obrazovka potichu skryla (L009-01, L011-16, L011-17, L014-31).
import { afterAll, afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";

const window = new Window();
const previous = new Map(["window", "document", "navigator", "HTMLElement", "Element", "Node", "HTMLButtonElement", "HTMLInputElement", "HTMLAnchorElement", "Event", "IS_REACT_ACT_ENVIRONMENT"]
  .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const));
for (const key of previous.keys()) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : Reflect.get(window, key) });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { ClientsView } = await import("../src/lawoss/lite/pages/clients-page");
const { RealOverview } = await import("../src/lawoss/domains/prehlad/prehlad-page");
const { MatterCockpit } = await import("../src/lawoss/domains/spis/spis-page");
const { useGlobalRemove } = await import("../src/lawoss/domains/marketplace/updates-panel");
const { lawossMarketplaceMethods } = await import("../src/lawoss/domains/marketplace/marketplace-api");
const { buildOverview } = await import("../../../lawoss/okf/read");
const { buildCockpit } = await import("../../../lawoss/okf/cockpit");
const { parseRecord } = await import("../../../lawoss/okf-pamat/src/record");

const TODAY = "2026-11-01";
const roots: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of roots.splice(0)) await close(); });
afterAll(() => { for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key); });

async function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(async () => { await act(async () => root.unmount()); container.remove(); });
  return { container, render: (node: React.ReactNode) => act(async () => root.render(<MemoryRouter>{node}</MemoryRouter>)), text: () => container.textContent ?? "" };
}

function input(deadlines: readonly string[]) {
  const record = parseRecord(`---\nokf: 0.2\nid: "L-1"\ntype: "task"\ntitle: "Vyjadrenie"\ndescription: "SYN"\nlayer: "L2"\njurisdiction: "sk"\nstatus: "active"\ncreated: "${TODAY}"\nupdated: "${TODAY}"\ndeadlines: ${JSON.stringify(deadlines)}\n---\n\n## Truth\n\nSYN.\n\n## History\n\n- ${TODAY} - Vznik.\n`);
  return { path: "Klienti/C001/Spisy/M001", cardPath: "Klienti/C001/Spisy/M001/matter.md", cardFrontmatter: { title: "SYN vec" }, records: [record], recordFiles: { "L-1": "Klienti/C001/Spisy/M001/memory/L-1.md" } };
}

test("prehľad ukáže lehotu s neplatným dátumom na overenie", async () => {
  const view = await mount(), inputs = [input(["31. 12. 2026"])];
  await view.render(<RealOverview data={{ ...buildOverview(inputs, TODAY), inputs, problems: [], truncated: false }} />);
  expect(view.text()).toContain("31. 12. 2026");
});

test("neplatný dátum nepokazí pás lehôt a ostane v zozname", async () => {
  const view = await mount();
  const inputs = [input(["2026-11-20 Odvolanie", "2026-13-01", "31. 2. 2027"])];
  const cockpit = buildCockpit({ ...buildOverview(inputs, TODAY), inputs, problems: [] }, inputs[0]!.path, TODAY);
  if (!cockpit) throw new Error("Fixture cockpit missing");
  await view.render(<MatterCockpit cockpit={cockpit} now={TODAY} raw={{}} />);
  const strip = view.container.querySelector(".lw-strip")!;
  expect(strip.innerHTML).not.toContain("NaN");
  expect(strip.querySelectorAll("circle")).toHaveLength(1);
  expect(view.text()).toContain("2026-13-01");
  expect(view.text()).toContain("31. 2. 2027");
});

test("hľadanie klienta neostane zapnuté, keď pole hľadania nevidno", async () => {
  const view = await mount();
  const groups = ["Novák", "Alfa"].map((client) => ({ key: `client:${client}`, client, matters: [] }));
  await view.render(<ClientsView locale="sk" groups={groups} />);
  const search = view.container.querySelector<HTMLInputElement>("[data-lawoss-clients-search]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(search), "value")!.set!.call(search, "Novák");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(view.container.querySelectorAll(".lw-clients-card")).toHaveLength(1);
  await view.render(<ClientsView locale="sk" groups={groups} focus="client:Alfa" />);
  expect(view.container.querySelector("[data-lawoss-clients-search]")).toBeNull();
  expect(view.container.querySelector(".lw-clients-card")?.textContent).toContain("Alfa");
});

test("odinštalovanie povie, kam sa odložila upravená kópia, aj po rozhodnutí o súboroch", async () => {
  const change = { path: ".opencode/skills/a/SKILL.md", title: "a", state: "modified" };
  let calls = 0;
  const api = lawossMarketplaceMethods(async <T,>(): Promise<T> => (calls++ === 0
    ? { status: "needs_decision", changes: [change] } : { status: "removed", backups: ["lawoss-zalohy/a/SKILL.md"] }) as T);
  let removal: ReturnType<typeof useGlobalRemove> | undefined;
  function Probe() { removal = useGlobalRemove(api, async () => {}); return null; }
  const view = await mount(), shown: string[][] = [];
  await view.render(<Probe />);
  await act(async () => { expect(await removal!.remove("a", "A", (files) => shown.push(files))).toEqual([]); });
  await act(async () => { await removal!.queue.pending[0]!.retry({ [change.path]: "backup" }); });
  expect(shown).toEqual([["lawoss-zalohy/a/SKILL.md"]]);
});
