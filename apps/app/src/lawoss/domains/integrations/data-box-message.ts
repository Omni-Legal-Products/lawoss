import { LegalworkServerError, type LegalworkWorkspaceDirectoryList } from "@/app/lib/legalwork-server";

export type DataBoxMessage = {
  spis: string;
  prijemce: string;
  vec: string;
  prilohy: string[];
  naseCisloJednaci?: string;
  naseSpisovaZnacka?: string;
  vaseCisloJednaci?: string;
  vaseSpisovaZnacka?: string;
  kRukam?: string;
  doVlastnichRukou?: boolean;
};

const refusalLabels = {
  data_box_recipient_not_found: "lawoss.datove_schranky.refused_recipient",
  data_box_postal_messages_refused: "lawoss.datove_schranky.refused_postal",
  data_box_too_large: "lawoss.datove_schranky.refused_size",
  data_box_attachment_empty: "lawoss.datove_schranky.refused_attachment",
  data_box_attachment_format: "lawoss.datove_schranky.refused_attachment",
  data_box_attachment_names: "lawoss.datove_schranky.refused_attachment",
  data_box_attachment_link: "lawoss.datove_schranky.refused_changed",
  data_box_attachment_outside: "lawoss.datove_schranky.refused_changed",
  data_box_attachment_missing: "lawoss.datove_schranky.refused_changed",
  data_box_attachment_forbidden: "lawoss.datove_schranky.refused_changed",
  host_decision_stale: "lawoss.datove_schranky.refused_changed",
  data_box_send_denied: "lawoss.datove_schranky.refused_decision",
  data_box_sign_in_denied: "lawoss.datove_schranky.refused_decision",
  host_decision_unavailable: "lawoss.datove_schranky.refused_decision",
} as const;
type RefusalLabel = (typeof refusalLabels)[keyof typeof refusalLabels];
const refusalLabel = (code: string) => Object.entries(refusalLabels).find(([key]) => key === code)?.[1];
export type DataBoxSendResult =
  | { state: "sent"; id: string; recordProblem: boolean }
  | { state: "unknown" }
  | { state: "not-sent"; reason?: RefusalLabel };
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const nullableText = (value: unknown) => value === null || typeof value === "string";

export async function confirmedDataBoxSend(send: () => Promise<unknown>): Promise<DataBoxSendResult> {
  try {
    const receipt = await send();
    const record = object(receipt) ? receipt.record : null;
    if (
      object(receipt) &&
      receipt.state === "sent" &&
      typeof receipt.messageId === "string" &&
      /^[0-9]{1,20}$/.test(receipt.messageId) &&
      object(record) &&
      nullableText(record.note) &&
      nullableText(record.signedCopy) &&
      nullableText(record.problem)
    ) {
      return { state: "sent", id: receipt.messageId, recordProblem: record.problem !== null };
    }
  } catch (error) {
    if (
      error instanceof LegalworkServerError &&
      object(error.details) &&
      error.details.delivery === "not_sent"
    )
      return { state: "not-sent", reason: refusalLabel(error.code) };
  }
  return { state: "unknown" };
}

export function caseAttachmentEntries(
  list: LegalworkWorkspaceDirectoryList,
  matter: string,
  directory: string,
) {
  if (
    list.enforcedWithin !== matter ||
    list.path !== directory ||
    (matter && directory !== matter && !directory.startsWith(matter + "/"))
  )
    throw new Error("case_folder_changed");
  return list.entries.filter(
    (entry) =>
      (entry.kind === "file" || entry.kind === "dir") &&
      Boolean(entry.name) &&
      entry.name !== "." &&
      entry.name !== ".." &&
      !/[\\/:\x00-\x1f]/.test(entry.name) &&
      entry.path === (directory ? directory + "/" : "") + entry.name,
  );
}
