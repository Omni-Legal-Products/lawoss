/** @jsxImportSource react */
// Návrh č. 101: štítok režimu je poznámka advokáta. Bez voľby je vždy neurčený, aj pri miestnej adrese, a s adresou alebo prihlásením sa neprenáša.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";

const window = new Window();
const previous = new Map(["window", "document", "navigator", "localStorage", "HTMLElement", "Element", "Node", "HTMLButtonElement", "Event", "MouseEvent", "IS_REACT_ACT_ENVIRONMENT"]
  .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const));
for (const key of previous.keys()) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : Reflect.get(window, key) });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { currentLocale, setLocale } = await import("../src/i18n");
const { MODEL_REGIME_STORAGE_KEY, parseModelRegimes, regimeKey, setModelRegime } = await import("../src/lawoss/domains/ai/model-regime");
const { ModelRegimeBadgeView, ModelRegimeChoice } = await import("../src/lawoss/domains/ai/model-regime-badge");

const original = currentLocale();
let cleanup = async () => {};
beforeEach(() => { setLocale("sk"); localStorage.removeItem(MODEL_REGIME_STORAGE_KEY); });
afterEach(async () => { await cleanup(); cleanup = async () => {}; });
afterAll(() => { setLocale(original); for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key); });

const cloud = { id: "cloud", source: "api" }, local = { id: "doma", source: "config", endpointMark: "aaaaaaaaaaaa", localEndpoint: true };

async function mount(node: React.ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  cleanup = async () => { await act(async () => root.unmount()); container.remove(); };
  return container;
}

test("bez voľby je režim neurčený, aj pri adrese tohto počítača", async () => {
  const container = await mount(<><ModelRegimeBadgeView provider={cloud} name="Cloud" /><ModelRegimeBadgeView provider={local} name="Doma" /></>);
  expect([...container.querySelectorAll(".lw-regime")].map((item) => [item.getAttribute("data-regime"), item.textContent])).toEqual([["unset", "režim neurčený"], ["unset", "režim neurčený"]]);
});

test("voľba sa hneď ukáže na štítku a platí len pre toho istého poskytovateľa", async () => {
  const container = await mount(<><ModelRegimeBadgeView provider={cloud} name="Cloud" /><ModelRegimeBadgeView provider={local} name="Doma" /></>);
  await act(async () => setModelRegime(local, "own_device"));
  expect([...container.querySelectorAll(".lw-regime")].map((item) => item.textContent)).toEqual(["režim neurčený", "vlastné zariadenie"]);
  await act(async () => setModelRegime(local, null));
  expect(container.textContent).not.toContain("vlastné zariadenie");
});

test("iná adresa alebo iné prihlásenie režim nezdedí", () => {
  setModelRegime(local, "own_device");
  const notes = parseModelRegimes(localStorage.getItem(MODEL_REGIME_STORAGE_KEY));
  expect(notes[regimeKey(local)]?.regime).toBe("own_device");
  expect(notes[regimeKey({ ...local, endpointMark: "bbbbbbbbbbbb" })]).toBeUndefined();
  expect(notes[regimeKey({ ...local, source: "api" })]).toBeUndefined();
});

test("poškodený záznam sa neberie ako režim", () => {
  expect(parseModelRegimes("{")).toEqual({});
  expect(parseModelRegimes("[]")).toEqual({});
  expect(parseModelRegimes(JSON.stringify({ a: { regime: "allowed", setAt: "2026-12-31" }, b: { regime: "processor", setAt: "x" }, c: { regime: "processor", setAt: "2026-12-31T10:00:00.000Z" } }))).toEqual({ c: { regime: "processor", setAt: "2026-12-31T10:00:00.000Z" } });
});

test("výber povie podmienky, pri miestnej adrese upozorní a voľbu vie zrušiť", async () => {
  setModelRegime(local, "processor", new Date("2026-12-31T10:00:00Z"));
  const chosen: unknown[] = [];
  const container = await mount(<ModelRegimeChoice provider={local} name="Doma" onChoose={(regime) => chosen.push(regime)} />);
  expect(container.textContent).toContain("Adresa tohto počítača sama nezaručuje");
  expect(container.textContent).toContain("nič nepovoľuje ani neblokuje");
  expect(container.textContent).toContain("stanoviska ČAK z 9. 9. 2026");
  expect([...container.querySelectorAll("li button")].map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
  for (const button of container.querySelectorAll("button")) if (/súhlasom|Zrušiť/.test(button.textContent ?? "")) await act(async () => button.click());
  expect(chosen).toEqual(["client_consent", null]);
});

test("pri cloudovej adrese miestne upozornenie nie je", async () => {
  const container = await mount(<ModelRegimeChoice provider={cloud} name="Cloud" onChoose={() => {}} />);
  expect(container.textContent).not.toContain("Adresa tohto počítača");
});
