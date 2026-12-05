/**
 * LAWOSS koord. #115 (B): karta nástroja `lawoss_office_memory_write`. Pravidlo alebo poučenie (L1) či právny prameň (L3)
 * číta každý klient kancelárie a jeho história hovorí, kto ho schválil. Preto sa karta pýta vždy, aj v YOLO a nad `*` allow
 * (povolenie `lawoss_office_memory_approve`, `officeMemoryRules` na serveri), „povoliť pre chat“ nemá (`always: []`) a meno
 * schvaľujúceho ukazuje tak, ako ho server vzal z profilu advokáta (`metadata.lawossOfficeMemory.approver`), nie od agenta.
 */
import { t } from "@/i18n";
import type { FileOperationDetails } from "./file-operation-card";
import { projectionLines } from "./memory-write-card";

type OfficeMemory = { target: string; layer: "L1" | "L3"; kind: "create" | "update"; title: string; truth: string; previousTruth?: string;
  history: string[]; fields: string[]; reason?: string; approver: string; projections: string[] };

const strings = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? value : null;
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

function officeMemory(metadata: Record<string, unknown>): OfficeMemory | null {
  const raw: unknown = metadata.lawossOfficeMemory;
  if (!raw || typeof raw !== "object") return null;
  const target = text(Reflect.get(raw, "target")), approver = text(Reflect.get(raw, "approver")), title = Reflect.get(raw, "title");
  const layer: unknown = Reflect.get(raw, "layer"), kind: unknown = Reflect.get(raw, "kind"), truth: unknown = Reflect.get(raw, "truth");
  const history = strings(Reflect.get(raw, "history")), fields = strings(Reflect.get(raw, "fields"));
  if (!target || !approver || typeof title !== "string" || typeof truth !== "string" || !history || !fields) return null;
  if ((layer !== "L1" && layer !== "L3") || (kind !== "create" && kind !== "update")) return null;
  const previous: unknown = Reflect.get(raw, "previousTruth"), reason = text(Reflect.get(raw, "reason"));
  return { target, layer, kind, title, truth, history, fields, approver, projections: strings(Reflect.get(raw, "projections")) ?? [],
    ...(typeof previous === "string" ? { previousTruth: previous } : {}), ...(reason ? { reason } : {}) };
}

/** The card's readable content, or `null` when the request is not from `lawoss_office_memory_write`. */
export function officeMemoryCard(metadata: Record<string, unknown>): { title: string; message: string; permissionLabel: string; scopeLabel: string; scopeValue: string; details: FileOperationDetails } | null {
  const write = officeMemory(metadata);
  if (!write) return null;
  const rule = write.layer === "L1";
  const head = [
    t(rule ? "lawoss.office_memory.kind_rule" : "lawoss.office_memory.kind_source"),
    t("lawoss.office_memory.approver", undefined, { name: write.approver }),
    t("lawoss.memory_write.file", undefined, { path: write.target }),
    ...projectionLines(write.projections),
    t(write.kind === "create" ? "lawoss.memory_write.record_new" : "lawoss.memory_write.record_change", undefined, { title: write.title }),
  ];
  const body = t("lawoss.memory_write.text", undefined, { text: write.truth });
  const added = [...write.history.map((value) => t("lawoss.memory_write.history", undefined, { text: value })),
    ...write.fields.map((value) => t(write.kind === "create" ? "lawoss.memory_write.field_new" : "lawoss.memory_write.field", undefined, { text: value }))];
  return {
    title: t(rule ? "lawoss.office_memory.title_rule" : "lawoss.office_memory.title_source"),
    message: t("lawoss.office_memory.message", undefined, { name: write.approver }),
    permissionLabel: t("lawoss.office_memory.permission_label"),
    scopeLabel: t("lawoss.memory_write.scope"),
    scopeValue: [...head, body, ...added].join("\n"),
    details: {
      reason: write.reason ? t("lawoss.files.reason", undefined, { text: write.reason }) : null,
      lines: [...head, ...(write.previousTruth === undefined ? [] : [t("lawoss.memory_write.previous", undefined, { text: write.previousTruth })]), body, ...added],
    },
  };
}
