// LAWOSS (MČ 15. 12. 2026): Open Commentary v chate. Kroky hovoria, čo asistent robí, prečítaný § je karta s pečaťou.
import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { DynamicToolUIPart } from "ai";
import type { CommentaryProvisionDetail, PrimaryVerificationResult } from "@legalwork/types/open-commentary";
import { setLocale } from "../src/i18n";
import { getToolHistoryLabel } from "../src/components/tools/tool-presentation";
import { getToolActivityLabel } from "../src/lib/tool-activity";
import { getAssistantRenderGroups } from "../src/components/chat/utils";
import { CommentaryChatCard } from "../src/lawoss/chat/commentary-card";
import { commentaryLawShort } from "../src/lawoss/domains/commentary/tool-steps";

afterEach(() => setLocale("en"));

const tool = (id: string, input: Record<string, unknown>, output?: unknown): DynamicToolUIPart => output === undefined
  ? { type: "dynamic-tool", toolName: "lawoss_open_commentary", toolCallId: id, state: "input-available", input }
  : { type: "dynamic-tool", toolName: "lawoss_open_commentary", toolCallId: id, state: "output-available", input, output: JSON.stringify(output) };

const P420: CommentaryProvisionDetail = {
  repo: "Komentar-SK-OZ-40-1964",
  lawTitle: "Občiansky zákonník",
  lawNumber: "40/1964 Zb.",
  jurisdiction: "sk",
  chapterFile: "03-chapter.md",
  chapterTitle: "Šiesta časť",
  provisionKey: "420",
  provisionLabel: "§ 420",
  heading: "§ 420 — Všeobecná zodpovednosť",
  consolidationDate: "2024-01-01",
  sections: {
    wording: "(1) Každý zodpovedá za škodu, ktorú spôsobil porušením právnej povinnosti.",
    commentary: "Ustanovením § 420 sa otvára Druhá hlava. Zavinenie sa vyvrátiteľne prezumuje.",
    crossReferences: "",
    practicalImpact: "Poškodený nemusí zavinenie dokazovať.",
    caseLaw: "",
    counterarguments: "",
    conclusion: "Generálna skutková podstata.",
  },
  crossRefs: [{ label: "§ 415", targetProvisionKey: "415" }],
  linkedCaseCards: [],
  rawMarkdown: "",
  sourceUrl: "https://github.com/LexaurinTheDog/Komentar-SK-OZ-40-1964",
  prevProvisionKey: "419",
  nextProvisionKey: "420a",
  secondarySourceNotice: "Sekundární zdroj",
};
const VERIFIED: PrimaryVerificationResult = {
  status: "verified", source: "slovlex", jurisdiction: "sk", lawTitle: "Občiansky zákonník", citation: "40/1964 Zb., § 420",
  provisionLabel: "§ 420", officialText: "(1) Každý zodpovedá…", effectiveFrom: "2024-01-01", effectiveTo: null,
  verifiedAt: "2026-12-15T00:00:00Z", sourceUrl: "https://www.slov-lex.sk/pravne-predpisy/SK/ZZ/1964/40/", amendedAfterConsolidation: false, message: null,
};

describe("Open Commentary v chate", () => {
  test("kroky nie sú „Použité nástroje“, ale čo asistent robí", () => {
    setLocale("sk");
    expect(commentaryLawShort("Komentar-SK-OZ-40-1964")).toBe("OZ 40/1964");
    expect(getToolHistoryLabel(tool("a", { action: "search_laws", query: "Občiansky zákonník" }, { items: [] }))).toBe("Vyhľadaný komentár k zákonu Občiansky zákonník");
    expect(getToolHistoryLabel(tool("b", { action: "verify_primary", repo: "Komentar-SK-OZ-40-1964", provision: "420" }, { error: "x" }))).toBe("Overené v prameni: § 420 OZ 40/1964");
    expect(getToolActivityLabel(tool("c", { action: "provision", repo: "Komentar-SK-OZ-40-1964", provision: "§ 420" }))).toBe("Čítam komentár k § 420 OZ 40/1964");
    expect(getToolHistoryLabel(tool("d", {}, {}))).toBe("Otvorené komentáre");
  });

  test("prečítaný § je karta a overenie toho istého § sa k nej pripojí", () => {
    const parts = [
      tool("p", { action: "provision", repo: P420.repo, provision: "420" }, { ...P420, readerLink: "/komentare?zakon=x&p=420" }),
      tool("v", { action: "verify_primary", repo: P420.repo, provision: "§ 420" }, VERIFIED),
    ];
    const groups = getAssistantRenderGroups(parts, false);
    expect(groups.map((group) => group.kind)).toEqual(["commentary"]);
    const card = groups[0];
    expect(card?.kind === "commentary" ? card.verification?.toolCallId : null).toBe("v");
  });

  test("chyba alebo prebiehajúce čítanie ostane krokom, nie prázdnou kartou", () => {
    const groups = getAssistantRenderGroups([
      tool("e", { action: "provision", repo: P420.repo, provision: "420" }, { error: "not found" }),
      tool("f", { action: "provision", repo: P420.repo, provision: "421" }),
    ], false);
    expect(groups.map((group) => group.kind)).toEqual(["tools"]);
  });

  test("karta ukáže § štítok, pečať Slov-Lexu, dlaždice a tlačidlo do čítačky", () => {
    setLocale("sk");
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CommentaryChatCard
          part={tool("p", { action: "provision", repo: P420.repo, provision: "420" }, P420)}
          verification={tool("v", { action: "verify_primary", repo: P420.repo, provision: "420" }, VERIFIED)}
        />
      </MemoryRouter>,
    );
    expect(html).toContain('data-lawoss-commentary="chat-card"');
    expect(html).toContain("§ 420");
    expect(html).toContain("<h3>Všeobecná zodpovednosť</h3>");
    expect(html).toContain('data-state="ok"');
    expect(html).toContain("Overené v Slov-Lex");
    expect(html).toContain("PRAKTICKY");
    expect(html).toContain("§ 415");
    expect(html).toContain('data-lawoss-commentary="open-reader"');
    expect(html).toContain("Otvoriť v čítačke");
    expect(html).toContain("https://www.slov-lex.sk/pravne-predpisy/SK/ZZ/1964/40/");
  });
});
