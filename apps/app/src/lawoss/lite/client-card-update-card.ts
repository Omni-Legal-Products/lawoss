/**
 * LAWOSS (test 19. 12. 2026): karta nástroja `lawoss_client_card_update`. Po overení klienta v registri sa advokát
 * nemá písať „áno“: zmenu karty klienta schváli kartou, ktorá ukáže každé pole ako „pôvodná → nová“ hodnota tak, ako ju
 * pripravil server v `metadata.lawossClientCard` (povolenie `lawoss_client_card`, pýta sa vždy, aj v YOLO; `always: []`).
 * „Upraviť“ kartu zamietne a do poľa správy vloží začiatok pokynu na úpravu návrhu (`client-card-edit-action.tsx`).
 */
import { t } from "@/i18n";
import type { FileOperationDetails } from "./file-operation-card";

type Row = { field: string; before: string; after: string };

const FIELD_KEYS: Record<string, string> = {
  legal_name: "lawoss.lite.id_legal_name", ico: "lawoss.lite.id_number", identifier: "lawoss.lite.id_number",
  address: "lawoss.lite.id_address", acts_by: "lawoss.lite.id_acts_by", contact: "lawoss.lite.id_contact",
  client_type: "lawoss.client_card.field_client_type", country: "lawoss.client_card.field_country",
  registry_status: "lawoss.client_card.field_registry_status", registry_source: "lawoss.client_card.field_registry_source",
  registry_retrieved_at: "lawoss.client_card.field_registry_retrieved_at", registry_note: "lawoss.client_card.field_registry_note",
};
const VALUE_KEYS: Record<string, Record<string, string>> = {
  client_type: { po: "lawoss.lite.id_type_po", fo: "lawoss.lite.id_type_fo", "fo-podnikatel": "lawoss.lite.id_type_szco", iny: "lawoss.lite.id_type_other" },
  registry_status: { verified: "lawoss.client_card.status_verified", unverified: "lawoss.client_card.status_unverified" },
};

const LIMIT = 300;
const text = (value: unknown): string | null => typeof value === "string" ? value : null;
const shown = (field: string, value: string) => {
  const key = VALUE_KEYS[field]?.[value];
  const readable = key ? t(key) : value;
  return readable.length > LIMIT ? `${readable.slice(0, LIMIT).trimEnd()}…` : readable;
};

function clientCardRows(metadata: Record<string, unknown>): Row[] | null {
  const raw: unknown = metadata.lawossClientCard;
  if (!raw || typeof raw !== "object") return null;
  const changes: unknown = Reflect.get(raw, "changes");
  if (!Array.isArray(changes) || !changes.length) return null;
  const rows = changes.flatMap((change: unknown): Row[] => {
    if (!change || typeof change !== "object") return [];
    const field = text(Reflect.get(change, "field")), before = text(Reflect.get(change, "before")), after = text(Reflect.get(change, "after"));
    return field && FIELD_KEYS[field] && before !== null && after !== null ? [{ field, before, after }] : [];
  });
  // A row the app cannot read could hide a change: no readable card then, the generic card shows the raw request.
  return rows.length === changes.length ? rows : null;
}

/** Is this the client card's approval request? (The panel offers "Edit" only there.) */
export const isClientCardRequest = (metadata: Record<string, unknown> | undefined): boolean => Boolean(metadata && clientCardRows(metadata));

function line(row: Row): string {
  const field = t(FIELD_KEYS[row.field] ?? row.field);
  if (!row.before) return t("lawoss.client_card.line_added", undefined, { field, after: shown(row.field, row.after) });
  if (!row.after) return t("lawoss.client_card.line_cleared", undefined, { field, before: shown(row.field, row.before) });
  return t("lawoss.client_card.line_changed", undefined, { field, before: shown(row.field, row.before), after: shown(row.field, row.after) });
}

/** The card's readable content, or `null` when the request is not from `lawoss_client_card_update`. */
export function clientCardUpdateCard(metadata: Record<string, unknown>): { title: string; message: string; permissionLabel: string; scopeLabel: string; scopeValue: string; details: FileOperationDetails } | null {
  const rows = clientCardRows(metadata);
  if (!rows) return null;
  const lines = rows.map(line);
  return {
    title: t("lawoss.client_card.title"),
    message: t("lawoss.client_card.message"),
    permissionLabel: t("lawoss.client_card.permission_label"),
    scopeLabel: t("lawoss.client_card.scope"),
    scopeValue: lines.join("\n"),
    details: { reason: null, lines },
  };
}
