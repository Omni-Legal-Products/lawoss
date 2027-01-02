// LAWOSS: zmenu originálu dokumentu Word potvrdzuje advokát na vlastnej karte. Bez „povoliť pre chat“ a bez surového
// JSON; „Zamietnuť“ povie asistentovi, aby zmeny spravil v kópii.
import { afterEach, describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Client, PendingPermission } from "../src/app/types";
import { currentLocale, setLocale, t, type Language } from "../src/i18n";
import { fileOperationCard } from "../src/lawoss/lite/file-operation-card";
import { offersSessionApproval } from "../src/lawoss/lite/session-approvals";
import { wordOriginalCard, wordOriginalRefusal } from "../src/lawoss/lite/word-original-card";
import { PermissionApprovalPanel } from "../src/react-app/domains/session/chat/permission-approval-modal";
import { replyToPermission } from "../src/react-app/domains/session/sync/interaction-state";

const initial: Language = currentLocale();
afterEach(() => setLocale(initial));

const PATH = "Spisy/M004-syn/03_Drafty/Zmluva.docx";
const card = (permission: string, metadata: Record<string, unknown>): PendingPermission => ({ id: "per_1", sessionID: "ses_1", permission,
  patterns: [PATH], metadata, always: [], receivedAt: 1, protocol: "v2" });
const original = card("lawoss_word_original", { lawossWordOriginal: { path: PATH } });
const buttons = (html: string) => Array.from(html.matchAll(/<button\b[\s\S]*?<\/button>/g)).map((match) => match[0].replace(/<[^>]*>/g, "").trim());

describe("karta zmeny originálu Wordu", () => {
  test("po slovensky: povie, že ide o originál, ukáže súbor; len Zamietnuť a Povoliť raz", () => {
    setLocale("sk");
    const html = renderToStaticMarkup(React.createElement(PermissionApprovalPanel, { permission: original, respondPermission: () => {} }));
    expect(html).toContain("Zmeniť priamo originál?");
    expect(html).toContain("nie do kópie");
    expect(html).toContain(PATH);
    for (const raw of ["lawossWordOriginal", "lawoss_word_original"]) expect(html.includes(raw) ? raw : null).toBeNull();
    expect(buttons(html)).toEqual([t("session.deny"), t("session.allow_once")]);
    expect(offersSessionApproval(original, null)).toBe(false);
  });

  test("texty v češtine, angličtine a nemčine", () => {
    for (const [language, title] of [["cs", "Změnit přímo originál?"], ["en", "Change the original file?"], ["de", "Das Original direkt ändern?"]] satisfies [Language, string][]) {
      setLocale(language);
      const presented = fileOperationCard(Object(original.metadata));
      expect([language, presented?.title, presented?.scopeValue]).toEqual([language, title, PATH]);
    }
  });

  test("zamietnutie pošle modelu pokyn na kópiu; povolenie ani iná karta nie", async () => {
    const sent: Record<string, unknown>[] = [];
    const client = { permission: { reply: async (input: Record<string, unknown>) => { sent.push(input); } } } as unknown as Client;
    await replyToPermission(client, original, "reject", "/praca");
    await replyToPermission(client, original, "once", "/praca");
    await replyToPermission(client, card("edit", { filepath: PATH }), "reject", "/praca");
    expect(sent).toEqual([
      { sessionID: "ses_1", requestID: "per_1", decision: "reject", message: expect.stringContaining("copy_to") },
      { sessionID: "ses_1", requestID: "per_1", decision: "once" },
      { sessionID: "ses_1", requestID: "per_1", decision: "reject" },
    ]);
  });

  test("bez cesty to nie je karta originálu", () => {
    expect(wordOriginalCard({ lawossWordOriginal: { path: "" } })).toBeNull();
    expect(wordOriginalCard({})).toBeNull();
    expect(wordOriginalRefusal({ metadata: {} }, "reject")).toBeUndefined();
  });
});
