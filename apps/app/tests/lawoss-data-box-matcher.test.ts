import { expect, test } from "bun:test";
import { candidatesFromOverview, certainMatch, isPossibleMatch, matchMessageToMatters, messagesForMatter, prefillFromMatterAndMessages } from "../src/lawoss/domains/integrations/data-box-matcher";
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
    { workspaceId: "ws1", path: "Klienti/Novak/Spisy/2026-001", title: "Novák vs. Dvořák", matterRef: "10 C 12/2026", court: "Okresní soud Praha-západ", clientTitle: "Petr Novák", otherParty: "Karel Dvořák" },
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
    makeRow("1", { senderName: matter.court, senderBoxId: "brno123", senderRefNumber: "21 C 4/2026-15", senderIdent: "MSBR-4-2026", deliveryTime: "2026-12-11T09:00:00Z" }),
    makeRow("2", { senderBoxId: "other99", senderRefNumber: "99 C 1/2020", senderName: "Okresní soud v Chebu" }),
  ];
  const matched = messagesForMatter(rows, matter, [matter]);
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

const praha = { path: "Novak/2026-1", title: "Novák - náhrada škody", matterRef: "2 C 4/2026", court: "Okresní soud Praha-východ" };
const best = (row: Partial<MailRow>, matters = [praha]) => matchMessageToMatters(makeRow("9100", row), matters)[0]?.reason ?? null;

test("a message from another case is not matched by a partial case number or by the same court (#767)", () => {
  expect(best({ senderRefNumber: "12 C 4/2026", senderName: "Krajský soud v Brně" })).toBeNull();
  expect(best({ senderRefNumber: "30 T 99/2025", senderName: "Okresní soud Praha-východ" })).toBeNull();
  expect(best({ senderRefNumber: "2 C 4/2026-31", senderName: "Okresní soud Praha-východ" })).toBe("matter_ref");
  expect(best({ annotation: "Usnesení sp. zn. 2C 4/2026", senderName: "Okresní soud Praha - východ" })).toBe("matter_ref");
  expect(best({ senderRefNumber: "2 C 4/20261" })).toBeNull();
  expect(best({ senderRefNumber: "2 C 14/2026" })).toBeNull();
});

test("a reference without a senate number is not found inside a longer case number", () => {
  const matter = (matterRef: string) => [{ path: "a", title: "Věc", matterRef }];
  expect(best({ senderRefNumber: "2 C 4/2026" }, matter("C 4/2026") as never)).toBeNull();
  expect(best({ senderRefNumber: "2 C 4/2026-1" }, matter("2026-001") as never)).toBeNull();
  expect(best({ recipientRefNumber: "2026-001" }, matter("2026-001") as never)).toBe("matter_ref");
  expect(best({ senderRefNumber: "012 EX 345/26-7" }, matter("12 EX 345/26") as never)).toBe("matter_ref");
  expect(best({ senderRefNumber: "15 Co 3/2026" }, matter("2 C 4/2026, 15 Co 3/2026") as never)).toBe("matter_ref");
});

test("only one full case number match offers one-click saving; court, name and another court are possible matches", () => {
  const one = matchMessageToMatters(makeRow("1", { senderRefNumber: "2 C 4/2026", senderName: "Okresní soud Praha-východ" }), [praha]);
  expect(certainMatch(one)?.matterPath).toBe(praha.path);
  const twin = { ...praha, path: "Jiny/2026-2" };
  expect(certainMatch(matchMessageToMatters(makeRow("1", { senderRefNumber: "2 C 4/2026", senderName: "Okresní soud Praha-východ" }), [praha, twin]))).toBeNull();

  for (const [row, reason] of [
    [{ senderRefNumber: "2 C 4/2026", senderName: "Okresní soud v Chebu" }, "matter_ref_other_court"],
    [{ senderRefNumber: "Spr 12", senderName: "Okresní soud Praha-východ" }, "court_ref"],
    [{ senderName: "Finanční úřad", annotation: "Výzva Novák - náhrada škody" }, "party"],
  ] as const) {
    const matches = matchMessageToMatters(makeRow("1", row), [praha]);
    expect(matches[0]?.reason).toBe(reason);
    expect(matches.every(isPossibleMatch)).toBe(true);
    expect(certainMatch(matches)).toBeNull();
  }
});

test("a message saved into another case is not listed under this one", () => {
  const imported = { workspaceId: "ws1", matterPath: "Jiny/2026-2", inputId: "IN-001" };
  const target = { ...praha, workspaceId: imported.workspaceId };
  expect(messagesForMatter([makeRow("1", { imported })], target, [target])).toEqual([]);
  expect(messagesForMatter([makeRow("1", { imported: { ...imported, matterPath: "" } })], target, [target])).toEqual([]);
  expect(messagesForMatter([makeRow("1", { imported: { ...imported, matterPath: target.path } })], target, [target])[0]?.match.reason).toBe("imported");
});

test("a cached client association outranks a matching path and reference under another client", () => {
  const selected = { ...praha, workspaceId: "ws_b", localPath: "Spisy/001", path: "Spisy/001" };
  const row = makeRow("1", {
    senderRefNumber: praha.matterRef, senderName: praha.court,
    imported: { workspaceId: "ws_a", matterPath: selected.localPath, inputId: "IN-001" },
  });
  expect(matchMessageToMatters(row, [selected])).toEqual([]);
  expect(messagesForMatter([row], selected, [selected])).toEqual([]);
});

test("numbered court names must match the complete district in both directions", () => {
  const one = { ...praha, court: "Obvodní soud pro Prahu 1" };
  const ten = { ...praha, court: "Obvodní soud pro Prahu 10" };
  for (const [source, candidate] of [[one, ten], [ten, one]] as const) {
    const row = makeRow("1", { senderName: source.court, senderRefNumber: source.matterRef });
    const matches = matchMessageToMatters(row, [candidate]);
    expect(matches[0]?.reason).toBe("matter_ref_other_court");
    expect(certainMatch(matches)).toBeNull();
    expect(certainMatch(matchMessageToMatters(row, [source]))?.matterPath).toBe(source.path);
  }
});

test("neither panel offers one-click filing or a recipient when two cases share the same reference", () => {
  const cases = [praha, { ...praha, path: "Jiny/2026-2" }];
  const row = makeRow("1", { senderRefNumber: praha.matterRef, senderName: praha.court, hasZfo: true });
  for (const target of cases) {
    const matched = messagesForMatter([row], target, cases);
    expect(matched).toHaveLength(1);
    const certain = matched.filter(({ match }) => !isPossibleMatch(match));
    expect(certain).toHaveLength(0);
    expect(prefillFromMatterAndMessages(target, certain).recipient).toBeUndefined();
  }
  const unique = messagesForMatter([row], praha, [praha]);
  expect(unique[0]?.match.reason).toBe("matter_ref");
  expect(prefillFromMatterAndMessages(praha, unique).recipient).toBe(row.senderBoxId);
});
