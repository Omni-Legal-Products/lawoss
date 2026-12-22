/**
 * LAWOSS: čisté deterministické párování datových zpráv na spisy OKF (bez Reactu).
 * Rozpozná už importované zprávy (cache nebo `VSTUPY.md`) a navrhne cílový spis podle spisové značky,
 * soudu či protistrany.
 */
import type { MatterInput, MatterOverview } from "../../../../../../lawoss/okf/read";
import { findCaseNumber } from "../../../../../../lawoss/okf/src/triage/rules.ts";
import { locateInScope, type OkfScope } from "../../okf/read-model";
import type { MailEnvelope, MailRow } from "./data-box-mail";

export type MatterCandidate = Pick<MatterOverview, "path" | "title" | "matterRef" | "court"> & {
  workspaceId?: string;
  localPath?: string;
  clientTitle?: string;
  otherParty?: string;
  intakeContent?: string;
};

/** Jen `imported` a `matter_ref` jsou jisté; ostatní důvody znamenají „možná souvisí“ a nikdy nenabízejí uložení jedním klikem. */
export type MatchReason = "imported" | "matter_ref" | "matter_ref_ambiguous" | "matter_ref_other_court" | "court_ref" | "party";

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

function compactName(value: string): string {
  return fold(value).replace(/[^\p{L}\d]+/gu, "");
}

/**
 * Vzory pro celé spisové značky z karty případu. Značka se porovnává po celých číslech a písmenech, takže
 * „2 C 4/2026“ není ve „12 C 4/2026“; číslo listu za značkou („2 C 4/2026-31“) shodě nevadí.
 */
function refPatterns(matterRef: string | undefined): RegExp[] {
  return (matterRef ?? "").split(/[,;]/).flatMap((part) => {
    const tokens = fold(part).match(/\p{L}+|\d+/gu) ?? [];
    if (tokens.length < 2 || tokens.join("").length < 4 || !tokens.some((token) => /^\d/.test(token))) return [];
    const body = tokens.map((token, index) => {
      const numeric = /^\d/.test(token);
      const separator = index === 0 ? "" : numeric && /^\d/.test(tokens[index - 1] ?? "") ? "[\\s/._-]+" : "[\\s/._-]*";
      return `${separator}${numeric ? `0*${token.replace(/^0+(?=\d)/, "")}` : token}`;
    }).join("");
    // Značka bez čísla senátu nesmí být koncem delší značky: „C 4/2026“ není „2 C 4/2026“, „2026-1“ není „4/2026-1“.
    const withSenate = /^\d/.test(tokens[0] ?? "") && /^\p{L}/u.test(tokens[1] ?? "");
    const before = withSenate ? "(?<![\\p{L}\\d])" : "(?<![\\p{L}\\d])(?<!\\d[\\s/._-]*)";
    return [new RegExp(`${before}${body}(?![\\p{L}\\d])(?!\\s*/)`, "u")];
  });
}

/** Odesílatel nebo adresát je soud, ale jiný než v kartě případu; stejnou značku mívá víc soudů. */
function fromOtherCourt(names: readonly string[], court: string | undefined): boolean {
  const expected = court ? compactName(court) : "";
  const courts = names.filter((name) => /(?:^|\s)(?:soud|sud)(?:\s|$)/.test(fold(name))).map(compactName);
  return expected.length >= 4 && courts.length > 0 && !courts.includes(expected);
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
  if (row.imported) {
    const imp = row.imported;
    const root = imp.matterPath === "";
    const target = root ? undefined : matters.find((matter) =>
      matter.workspaceId === imp.workspaceId && (matter.localPath ?? matter.path) === imp.matterPath,
    );
    // Cesta z cache je místní pro konkrétního klienta. Při jeho nedostupnosti nesmíme odhadovat náhradu.
    if (!root && !target) return [];
    return [{
      matterPath: target?.path ?? "",
      matterTitle: target?.title ?? "",
      inputId: imp.inputId,
      workspaceId: imp.workspaceId,
      ...(root ? { isClientRoot: true } : {}),
      score: 1000,
      reason: "imported",
    }];
  }

  const matches: MatterMatch[] = [];
  const refFields = [row.senderIdent, row.recipientIdent, row.senderRefNumber, row.recipientRefNumber, row.annotation]
    .filter((v): v is string => typeof v === "string" && v.length > 0);
  const foldedRefs = refFields.map(fold);
  const hasCaseNumber = refFields.some((field) => findCaseNumber(field) !== undefined);
  const names = [row.senderName, row.recipientName].filter((v): v is string => Boolean(v));
  const partiesText = fold([row.senderName, row.recipientName, row.annotation].filter(Boolean).join(" "));
  const sendersText = fold(names.join(" "));

  for (const matter of matters) {
    const identity = {
      matterPath: matter.path,
      matterTitle: matter.title,
      ...(matter.workspaceId ? { workspaceId: matter.workspaceId } : {}),
    };
    const intakeInputId = findIntakeInputId(matter.intakeContent, row.id);
    if (intakeInputId) {
      matches.push({ ...identity, inputId: intakeInputId, score: 1000, reason: "imported" });
      continue;
    }

    if (refPatterns(matter.matterRef).some((pattern) => foldedRefs.some((field) => pattern.test(field)))) {
      const otherCourt = fromOtherCourt(names, matter.court);
      matches.push(otherCourt
        ? { ...identity, score: 90, reason: "matter_ref_other_court" }
        : { ...identity, score: 100, reason: "matter_ref" });
      continue;
    }

    // Zpráva s jinou spisovou značkou do případu nepatří, ani když sedí soud nebo jméno.
    if (hasCaseNumber && matter.matterRef && findCaseNumber(matter.matterRef)) continue;

    const courtFold = matter.court ? fold(matter.court) : "";
    if (courtFold.length >= 4 && sendersText.includes(courtFold) && (row.senderRefNumber || row.recipientRefNumber)) {
      matches.push({ ...identity, score: 80, reason: "court_ref" });
      continue;
    }

    const partyNeedles = [matter.otherParty, matter.clientTitle].filter((v): v is string => typeof v === "string" && fold(v).length >= 4).map(fold);
    const titleNeedle = fold(matter.title);
    if (partyNeedles.some((needle) => partiesText.includes(needle)) || (titleNeedle.length >= 5 && partiesText.includes(titleNeedle))) {
      matches.push({ ...identity, score: 60, reason: "party" });
    }
  }

  const imported = matches.filter((match) => match.reason === "imported");
  if (imported.length > 0) return imported;
  const byRef = matches.filter((match) => match.reason === "matter_ref");
  if (byRef.length > 1) {
    for (const match of byRef) match.reason = "matter_ref_ambiguous";
  }
  return matches.sort((a, b) => (b.score - a.score) || a.matterTitle.localeCompare(b.matterTitle));
}

/** Případ, do kterého lze nabídnout uložení jedním klikem: celá spisová značka sedí právě na jeden případ. */
export function certainMatch(matches: readonly MatterMatch[]): MatterMatch | null {
  const byRef = matches.filter((match) => match.reason === "matter_ref");
  return byRef.length === 1 ? byRef[0] ?? null : null;
}

export const isPossibleMatch = (match: MatterMatch): boolean => match.reason !== "imported" && match.reason !== "matter_ref";

export function messagesForMatter(
  messages: readonly MailRow[],
  matter: MatterCandidate,
  candidates: readonly MatterCandidate[],
): Array<{ row: MailRow; match: MatterMatch }> {
  const matched: Array<{ row: MailRow; match: MatterMatch }> = [];
  for (const row of messages) {
    // Rychle vyloučíme nesouvisející zprávy. O jistotě shody rozhoduje vždy celý přehled.
    if (candidates.length > 1 && matchMessageToMatters(row, [matter]).length === 0) continue;
    const hit = matchMessageToMatters(row, candidates).find((match) =>
      !match.isClientRoot && match.workspaceId === matter.workspaceId && match.matterPath === matter.path,
    );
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
