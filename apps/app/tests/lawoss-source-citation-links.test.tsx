/** @jsxImportSource react */
// Návrh č. 97: citácia vo vykreslenej odpovedi. Stav sa doplní bez nového vykreslenia textu, klik otvorí panel.
import { afterAll, expect, test } from "bun:test";
import DOMPurify from "dompurify";
import { Window } from "happy-dom";
import type { PanelTab } from "../src/react-app/domains/session/panel/panel-tab-store";

const window = new Window();
const previous = new Map(["window", "document", "navigator", "HTMLElement", "Element", "Node", "HTMLImageElement", "HTMLButtonElement", "HTMLAnchorElement", "KeyboardEvent", "IS_REACT_ACT_ENVIRONMENT"]
  .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const));
for (const key of previous.keys()) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === "window" ? window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : Reflect.get(window, key) });
// Iný test mohol DOMPurify načítať bez okna; tu čistí skutočný sanitizer nad oknom tohto súboru.
const previousSanitize = Object.getOwnPropertyDescriptor(DOMPurify, "sanitize");
const purifier = DOMPurify(globalThis.window);
Object.defineProperty(DOMPurify, "sanitize", { configurable: true, value: purifier.sanitize });
afterAll(() => {
  if (previousSanitize) Object.defineProperty(DOMPurify, "sanitize", previousSanitize);
  else Reflect.deleteProperty(DOMPurify, "sanitize");
  for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key);
});

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { parseSourceCitation } = await import("@legalwork/types/lawoss-source-citation");
const { setLocale } = await import("../src/i18n");
const { MarkdownBlock } = await import("../src/components/markdown/markdown");
const { PanelTabDestinationProvider } = await import("../src/react-app/domains/session/panel/panel-tab-destination");
const { requestSource, resetSourcesForTest, sourceEntry } = await import("../src/lawoss/chat/source-store");

const HREF = "lawoss-zdroj://sk/predpis/311/2001/77?k=2026-12-30";
const target = parseSourceCitation(HREF)!;

test("citácia dostane stav a úradnú adresu na mieste, klik aj Enter otvorí panel s citátom", async () => {
  setLocale("sk");
  resetSourcesForTest();
  const opened: PanelTab[] = [];
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const text = `Lehota ([§ 77 Zákonníka práce](${HREF} "v lehote dvoch mesiacov")) a [NS SR](lawoss-zdroj://sk/rozhodnutie/X).`;
  await act(async () => root.render(<MemoryRouter><PanelTabDestinationProvider destination={{ kind: "evals" }} onOpen={(tab) => opened.push(tab)}><MarkdownBlock text={text} /></PanelTabDestinationProvider></MemoryRouter>));

  const links = container.querySelectorAll<HTMLElement>("a");
  expect(links.length).toBe(1);
  const link = links[0];
  expect(container.textContent).toContain("Lehota (§ 77 Zákonníka práce) a NS SR.");
  expect(link.hasAttribute("href")).toBe(false);
  expect(link.dataset.state).toBe("unchecked");

  await act(async () => {
    requestSource({ lawossCommentaryRequest: async () => ({
      status: "found", source: "slovlex", lawTitle: "Zákonník práce", citation: "311/2001 Z. z.", text: "§ 77 najneskôr v lehote dvoch mesiacov odo dňa", date: "2026-12-30",
      effectiveFrom: "2026-12-02", effectiveTo: null, sourceUrl: "https://static.slov-lex.sk/x#paragraf-77", checkedAt: "2026-12-30T12:00:00.000Z",
    }) as never }, target);
    while (sourceEntry(target)?.loading) await Bun.sleep(1);
  });
  expect(container.querySelector("a")).toBe(link);
  expect(link.dataset.state).toBe("match");
  expect(link.getAttribute("href")).toBe("https://static.slov-lex.sk/x#paragraf-77");
  expect(link.getAttribute("aria-label")).toBe("§ 77 Zákonníka práce, text sedí");

  link.click();
  link.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  link.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  expect(opened).toEqual([0, 1].map(() => ({ id: "legal-source:sk/311/2001/77@2026-12-30", type: "legal-source", label: "§ 77 Zákonníka práce", href: HREF, quote: "v lehote dvoch mesiacov" })));
  await act(async () => root.unmount());
  resetSourcesForTest();
});
