/**
 * LAWOSS: karta, keď chce asistent zmeniť priamo originál dokumentu Word, ktorý advokát nemá otvorený
 * (`inapp_documents_open` s `edit_original`, povolenie `lawoss_word_original`). O origináli rozhoduje advokát, nie
 * model: karta sa pýta vždy, aj v YOLO, a „povoliť pre chat“ nemá (`always: []`).
 */
import type { PendingPermission } from "@/app/types";
import { t } from "@/i18n";
import type { FileOperationDetails } from "./file-operation-card";

function originalPath(metadata: Record<string, unknown>): string | null {
  const raw: unknown = metadata.lawossWordOriginal;
  const path: unknown = raw && typeof raw === "object" ? Reflect.get(raw, "path") : null;
  return typeof path === "string" && path.trim() ? path.trim() : null;
}

/** The card's readable content, or `null` when the request is not about a Word original. */
export function wordOriginalCard(metadata: Record<string, unknown>): { title: string; message: string; permissionLabel: string; scopeLabel: string; scopeValue: string; details: FileOperationDetails } | null {
  const path = originalPath(metadata);
  if (!path) return null;
  return {
    title: t("lawoss.word_original.title"),
    message: t("lawoss.word_original.message"),
    permissionLabel: t("lawoss.word_original.permission_label"),
    scopeLabel: t("lawoss.word_original.scope"),
    scopeValue: path,
    details: { reason: null, lines: [path] },
  };
}

/**
 * A plain refusal ends the assistant's turn. Here "Deny" means "not in the original", as the card says, so the reply
 * carries that to the model and it goes on with a copy. Nothing for any other card.
 */
export function wordOriginalRefusal(permission: Pick<PendingPermission, "metadata">, reply: "once" | "always" | "reject"): { message: string } | undefined {
  if (reply !== "reject" || !originalPath(Object(permission.metadata))) return undefined;
  return { message: "The user does not want the original file changed. Call inapp_documents_open again with the same path, without edit_original, and with copy_to set to <same folder>/<name>.redlined.docx (or the next free name), then make the requested changes in that copy and tell the user where it is." };
}
