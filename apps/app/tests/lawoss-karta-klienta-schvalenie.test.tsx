// Test 19. 12. 2026: zmena karty klienta sa schvaľuje kartou (pole: pôvodná → nová), nie napísaným „áno“.
import { expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PendingPermission } from "../src/app/types";
import { t } from "../src/i18n";
import { clientCardUpdateCard, isClientCardRequest } from "../src/lawoss/lite/client-card-update-card";
import { PermissionApprovalPanel } from "../src/react-app/domains/session/chat/permission-approval-modal";

const CHANGES = [
  { field: "legal_name", before: "", after: "Kallisto s.r.o." },
  { field: "client_type", before: "fo", after: "po" },
  { field: "registry_status", before: "", after: "verified" },
  { field: "contact", before: "info@example.com", after: "" },
];
const permission = (metadata: Record<string, unknown>): PendingPermission => ({ id: "per_cc", sessionID: "ses_cc", permission: "lawoss_client_card",
  patterns: ["client.md"], metadata, always: [], receivedAt: 1, protocol: "v2" });
const buttons = (html: string) => Array.from(html.matchAll(/<button\b[\s\S]*?<\/button>/g)).map(match => match[0].replace(/<[^>]*>/g, "").trim());

test("each field reads as old → new with readable values, in Slovak too", () => {
  const card = clientCardUpdateCard({ lawossClientCard: { path: "client.md", changes: CHANGES } })!;
  expect(card.title).toBe(t("lawoss.client_card.title"));
  expect(card.details.lines).toEqual([
    `${t("lawoss.lite.id_legal_name")}: Kallisto s.r.o. (new)`,
    `${t("lawoss.client_card.field_client_type")}: ${t("lawoss.lite.id_type_fo")} → ${t("lawoss.lite.id_type_po")}`,
    `${t("lawoss.client_card.field_registry_status")}: ${t("lawoss.client_card.status_verified")} (new)`,
    `${t("lawoss.lite.id_contact")}: info@example.com → (empty)`,
  ]);
  expect(t("lawoss.client_card.title", "sk")).toBe("Zapísať zmeny do karty klienta?");
  expect(t("lawoss.client_card.edit", "sk")).toBe("Upraviť");
});

test("an unreadable row gives no readable card, so nothing is hidden", () => {
  expect(clientCardUpdateCard({ lawossClientCard: { changes: [...CHANGES, { field: "secret", before: "", after: "x" }] } })).toBeNull();
  expect(isClientCardRequest({ lawossFiles: [] })).toBe(false);
});

test("the panel offers Deny, Edit and Allow once; Edit only with a composer and only on this card", () => {
  const card = permission({ lawossClientCard: { path: "client.md", changes: CHANGES } });
  const html = renderToStaticMarkup(React.createElement(PermissionApprovalPanel, { permission: card, respondPermission: () => {}, onEditProposal: () => {} }));
  expect(html).toContain(t("lawoss.client_card.title"));
  expect(html).toContain("Kallisto s.r.o.");
  expect(buttons(html)).toEqual([t("session.deny"), t("lawoss.client_card.edit"), t("session.allow_once")]);
  const without = renderToStaticMarkup(React.createElement(PermissionApprovalPanel, { permission: card, respondPermission: () => {} }));
  expect(buttons(without)).toEqual([t("session.deny"), t("session.allow_once")]);
  const other = renderToStaticMarkup(React.createElement(PermissionApprovalPanel, { permission: permission({ lawossFiles: [{ operation: "create_folder", kind: "folder", to: "A" }] }), respondPermission: () => {}, onEditProposal: () => {} }));
  expect(buttons(other)).not.toContain(t("lawoss.client_card.edit"));
});
