/** @jsxImportSource react */
// Návrh č. 98: karta úroku z omeškania. Zmena vstupu sa prepočíta na mieste, do správy ide len rozpis po kliknutí.
import { afterAll, afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { DynamicToolUIPart } from "ai";
import type { ReactNode } from "react";
import type { LegalworkServerClient } from "../src/app/lib/legalwork-server";
import type { PanelTab } from "../src/react-app/domains/session/panel/panel-tab-store";

const window = new Window();
const previous = new Map(["window", "document", "navigator", "HTMLElement", "Element", "Node", "HTMLButtonElement", "HTMLInputElement", "HTMLAnchorElement", "Event", "KeyboardEvent", "IS_REACT_ACT_ENVIRONMENT"]
  .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const));
for (const key of previous.keys()) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : Reflect.get(window, key) });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { BUNDLED_KEY_RATES } = await import("@legalwork/types/lawoss-late-interest");
const { currentLocale, setLocale } = await import("../src/i18n");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { getAssistantRenderGroups } = await import("../src/components/chat/utils");
const { PanelTabDestinationProvider } = await import("../src/react-app/domains/session/panel/panel-tab-destination");
const { ChatCardView, chatCardOf } = await import("../src/lawoss/chat/chat-cards");
const { parseAmount, parseRate } = await import("../src/lawoss/chat/late-interest-card");

const original = currentLocale();
let cleanup = async () => {};
afterEach(async () => { await cleanup(); setLocale(original); });
afterAll(() => { for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key); });

const claim = { jurisdiction: "sk", relation: "commercial", method: "variable", principal: 12_480, currency: "EUR", due: "2026-03-31", until: "2026-12-30" };
const part = (output: unknown): DynamicToolUIPart => ({ type: "dynamic-tool", toolName: "lawoss_late_interest", toolCallId: "call-1", state: "output-available", input: {}, output: JSON.stringify(output) });
const plainText = (value: string | null | undefined) => (value ?? "").replace(/[\u00a0\u202f]/g, " ");
const noop = () => {};

async function mount(output: unknown, options: { rates?: unknown; readOnly?: boolean } = {}) {
  setLocale("sk");
  const card = chatCardOf(part(output));
  if (!card) throw new Error("The output did not produce a card");
  const prompts: string[] = [];
  const opened: PanelTab[] = [];
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const queries = new QueryClient();
  const client = options.rates ? { baseUrl: "http://syn", lawossCommentaryRequest: async () => options.rates } as unknown as LegalworkServerClient : null;
  const wrap = (node: ReactNode) => <QueryClientProvider client={queries}><PanelTabDestinationProvider destination={{ kind: "evals" }} onOpen={(tab) => opened.push(tab)}>
    <MessageListProvider legalworkClient={client} workspaceId="syn" sessionId="chat-1" readOnly={options.readOnly} showThinking={false} developerMode={false} displaySuggestions={false}
      providerConnectedCount={1} dispatchAction={noop} setPrompt={(text) => prompts.push(text)} onRevertToUserMessage={noop} onForkAtMessage={noop} onEditUserMessage={noop}>{node}</MessageListProvider>
  </PanelTabDestinationProvider></QueryClientProvider>;
  await act(async () => { root.render(wrap(<ChatCardView card={card} active={false} />)); });
  if (options.rates) await act(async () => { while (!queries.getQueryData(["lawoss", "key-rates", "http://syn"])) await Bun.sleep(1); await Bun.sleep(5); });
  cleanup = async () => { await act(async () => root.unmount()); container.remove(); queries.clear(); cleanup = async () => {}; };
  const button = (text: string) => {
    const found = [...container.querySelectorAll("button")].find((item) => plainText(item.textContent).includes(text));
    if (!found) throw new Error(`No button ${text}`);
    return found;
  };
  return {
    container, prompts, opened, button,
    total: () => plainText(container.querySelector(".lw-li-total")?.textContent),
    text: () => plainText(container.textContent),
    click: (element: HTMLElement) => act(async () => element.click()),
    radio: (label: string) => act(async () => {
      const found = [...container.querySelectorAll<HTMLElement>(".lw-li-choice label")].find((item) => item.textContent === label)?.querySelector("input");
      if (!found) throw new Error(`No choice ${label}`);
      found.click();
    }),
    type: (selector: string, value: string) => act(async () => {
      const input = container.querySelector<HTMLInputElement>(selector);
      if (!input) throw new Error(`No input ${selector}`);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }),
  };
}

test("kartu dá len úspešný výpočet; odmietnutý alebo cudzí výstup ostane riadkom nástroja", () => {
  expect(chatCardOf(part({ ok: true, claim, total: 966.55 }))?.kind).toBe("late-interest");
  expect(getAssistantRenderGroups([{ type: "text", text: "Úrok je 966,55 €." }, part({ ok: true, claim, total: 966.55 })], false).map((group) => group.kind)).toEqual(["text", "chat-card"]);
  for (const bad of [{ ok: false, reason: "not_due", claim }, { ok: true, claim }, { ok: true, claim: { ...claim, due: "x" }, total: 1 }, "text"]) expect(chatCardOf(part(bad))).toBeNull();
});

test("suma, úseky a porovnanie; klik na možnosť a zmena vstupu prepočítajú hneď", async () => {
  const view = await mount({ ok: true, claim, total: 966.55 });
  expect(view.total()).toBe("966,55 €");
  expect(view.text()).toContain("1. 4. 2026 až 30. 6. 2026 · 91 dní10,15 %315,81 €");
  expect(view.text()).toContain("2,15 % · 2,40 %");
  expect(view.text()).toContain("tu o 78,04 € viac");
  await view.click(view.button("pevná ECB"));
  expect(view.total()).toBe("1 044,59 €");
  await view.radio("Občiansky");
  expect(view.total()).toBe("669,85 €");
  expect(view.text()).not.toContain("Paušálna");
  await view.type('input[inputmode="decimal"]', "1.000,50");
  expect(view.total()).toBe("53,70 €");
  await view.type('input[inputmode="decimal"]', "tisíc");
  expect(view.total()).toBe("");
  expect(view.text()).toContain("Doplňte istinu");
  expect(view.prompts).toEqual([]);
});

test("dohodnutá sadzba sa zadá na karte a upozorní na strop spotrebiteľa", async () => {
  const view = await mount({ ok: true, claim, total: 966.55 });
  await view.radio("Dohodnutá");
  expect(view.text()).toContain("Doplňte istinu, dátumy a sadzbu.");
  await view.type('[id$="-rate"]', "18,25");
  expect(view.total()).toBe("1 709,76 €");
  expect(view.text()).toContain("§ 369 ods. 3");
  await view.radio("Polročná");
  expect(view.total()).toBe("966,55 €");
});

test("rozpis ide do správy až po kliknutí, ustanovenie otvorí úradný text", async () => {
  const view = await mount({ ok: true, claim, total: 966.55 });
  await view.click(view.button("Vložiť do správy"));
  expect(view.prompts.map(plainText)).toEqual([[
    "Úrok z omeškania k 30. 12. 2026: 966,55 €",
    "Istina: 12 480,00 €, splatnosť: 31. 3. 2026",
    "- 1. 4. 2026 až 30. 6. 2026 (91 dní): 10,15 %, 315,81 €",
    "- 1. 7. 2026 až 30. 12. 2026 (183 dní): 10,40 %, 650,74 €",
    "Sadzba ECB k prvému dňu polroka + 8 p. b. (§ 369 ods. 2 Obchodného zákonníka, § 1 ods. 1 nar. vl. č. 21/2013 Z. z.)",
    "Každý ďalší deň: 3,56 € (do 31. 12. 2026)",
    "Paušálna náhrada nákladov: 40,00 € (samostatný nárok, v úroku nie je, § 2 nar. vl. č. 21/2013 Z. z.)",
    "Rok sa počíta ako 365 dní. Sadzby ECB overené ku dňu 30. 12. 2026.",
  ].join("\n")]);
  await view.click(view.button("§ 369 ods. 2"));
  expect(view.opened).toMatchObject([{ type: "legal-source", label: "§ 369 ods. 2 Obchodného zákonníka" }]);
});

test("neoverená sadzba je predbežná, po obnove zo servera sa suma opraví a karta to napíše", async () => {
  const january = { ...claim, until: "2027-01-31" };
  const before = await mount({ ok: true, claim: january, total: 1085.64 });
  expect(before.text()).toContain("Predbežný výsledok. Sadzby ECB sú overené len do 30. 12. 2026.");
  await cleanup();
  const { ecb, cnb } = BUNDLED_KEY_RATES;
  const after = await mount({ ok: true, claim: january, total: 1085.64 }, { rates: { cnb, ecb: { entries: [...ecb.entries, { from: "2027-01-01", rate: 3.15 }], confirmedUntil: "2027-02-01" } } });
  expect(after.text()).not.toContain("Predbežný");
  expect(after.text()).toContain("11,15 %");
  expect(after.text()).toContain("V odpovedi je suma 1 085,64 €");
});

test("česká karta nemá slovenské možnosti a na čítanie nedovolí vkladať", async () => {
  const view = await mount({ ok: true, claim: { ...claim, jurisdiction: "cz", method: "fixed", currency: "CZK", principal: 100_000 }, total: 8632.88 }, { readOnly: true });
  expect(view.total()).toBe("8 632,88 Kč");
  expect(view.container.querySelector(".lw-li-options")).toBeNull();
  expect(view.text()).not.toContain("Vložiť do správy");
  await view.type('[id$="-due"]', "2013-05-01");
  expect(view.text()).toContain("České omeškanie pred 1. 1. 2014");
});

test("sumy v slovenskom, nemeckom aj anglickom zápise", () => {
  expect(["12 480,50", "12.480,50", "12,480.50", "12480.5", "12.480", "1 000 000", "12 480,00 €", "0,01"].map(parseAmount)).toEqual([12480.5, 12480.5, 12480.5, 12480.5, 12480, 1_000_000, 12480, 0.01]);
  expect(["", "abc", "-5", "1,2,", "12 480,5x"].map(parseAmount)).toEqual([null, null, null, null, null]);
  expect(["8,125 %", "10.5", ""].map(parseRate)).toEqual([8.125, 10.5, null]);
});
