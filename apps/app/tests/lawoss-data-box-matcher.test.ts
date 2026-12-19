import { expect, test } from "bun:test";
import { candidatesFromOverview, matchMessageToMatters, messagesForMatter, prefillFromMatterAndMessages } from "../src/lawoss/domains/integrations/data-box-matcher";
import type { MailRow } from "../src/lawoss/domains/integrations/data-box-mail";

function makeRow(id: string, overrides: Partial<MailRow> = {}): MailRow {
  return {
    id,
    annotation: "Usnesení",
    senderName: "Okresní soud Praha-západ",
    senderBoxId: "soud001",
    senderAddress: null,
    senderType: 10,
    recipientName: "Advokát",
    recipientBoxId: "adv0001",
    recipientAddress: null,
    senderRefNumber: null,
    senderIdent: null,
    recipientRefNumber: null,
    recipientIdent: null,
    toHands: null,
    personalDelivery: false,
    allowSubstDelivery: true,
    legalTitle: null,
    deliveryTime: "2026-12-10T10:00:00.000+01:00",
    acceptanceTime: null,
    status: 5,
    statusText: null,
    messageType: "V",
    largeVolume: false,
    attachmentSizeKb: 10,
    local: { read: false, process: "nevyrizeno" },
    ...overrides,
  };
}

test("matchMessageToMatters prioritizes imported cache and VSTUPY.md, then matterRef, court, and party", () => {
  const matters = [
    { path: "Klienti/Novak/Spisy/2026-001", title: "Novák vs. Dvořák", matterRef: "10 C 12/2026", court: "Okresní soud Praha-západ", clientTitle: "Petr Novák", otherParty: "Karel Dvořák" },
    { path: "Klienti/Svoboda/Spisy/2026-002", title: "Svoboda s.r.o.", matterRef: "55 ICm 99/2026", intakeContent: "| IN-004 | 2026-12-10 | datová schránka | `00_K_zarazeni/IN-004/DS-9002.zfo` | pending |" },
  ];

  const byRef = matchMessageToMatters(makeRow("9001", { senderRefNumber: "10 C 12/2026-18" }), matters);
  expect(byRef[0]).toMatchObject({ matterPath: "Klienti/Novak/Spisy/2026-001", reason: "matter_ref", score: 100 });

  const byIntake = matchMessageToMatters(makeRow("9002", { senderName: "Jiný soud" }), matters);
  expect(byIntake[0]).toMatchObject({ matterPath: "Klienti/Svoboda/Spisy/2026-002", reason: "imported", inputId: "IN-004", score: 1000 });

  const byCache = matchMessageToMatters(makeRow("9003", { imported: { workspaceId: "ws1", matterPath: "Klienti/Novak/Spisy/2026-001", inputId: "IN-009" } }), matters);
  expect(byCache[0]).toMatchObject({ reason: "imported", inputId: "IN-009", score: 1000 });

  const byParty = matchMessageToMatters(makeRow("9004", { senderName: "JUDr. Karel Dvořák", annotation: "Výzva" }), matters);
  expect(byParty[0]).toMatchObject({ matterPath: "Klienti/Novak/Spisy/2026-001", reason: "party", score: 60 });
});

test("messagesForMatter and prefillFromMatterAndMessages select matched mail and counterparty refs", () => {
  const matter = { path: "Spisy/A", title: "Žaloba Alfa", matterRef: "21 C 4/2026", court: "Městský soud v Brně" };
  const rows = [
    makeRow("1", { senderBoxId: "brno123", senderRefNumber: "21 C 4/2026-15", senderIdent: "MSBR-4-2026", deliveryTime: "2026-12-11T09:00:00Z" }),
    makeRow("2", { senderBoxId: "other99", senderRefNumber: "99 C 1/2020", senderName: "Okresní soud v Chebu" }),
  ];
  const matched = messagesForMatter(rows, matter);
  expect(matched).toHaveLength(1);
  expect(matched[0]?.row.id).toBe("1");

  const prefill = prefillFromMatterAndMessages(matter, matched);
  expect(prefill).toEqual({
    recipient: "brno123",
    refs: {
      naseSpisovaZnacka: "21 C 4/2026",
      vaseSpisovaZnacka: "MSBR-4-2026",
      vaseCisloJednaci: "21 C 4/2026-15",
    },
  });
});

test("candidatesFromOverview enriches matter candidates from MatterInput", () => {
  const c = candidatesFromOverview(
    [{ path: "Spis/1", title: "Test", deadlines: [], openTasks: [], counts: { records: 0, evidence: 0, subjects: 0 } }],
    [{ path: "Spis/1", records: [{ id: "r1", type: "subject", title: "Protistrana s.r.o.", status: "active", role: "counterparty" } as never], clientTitle: "Klient a.s.", intake: "x" }],
  );
  expect(c[0]).toMatchObject({ clientTitle: "Klient a.s.", otherParty: "Protistrana s.r.o.", intakeContent: "x" });
});

test("matchMessageToMatters matches multi-client workspaceId+localPath and client-folder imports", () => {
  const multiClientMatters = [
    {
      path: "Klient A/Spisy/2026-12 Osobní",
      localPath: "Spisy/2026-12 Osobní",
      workspaceId: "ws_a",
      title: "Osobní",
    },
    {
      path: "Klient B/Spisy/2026-12 Osobní",
      localPath: "Spisy/2026-12 Osobní",
      workspaceId: "ws_b",
      title: "Osobní B",
    },
  ];
  const byWorkspaceAndLocal = matchMessageToMatters(
    makeRow("9010", { imported: { workspaceId: "ws_a", matterPath: "Spisy/2026-12 Osobní", inputId: "IN-001" } }),
    multiClientMatters,
  );
  expect(byWorkspaceAndLocal[0]).toMatchObject({
    matterPath: "Klient A/Spisy/2026-12 Osobní",
    matterTitle: "Osobní",
    inputId: "IN-001",
    workspaceId: "ws_a",
    reason: "imported",
  });

  const byClientRoot = matchMessageToMatters(
    makeRow("9011", { imported: { workspaceId: "ws_b", matterPath: "", inputId: "IN-002" } }),
    multiClientMatters,
  );
  expect(byClientRoot[0]).toMatchObject({
    matterPath: "",
    inputId: "IN-002",
    workspaceId: "ws_b",
    isClientRoot: true,
    reason: "imported",
  });
});
