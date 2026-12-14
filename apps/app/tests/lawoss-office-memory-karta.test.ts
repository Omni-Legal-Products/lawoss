// LAWOSS koord. #115 (B): karta `lawoss_office_memory_write` ukáže pravidlo alebo prameň kancelárie, súbor a meno advokáta
// z profilu, ktoré podpíše schválenie; nemá „povoliť pre chat“ (pýta sa vždy, aj v YOLO).
import { afterEach, describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PendingPermission } from "../src/app/types";
import { currentLocale, setLocale, t, type Language } from "../src/i18n";
import { officeMemoryCard } from "../src/lawoss/lite/office-memory-card";
import { coveredBySessionApproval, offersSessionApproval, rememberSessionApproval } from "../src/lawoss/lite/session-approvals";
import { PermissionApprovalPanel } from "../src/react-app/domains/session/chat/permission-approval-modal";

const initial: Language = currentLocale();
afterEach(() => setLocale(initial));

const TARGET = "Office/memory/L-001-dorucenku-stahovat-hned.md";
const lesson = { target: TARGET, layer: "L1", kind: "create", title: "Doručenku sťahovať hneď", type: "lesson", truth: "Prílohy z dátovej schránky sťahovať ihneď.",
  history: ["2026-12-01 — vzniklo z veci"], fields: ["type: lesson"], reason: "poučenie z veci M001", approver: "JUDr. Jana Príkladná" };
const card = (lawossOfficeMemory: Record<string, unknown>): PendingPermission => ({ id: "per_om", sessionID: "ses_om", permission: "lawoss_office_memory_approve",
  patterns: [TARGET], metadata: { lawossOfficeMemory }, always: [], receivedAt: 1, protocol: "v2" });
const buttons = (html: string) => Array.from(html.matchAll(/<button\b[\s\S]*?<\/button>/g)).map((match) => match[0].replace(/<[^>]*>/g, "").trim());

describe("karta pamäte kancelárie", () => {
  test("po slovensky: pravidlo, kto schvaľuje, súbor a text; len Zamietnuť a Povoliť raz", () => {
    setLocale("sk");
    const html = renderToStaticMarkup(React.createElement(PermissionApprovalPanel, { permission: card(lesson), respondPermission: () => {} }));
    expect(html).toContain("Zapísať pravidlo do pamäte kancelárie?");
    expect(html).toContain("Záznam uvidia všetci klienti kancelárie");
    for (const line of ["Pravidlo alebo poučenie pre celú kanceláriu", "Schvaľuje: JUDr. Jana Príkladná", `Súbor: ${TARGET}`, "Nový záznam: Doručenku sťahovať hneď", "Text: Prílohy z dátovej schránky sťahovať ihneď."])
      expect(html).toContain(line);
    for (const raw of ["lawossOfficeMemory", "lawoss_office_memory_approve", "L1"]) expect(html.includes(raw) ? raw : null).toBeNull();
    expect(buttons(html)).toEqual([t("session.deny"), t("session.allow_once")]);
  });

  test("po česky: právní pramen a schvalovatel", () => {
    setLocale("cs");
    const value = officeMemoryCard({ lawossOfficeMemory: { ...lesson, layer: "L3", title: "Právní věta" } });
    expect(value?.title).toBe("Zapsat právní pramen do paměti kanceláře?");
    expect(value?.scopeValue).toContain("Schvaluje: JUDr. Jana Príkladná");
    expect(value?.message).toContain("JUDr. Jana Príkladná");
  });

  test("povolenie pre chat ju nepokryje ani po schválení inej karty", () => {
    expect(offersSessionApproval(card(lesson), null)).toBe(false);
    rememberSessionApproval({ ...card(lesson), permission: "lawoss_file_change", metadata: { lawossFiles: [{ operation: "create_folder", kind: "folder", to: "/x" }] } });
    expect(coveredBySessionApproval(card(lesson), ["ses_om"])).toBe(false);
  });

  test("bez mena schvaľujúceho, s inou vrstvou alebo neúplná nie je kartou pamäte kancelárie", () => {
    expect(officeMemoryCard({ lawossOfficeMemory: { ...lesson, approver: "" } })).toBeNull();
    expect(officeMemoryCard({ lawossOfficeMemory: { ...lesson, layer: "L2" } })).toBeNull();
    expect(officeMemoryCard({ lawossOfficeMemory: { ...lesson, history: "x" } })).toBeNull();
    expect(officeMemoryCard({})).toBeNull();
  });
});

// Koord. #121 (MČ 5. 12. 2026): prehľady prípadu, z ktorého záznam ide, sa obnovia s ním; karta ich menuje.
test("karta pamäte kancelárie menuje prehľady prípadu, ktoré sa obnovia", () => {
  setLocale("sk");
  const projections = ["Spisy/M001/_STATUS.md", "Spisy/M001/memory/index.md"];
  const value = officeMemoryCard({ lawossOfficeMemory: { ...lesson, projections } });
  expect(value?.scopeValue).toContain(`Súbor: ${TARGET}\nSpolu s ním sa aktualizujú prehľady prípadu: ${projections.join(", ")}`);
  expect(officeMemoryCard({ lawossOfficeMemory: lesson })?.scopeValue).not.toContain("prehľady");
});
