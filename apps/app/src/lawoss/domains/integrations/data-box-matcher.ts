/**
 * LAWOSS: čisté deterministické párování datových zpráv na spisy OKF (bez Reactu).
 * Rozpozná už importované zprávy (cache nebo `VSTUPY.md`) a navrhne cílový spis podle spisové značky,
 * soudu či protistrany.
 */
import type { MatterInput, MatterOverview } from "../../../../../../lawoss/okf/read";
import { locateInScope, type OkfScope } from "../../okf/read-model";
import type { MailEnvelope, MailRow } from "./data-box-mail";

export type MatterCandidate = Pick<MatterOverview, "path" | "title" | "matterRef" | "court"> & {
  workspaceId?: string;
  localPath?: string;
  clientTitle?: string;
  otherParty?: string;
  intakeContent?: string;
};

export type MatchReason = "imported" | "matter_ref" | "court_ref" | "party";

export type MatterMatch = {
  matterPath: string;
  matterTitle: string;
  inputId?: string;
  workspaceId?: string;
  isClientRoot?: boolean;
  score: number;
  reason: MatchReason;
};

function fold(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

function compactRef(value: string): string {
  return fold(value).replace(/[\s/._-]+/g, "");
}

function findIntakeInputId(intakeContent: string | undefined, messageId: string): string | null {
  if (!intakeContent) return null;
  const pattern = new RegExp(`(?:^|[/(\`\\s])DS-(?:TEST-)?${messageId.replace(/[.]/g, "\\.")}\\.zfo(?:[)\\s\`]|$)`);
  for (const row of intakeContent.split("\n")) {
    if (!row.trim().startsWith("|")) continue;
    const cells = row.split("|").map((cell) => cell.trim());
    const id = /^IN-\d+$/.test(cells[1] ?? "") ? cells[1] : undefined;
    if (id && pattern.test(cells[4] ?? "")) return id;
  }
  return null;
}

export function candidatesFromOverview(
  matters: readonly MatterOverview[],
  inputs: readonly MatterInput[] = [],
  scope?: OkfScope | null,
): MatterCandidate[] {
  const byPath = new Map(inputs.map((input) => [input.path, input]));
  return matters.map((matter) => {
    const input = byPath.get(matter.path);
    const located = scope ? locateInScope(scope, matter.path) : null;
    const subjectParty = input?.records.find(
      (r) => r.type === "subject" && typeof r.role === "string" && /counterparty|protistrana/i.test(r.role),
    )?.title;
    const otherParty = input?.cardFrontmatter?.protistrana?.trim() || subjectParty?.trim() || undefined;
    const clientTitle = input?.clientTitle || located?.workspace.displayName || located?.workspace.name || undefined;
    return {
      path: matter.path,
      title: matter.title,
      ...(located ? { workspaceId: located.workspace.id, localPath: located.path } : {}),
      ...(matter.matterRef ? { matterRef: matter.matterRef } : {}),
      ...(matter.court ? { court: matter.court } : {}),
      ...(clientTitle ? { clientTitle } : {}),
      ...(otherParty ? { otherParty } : {}),
      ...(input?.intake ? { intakeContent: input.intake } : {}),
    };
  });
}

export function matchMessageToMatters(row: Pick<MailRow, "id" | "annotation" | "senderName" | "recipientName" | "senderRefNumber" | "senderIdent" | "recipientRefNumber" | "recipientIdent"> & Partial<Pick<MailRow, "imported">>, matters: readonly MatterCandidate[]): MatterMatch[] {
  const matches = new Map<string, MatterMatch>();

  if (row.imported) {
    const imp = row.imported;
    if (imp.matterPath === "") {
      matches.set(`client:${imp.workspaceId}`, {
        matterPath: "",
        matterTitle: "",
        inputId: imp.inputId,
        workspaceId: imp.workspaceId,
        isClientRoot: true,
        score: 1000,
        reason: "imported",
      });
    } else {
      const target = matters.find((m) => (
        m.workspaceId && imp.workspaceId
          ? m.workspaceId === imp.workspaceId && (m.localPath === imp.matterPath || m.path === imp.matterPath)
          : m.path === imp.matterPath || m.localPath === imp.matterPath
      ));
      const matchedPath = target?.path ?? imp.matterPath;
      matches.set(matchedPath, {
        matterPath: matchedPath,
        matterTitle: target?.title ?? (imp.matterPath.split("/").pop() || imp.matterPath),
        inputId: imp.inputId,
        workspaceId: imp.workspaceId,
        score: 1000,
        reason: "imported",
      });
    }
  }

  const refFields = [row.senderIdent, row.recipientIdent, row.senderRefNumber, row.recipientRefNumber, row.annotation]
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .map(compactRef);
  const partiesText = fold([row.senderName, row.recipientName, row.annotation].filter(Boolean).join(" "));
  const sendersText = fold([row.senderName, row.recipientName].filter(Boolean).join(" "));

  for (const matter of matters) {
    const intakeInputId = findIntakeInputId(matter.intakeContent, row.id);
    if (intakeInputId) {
      matches.set(matter.path, {
        matterPath: matter.path,
        matterTitle: matter.title,
        inputId: intakeInputId,
        score: 1000,
        reason: "imported",
      });
      continue;
    }

    if (matches.has(matter.path)) continue;

    const refCompact = matter.matterRef ? compactRef(matter.matterRef) : "";
    if (refCompact.length >= 4 && refFields.some((field) => field.includes(refCompact))) {
      matches.set(matter.path, { matterPath: matter.path, matterTitle: matter.title, score: 100, reason: "matter_ref" });
      continue;
    }

    const courtFold = matter.court ? fold(matter.court) : "";
    if (courtFold.length >= 4 && sendersText.includes(courtFold) && (row.senderRefNumber || row.recipientRefNumber)) {
      matches.set(matter.path, { matterPath: matter.path, matterTitle: matter.title, score: 80, reason: "court_ref" });
      continue;
    }

    const partyNeedles = [matter.otherParty, matter.clientTitle].filter((v): v is string => typeof v === "string" && fold(v).length >= 4).map(fold);
    const titleNeedle = fold(matter.title);
    if (partyNeedles.some((needle) => partiesText.includes(needle)) || (titleNeedle.length >= 5 && partiesText.includes(titleNeedle))) {
      matches.set(matter.path, { matterPath: matter.path, matterTitle: matter.title, score: 60, reason: "party" });
    }
  }

  return [...matches.values()].sort((a, b) => (b.score - a.score) || a.matterTitle.localeCompare(b.matterTitle));
}

export function messagesForMatter(
  messages: readonly MailRow[],
  matter: MatterCandidate,
): Array<{ row: MailRow; match: MatterMatch }> {
  const matched: Array<{ row: MailRow; match: MatterMatch }> = [];
  for (const row of messages) {
    const [hit] = matchMessageToMatters(row, [matter]);
    if (hit) matched.push({ row, match: hit });
  }
  return matched.sort((a, b) => {
    if (b.match.score !== a.match.score) return b.match.score - a.match.score;
    return (b.row.deliveryTime ?? "").localeCompare(a.row.deliveryTime ?? "");
  });
}

export function prefillFromMatterAndMessages(matter: MatterCandidate, matched: readonly { row: MailRow }[]): {
  recipient?: string;
  refs: { naseSpisovaZnacka?: string; vaseSpisovaZnacka?: string; vaseCisloJednaci?: string };
} {
  const refs: { naseSpisovaZnacka?: string; vaseSpisovaZnacka?: string; vaseCisloJednaci?: string } = {};
  if (matter.matterRef) refs.naseSpisovaZnacka = matter.matterRef;
  const latest = matched[0]?.row;
  const recipient = latest?.senderBoxId ?? undefined;
  if (latest?.senderIdent) refs.vaseSpisovaZnacka = latest.senderIdent;
  if (latest?.senderRefNumber) refs.vaseCisloJednaci = latest.senderRefNumber;
  return { ...(recipient ? { recipient } : {}), refs };
}
