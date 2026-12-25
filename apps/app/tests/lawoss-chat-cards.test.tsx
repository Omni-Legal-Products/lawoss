/** @jsxImportSource react */
// Nápad 88 (MČ 18. 12. 2026): tlačidlá ďalších krokov a formulár namiesto otázok v texte. Karta len vloží
// text do poľa správy; aktívna je len v poslednej odpovedi.
import { afterEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import type { DynamicToolUIPart, UIMessage } from "ai";
import { renderToStaticMarkup } from "react-dom/server";
import { detailsMessage, type AskDetailsInput } from "@legalwork/types/lawoss-chat-cards";
import { currentLocale, setLocale } from "../src/i18n";
import { MessageListProvider } from "../src/components/chat/message-list-provider";
import { getAssistantRenderGroups } from "../src/components/chat/utils";
import { ChatCardView, chatCardOf } from "../src/lawoss/chat/chat-cards";

const original = currentLocale();
afterEach(() => setLocale(original));
const noop = () => {};

const steps = { steps: [{ label: "Pripraviť predžalobnú výzvu", prompt: "Priprav predžalobnú výzvu pre SYN s.r.o." }, { label: "Overiť v ORSR", prompt: "Over SYN s.r.o. v ORSR." }] };
const form: AskDetailsInput = { title: "Údaje pre výzvu", fields: [{ label: "IČO protistrany", type: "text", hint: "8 číslic" }, { label: "Doručené", type: "date", required: true }, { label: "Jurisdikcia", type: "choice", options: ["SK", "CZ"] }] };
const part = (toolName: string, input: unknown, state: DynamicToolUIPart["state"] = "output-available"): DynamicToolUIPart =>
  state === "output-available" ? { type: "dynamic-tool", toolName, toolCallId: `call-${toolName}`, state, input, output: "{}" } : { type: "dynamic-tool", toolName, toolCallId: `call-${toolName}`, state: "input-available", input };

function card(toolName: string, input: unknown) {
  const value = chatCardOf(part(toolName, input));
  if (!value) throw new Error(`${toolName} did not produce a card`);
  return value;
}

function render(node: ReactNode, readOnly = false) {
  return renderToStaticMarkup(<MessageListProvider workspaceId="syn" sessionId="chat-1" readOnly={readOnly} showThinking={false} developerMode={false} displaySuggestions={false}
    providerConnectedCount={1} dispatchAction={noop} setPrompt={noop} onRevertToUserMessage={noop} onForkAtMessage={noop} onEditUserMessage={noop}>{node}</MessageListProvider>);
}

test("platné dokončené volanie je karta; neplatné alebo nedokončené ostane riadkom nástroja", () => {
  expect(chatCardOf(part("lawoss_next_steps", steps))?.kind).toBe("next-steps");
  expect(chatCardOf(part("lawoss_ask_details", form))?.kind).toBe("ask-details");
  expect(chatCardOf(part("lawoss_next_steps", steps, "input-available"))).toBeNull();
  expect(chatCardOf(part("lawoss_next_steps", { steps: [] }))).toBeNull();
  expect(chatCardOf(part("lawoss_ask_details", { title: "X", fields: [{ label: "Typ", type: "choice" }] }))).toBeNull();
  expect(chatCardOf(part("view_create", steps))).toBeNull();
});

test("odpoveď s kartou sa zoskupí do samostatnej karty za textom", () => {
  const message: Pick<UIMessage, "parts"> = { parts: [{ type: "text", text: "Pohľadávka je splatná." }, part("lawoss_next_steps", steps)] };
  const groups = getAssistantRenderGroups(message.parts, false);
  expect(groups.map(group => group.kind)).toEqual(["text", "chat-card"]);
});

test("aktívna karta krokov má klikateľné tlačidlá, staršia je len na čítanie", () => {
  setLocale("sk");
  const stepsCard = card("lawoss_next_steps", steps);
  const active = render(<ChatCardView card={stepsCard} active />);
  expect(active).toContain("Ďalšie kroky");
  expect(active).toContain("Pripraviť predžalobnú výzvu");
  expect(active).toContain("Klik vloží text do správy");
  expect(active).not.toContain("disabled");
  const past = render(<ChatCardView card={stepsCard} active={false} />);
  expect(past).toContain("Návrh z predchádzajúcej odpovede");
  expect(past.match(/disabled=""/g)?.length).toBe(2);
  // Zdieľaný alebo len na čítanie zobrazený chat nikdy nevkladá do správy.
  expect(render(<ChatCardView card={stepsCard} active />, true).match(/disabled=""/g)?.length).toBe(2);
});

test("formulár ukáže polia podľa typu a v češtine vlastné texty", () => {
  setLocale("cs");
  const html = render(<ChatCardView card={card("lawoss_ask_details", form)} active />);
  expect(html).toContain("Chybějící údaje");
  expect(html).toContain("Údaje pre výzvu");
  expect(html).toContain('type="date"');
  expect(html).toContain('placeholder="8 číslic"');
  expect(html).toContain("<option value=\"CZ\">CZ</option>");
  expect(html).toContain("povinné");
  expect(html).toContain("Vložit do zprávy");
});

test("odoslaný formulár je jeden riadok na pole a prázdne pole je výslovne neuvedené", () => {
  expect(detailsMessage(form, ["36123456", "2026-12-01", ""], "neuvedené")).toBe(
    "Údaje pre výzvu\n- IČO protistrany: 36123456\n- Doručené: 2026-12-01\n- Jurisdikcia: neuvedené");
});
