/** @jsxImportSource react */
// Návrh č. 99: karta overenia firmy. Neoverený riadok nesmie vyzerať ako čistý a každé tlačidlo iba vloží správu.
import { afterAll, afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { DynamicToolUIPart } from "ai";

const window = new Window();
const previous = new Map(["window", "document", "navigator", "HTMLElement", "Element", "Node", "HTMLButtonElement", "HTMLAnchorElement", "Event", "IS_REACT_ACT_ENVIRONMENT"]
  .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const));
for (const key of previous.keys()) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : Reflect.get(window, key) });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { currentLocale, setLocale } = await import("../src/i18n");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { ChatCardView, chatCardOf } = await import("../src/lawoss/chat/chat-cards");
const { companyHeadline } = await import("../src/lawoss/chat/company-check-card");

const original = currentLocale();
let cleanup = async () => {};
afterEach(async () => { await cleanup(); setLocale(original); });
afterAll(() => { for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key); });

const rows = [
  { id: "company", state: "clear", facts: [{ code: "registered", values: { from: "2019-05-14" } }, { code: "equity", values: { amount: 5000 } }], link: "https://www.orsr.sk/" },
  { id: "acting", state: "verify", facts: [{ code: "acting_recent", values: { name: "Ing. Ján Vzorový", from: "2026-11-02", role: "konateľ" } }, { code: "acting_rule", values: { text: "Koná každý konateľ samostatne." } }] },
  { id: "taxes", state: "finding", facts: [{ code: "tax_debtor", values: { amount: 2314.5, name: "Ukážková stavebná, s. r. o.", date: "2026-12-29" } }] },
  { id: "insolvency", state: "unverified", facts: [], reason: "timeout" },
  { id: "disqualification", state: "unverified", facts: [], reason: "not_installed" },
  { id: "revenue", state: "info", facts: [], series: [{ year: 2024, value: 610000 }, { year: 2025, value: 482000 }] },
];
const check = { ok: true, shown: true, country: "sk", ico: "99999994", name: "Ukážková stavebná, s. r. o.", seat: "Hlavná 1, Košice", checkedAt: "2026-12-30T15:20:00.000Z", rows };
const part = (output: unknown): DynamicToolUIPart => ({ type: "dynamic-tool", toolName: "lawoss_company_check", toolCallId: "call-1", state: "output-available", input: {}, output: JSON.stringify(output) });
const noop = () => {};

async function mount(output: unknown, options: { readOnly?: boolean } = {}) {
  setLocale("sk");
  const card = chatCardOf(part(output));
  if (!card) throw new Error("The output did not produce a card");
  const prompts: string[] = [];
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(<MessageListProvider legalworkClient={null} workspaceId="syn" sessionId="chat-1" readOnly={options.readOnly} showThinking={false} developerMode={false} displaySuggestions={false}
    providerConnectedCount={1} dispatchAction={noop} setPrompt={(text) => prompts.push(text)} onRevertToUserMessage={noop} onForkAtMessage={noop} onEditUserMessage={noop}>
    <ChatCardView card={card} active={false} /></MessageListProvider>); });
  cleanup = async () => { await act(async () => root.unmount()); container.remove(); cleanup = async () => {}; };
  const text = () => (container.textContent ?? "").replace(/[\u00a0\u202f]/g, " ");
  const click = (label: string) => act(async () => {
    const found = [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(label));
    if (!found) throw new Error(`No button ${label}`);
    found.click();
  });
  return { container, prompts, text, click };
}

test("karta ukáže stav, dôvod a register každého riadku a vetu poskladá z nálezov", async () => {
  const card = await mount(check);
  expect(card.container.querySelector("h3")?.textContent).toBe("Rovnaký názov je v zozname daňových dlžníkov. Osoba v štatutárnom orgáne je vo funkcii menej ako šesť mesiacov.");
  expect([...card.container.querySelectorAll(".lw-cc-rows .lw-cc-pill")].map((pill) => pill.textContent)).toEqual(["bez nálezu", "overiť", "nález", "neoverené", "neoverené", "informácia"]);
  expect([...card.container.querySelectorAll(".lw-cc-counts .lw-cc-pill")].map((pill) => pill.textContent)).toEqual(["nález 1", "overiť 1", "bez nálezu 1", "neoverené 2"]);
  expect(card.text()).toContain("Daňový dlžník, 2 314,50 €");
  expect(card.text()).toContain("Register neodpovedal včas");
  expect(card.text()).toContain("Doplnok nie je nainštalovaný (Nastavenia, LAWOSS Marketplace)");
  expect(card.text()).toContain("konateľ Ing. Ján Vzorový, vo funkcii od");
  expect(card.text()).toContain("Nepreverené: súdne spory, exekúcie, sankčné zoznamy");
  expect(card.container.querySelector("a")?.getAttribute("rel")).toBe("noopener noreferrer");
});

test("znova skúsiť sa dá len prechodná prekážka a všetko ide iba do správy", async () => {
  const card = await mount(check);
  expect([...card.container.querySelectorAll(".lw-cc-facts button")]).toHaveLength(1);
  await card.click("Skúsiť znova");
  await card.click("Uložiť do prípadu");
  await card.click("Vložiť do správy");
  expect(card.prompts[0]).toBe("Skús znova overiť riadok „Konkurz“ pre firmu Ukážková stavebná, s. r. o., IČO 99999994.");
  expect(card.prompts[1]).toStartWith("Ulož do prípadu tento záznam o overení firmy. Pred zápisom mi ho ukáž na schválenie.");
  expect(card.prompts[2]).toContain("- Konkurz: neoverené. Register neodpovedal včas (Register úpadcov)");
  expect(card.prompts[2]).toContain("- Tržby v tis. €: informácia. 2024: 610, 2025: 482 (Register účtovných závierok)");
  expect(card.prompts[1]).toEndWith(card.prompts[2] ?? "missing");
});

test("bez nálezu nadpis povie, že časť registrov je neoverená; bez jediného registra netvrdí nič", () => {
  setLocale("sk");
  const clear = { id: "company" as const, state: "clear" as const, facts: [] };
  const missing = { id: "taxes" as const, state: "unverified" as const, facts: [], reason: "timeout" as const };
  expect(companyHeadline([clear])).toBe("V overených registroch nie je nález.");
  expect(companyHeadline([clear, missing])).toBe("V overených registroch nie je nález. Časť registrov ostáva neoverená.");
  expect(companyHeadline([missing])).toBe("Žiadny register sa nepodarilo overiť.");
});

test("viac firiem s rovnakým názvom: výber vloží správu s IČO, v zdieľanom chate je zamknutý", async () => {
  const choice = { ok: true, shown: true, country: "sk", query: "Ukážková", more: true, choices: [{ name: "Ukážková, s. r. o.", ico: "99999994", note: "Oddiel Sro" }, { name: "Ukážková, a. s.", ico: "99999986", note: null }] };
  const card = await mount(choice);
  await card.click("Ukážková, a. s.");
  expect(card.prompts).toEqual(["Prever firmu Ukážková, a. s., IČO 99999986."]);
  await cleanup();
  const shared = await mount(choice, { readOnly: true });
  expect([...shared.container.querySelectorAll("button")].every((button) => button.disabled)).toBe(true);
});

test("odmietnutie a poškodený výstup kartu nevytvoria, v zdieľanom chate nie sú tlačidlá", async () => {
  expect(chatCardOf(part({ ok: false, message: "x" }))).toBeNull();
  expect(chatCardOf(part({ ...check, rows: [{ id: "company", state: "fine", facts: [] }] }))).toBeNull();
  const card = await mount(check, { readOnly: true });
  expect(card.container.querySelectorAll("button")).toHaveLength(0);
});
