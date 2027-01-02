/** @jsxImportSource react */
// Návrh č. 100: karta kontroly zmluvy. Zápis až po potvrdení, protistrana nevidí dôvody a protiargumenty, prázdny výsledok nie je „v poriadku“.
import { afterAll, afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { DynamicToolUIPart } from "ai";

const window = new Window();
const previous = new Map(["window", "document", "navigator", "HTMLElement", "Element", "Node", "HTMLButtonElement", "HTMLInputElement", "HTMLAnchorElement", "Event", "IS_REACT_ACT_ENVIRONMENT"]
  .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const));
for (const key of previous.keys()) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : Reflect.get(window, key) });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { currentLocale, setLocale } = await import("../src/i18n");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { ChatCardView, chatCardOf } = await import("../src/lawoss/chat/chat-cards");
const { contractComments, contractLawNote } = await import("../src/lawoss/chat/contract-review-card");

const original = currentLocale();
let cleanup = async () => {};
afterEach(async () => { await cleanup(); setLocale(original); });
afterAll(() => { for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key); });

const finding = { lawUnverified: false, clause: null, quote: null, page: null, counterargument: null, law: [], proposal: null, comment: null };
const review = {
  path: "zmluvy/Zmluva o dielo.docx", hash: "h", format: "docx", client: "zhotoviteľ", law: "sk", date: "2026-12-31",
  read: { complete: true, paragraphs: 84, pages: null, unreadPages: [] }, missingAttachments: ["Príloha č. 1"],
  findings: [
    { ...finding, n: 1, kind: "conflict", title: "Splatnosť faktúr 90 dní", clause: "čl. 4.2", quote: "Faktúra je splatná do 90 dní.", reason: "Interný dôvod.", counterargument: "Interný protiargument.",
      law: [{ href: "lawoss-zdroj://sk/predpis/513/1991/340a?k=2026-12-31", label: "§ 340a zákona č. 513/1991 Zb.", quote: "najviac 60 dní", verified: true }], proposal: "Faktúra je splatná do 30 dní.", comment: "Zjednotenie so zákonnou lehotou." },
    { ...finding, n: 2, kind: "risk", lawUnverified: true, title: "Pokuta bez stropu", clause: "čl. 9.1", quote: "Pokuta 0,5 % denne.", reason: "Bez stropu." },
    { ...finding, n: 3, kind: "missing", title: "Práce navyše", quote: "Zmluva je účinná podpisom.", reason: "Neupravené.", proposal: "Práce navyše len dodatkom." },
  ],
} as const;
const part = (output: unknown): DynamicToolUIPart => ({ type: "dynamic-tool", toolName: "lawoss_contract_review", toolCallId: "call-1", state: "output-available", input: {}, output: JSON.stringify(output) });
const noop = () => {};

async function mount(value: object = review, options: { readOnly?: boolean } = {}) {
  setLocale("sk");
  const card = chatCardOf(part({ ok: true, shown: true, counts: {}, ...value }));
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

test("karta ukáže stranu, nálezy, zmenu a čo sa neprečítalo", async () => {
  const card = await mount();
  expect(card.container.querySelector("h3")?.textContent).toBe("Splatnosť faktúr 90 dní");
  expect(card.text()).toContain("zastupujeme: zhotoviteľ");
  expect([...card.container.querySelectorAll(".lw-cr-counts .lw-cr-pill")].map((pill) => pill.textContent)).toEqual(["možný rozpor so zákonom 1", "riziko 1", "chýba 1"]);
  expect([card.container.querySelector("del")?.textContent, card.container.querySelector("ins")?.textContent]).toEqual(["90", "30"]);
  expect(card.text()).toContain("Prečítaný celý súbor (84 odsekov). V súbore nie sú, preto neboli skontrolované: Príloha č. 1.");
  expect(card.text()).toContain("Appka overila citáty, nie právny záver.");
});

test("neoverený zákon karta prizná a chýbajúci bod označí ako posúdenie asistenta", async () => {
  const card = await mount();
  await card.click("Pokuta bez stropu");
  expect(card.text()).toContain("zákon treba overiť");
  expect(card.text()).toContain("posúdenie asistenta, v zmluve sa nenašlo");
});

test("vybrané sú nálezy s návrhom, chýbajúci bod si advokát zaškrtne sám", async () => {
  const card = await mount();
  expect([...card.container.querySelectorAll("input")].map((box) => [box.checked, box.disabled])).toEqual([[true, false], [false, true], [false, false]]);
});

test("pripomienky pre protistranu neobsahujú interné dôvody a karta ich iba vloží", async () => {
  const card = await mount();
  await card.click("Pripomienky pre protistranu");
  await card.click("Vložiť do správy");
  expect(card.prompts).toHaveLength(1);
  expect(card.prompts[0]).toContain("1. čl. 4.2: Splatnosť faktúr 90 dní\nSúčasné znenie: Faktúra je splatná do 90 dní.\nNavrhované znenie: Faktúra je splatná do 30 dní.\nOdôvodnenie: Zjednotenie so zákonnou lehotou.");
  expect(card.prompts[0]).not.toMatch(/Intern/);
  expect(contractComments(review, [review.findings[2]].map((item) => ({ ...item, law: [] })))).toContain("Navrhujeme doplniť: Práce navyše len dodatkom.");
});

test("komentár v kópii nesie znenie a deň kontroly, nie dôvody; staršia karta a neoverený zákon ho nemajú", () => {
  setLocale("sk");
  const [{ law: [law] }] = review.findings;
  const note = (value: object) => contractLawNote({ law: [{ ...law, effectiveFrom: null, checkedAt: null, ...value }] })?.replace(/\u00a0/g, " ");
  const checkedAt = "2027-01-02T10:00:00.000Z";
  expect(note({ checkedAt, effectiveFrom: "2026-01-01" })).toBe("§ 340a zákona č. 513/1991 Zb., znenie k 31. 12. 2026 (účinné od 1. 1. 2026). Citát porovnaný so zdrojom Slov-Lex 2. 1. 2027.");
  expect(note({ checkedAt, href: law.href.replace("//sk/", "//cz/") })).toBe("§ 340a zákona č. 513/1991 Zb., znenie k 31. 12. 2026. Citát porovnaný so zdrojom e-Sbírka 2. 1. 2027.");
  expect([note({}), note({ checkedAt, verified: false })]).toEqual([undefined, undefined]);
});

test("prázdny výsledok netvrdí, že je zmluva v poriadku", async () => {
  const card = await mount({ ...review, findings: [] });
  expect(card.container.querySelector("h3")?.textContent).toBe("Asistent nenašiel nález. Neznamená to, že je zmluva v poriadku.");
  expect(card.container.querySelectorAll("footer button")).toHaveLength(0);
});

test("v náhľade na čítanie sa nedá vyberať ani zapisovať a vrátené nálezy nie sú karta", async () => {
  const card = await mount(review, { readOnly: true });
  expect(card.container.querySelectorAll("input, footer button")).toHaveLength(0);
  expect(chatCardOf(part({ ok: false, rejected: [{ index: 1, field: "quote", message: "x" }] }))).toBeNull();
});
