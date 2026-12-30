import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";
import { t } from "../src/i18n";
import { ClientsView } from "../src/lawoss/lite/pages/clients-page";
import { friendlyError, TriagePreviewView, TriageTopline, TriageUndoSummary } from "../src/lawoss/domains/roztriedenie/triage-page";
import { LegalworkServerError } from "../src/app/lib/legalwork-server";
import { MAX_TRIAGE_MATTERS } from "../../../lawoss/okf/src/triage/types";
import { offersTriageEntry, plansPreview, triageApply, triageGrant, triageLink, triageTargetRoot, triagePlan, triageReplan, triageUndo, type TriageApiPath, type TriageClient, type TriagePreview, type TriageRun, type TriageStatus } from "../src/lawoss/domains/roztriedenie/api";
import { LocalModelView } from "../src/lawoss/domains/roztriedenie/local-model-panel";
import { triageLocalStart, type LocalTriageJob } from "../src/lawoss/domains/roztriedenie/api";
import { LAWOSS_ROUTES } from "../src/lawoss/shell/routes";

const BANNED = /workspace|session|skill|\bMCP\b|\bOKF\b|opencode|plugin|treeDigest|fingerprint/i;
const html = (node: ReactElement) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

/** Syntetický náhľad (vymyslené mená), tvar ako vracia /lawoss/triage/plan. */
const preview: TriagePreview = {
  id: "00000000-0000-4000-8000-000000000000", fingerprint: "a".repeat(64), runId: "triage-20261005-100000-abcdef", root: "/x/Vymysleny klient (trial 2026-10-05)", language: "sk",
  documents: 4, keepInInbox: ["d0000000000000003"], classification: { used: false, documents: 0 },
  matters: [{ key: "case-1", title: "Konanie 8C 123-2023", folder: "Spisy/2026-10 Konanie 8C 123-2023", date: "2026-10-05", dateSource: "today", kind: "contentious", caseNumber: "8C 123/2023", source: "rules", documents: 1 }],
  moves: [
    { id: "d0000000000000001", from: "odpoved.eml", to: "05_Komunikacia/odpoved.eml", size: 1, role: "correspondence", source: "rules", confidence: "high", rule: "email_file", matched: ".eml" },
    { id: "d0000000000000002", from: "Spor/Rozsudok 8C_123_2023.pdf", to: "Spisy/2026-10 Konanie 8C 123-2023/05_Komunikacia/Dolezita_posta/Rozsudok 8C_123_2023.pdf", size: 1, role: "important_mail", matter: "case-1", source: "rules", confidence: "medium", rule: "court_decision", matched: "rozsudok" },
    { id: "d0000000000000003", from: "Plnomocenstvo.pdf", to: "00_Na_zatriedenie/Plnomocenstvo.pdf", size: 1, role: "inbox", source: "user", confidence: "high" },
    { id: "d0000000000000004", from: "scan.pdf", to: "01_Podklady/scan.pdf", size: 1, role: "client_documents", source: "model", confidence: "high", reason: "Podpísaná zmluva o dielo.", truncated: true },
  ],
  stays: [{ id: "d0000000000000005", path: "00_Na_zatriedenie/x.jpg", why: "already_in_place" }],
  newFolders: 9,
};

describe("roztriedenie v appke", () => {
  test("náhľad je tabuľka pre advokáta: odkiaľ, kam, prečo, istota, nová vec", () => {
    const view = (step: "matters" | "layout") => html(<TriagePreviewView preview={preview} text={(key, params) => t(`lawoss.triage.${key}`, "sk", params)} busy={false} onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} initialStep={step} />);
    const out = view("matters") + view("layout");
    for (const label of ["Dokument", "Odkiaľ", "Kam", "Prečo", "Istota", "Nechať na zatriedenie"]) expect(out).toContain(label);
    expect(out).toContain("Komunikácia");
    expect(out).toContain("Dôležitá pošta");
    expect(out).toContain("nový prípad");
    expect(out).toContain("Spisová značka 8C 123/2023");
    expect(out).toContain("E-mailová správa (.eml)");
    expect(out).toContain("Rozhodnutie alebo písomnosť súdu podľa názvu („rozsudok“)");
    expect(out).toContain("Ponechali ste na zatriedenie");
    expect(out).toContain("Podpísaná zmluva o dielo.");
    expect(out).toContain("Model čítal skrátený text");
    expect(out).toContain("Hlavný priečinok klienta");
    expect(out).toContain("Dokumenty na presun v kópii: 4.");
    expect(out).toContain("Potvrdiť a roztriediť");
    expect(out).toContain("Už je na správnom mieste");
    expect(out).toMatch(/aria-label="Nechať na zatriedenie: Plnomocenstvo.pdf" checked=""/);
    expect(out.replace(/<[^>]+>/g, " ")).not.toMatch(BANNED);
  });
  test("texty roztriedenia sú v SK, CZ, EN a DE", () => {
    for (const locale of ["sk", "cs", "en", "de"] as const) {
      expect(t("lawoss.triage.title", locale)).not.toBe("lawoss.triage.title");
      expect(t("lawoss.triage.model_privacy", locale)).toMatch(/model|Modell/i);
    }
    expect(t("lawoss.triage.title", "cs")).toBe("Roztřídit dokumenty");
    expect(t("lawoss.triage.title", "sk")).toBe("Roztriediť dokumenty");
  });
  test("Klienti ponúknu roztriedenie vedľa novej veci a stránka má vlastnú trasu", () => {
    const out = html(<ClientsView groups={[]} locale="sk" actions={<a href={triageLink("/x/klon")}>roztriedit</a>} />);
    expect(out).toContain('href="/roztriedenie?klon=%2Fx%2Fklon"');
    expect(LAWOSS_ROUTES.some((route) => route.path === "/roztriedenie")).toBe(true);
  });
  test("klient posiela len cestu, voľby a potvrdenie odtlačku", async () => {
    const calls: [string, unknown][] = [];
    const client: TriageClient = { lawossTriage: async <T,>(path: string, body: unknown) => { calls.push([path, body]); return {} as T; } };
    await triagePlan(client, "/x/klon");
    await triagePlan(client, "/x/klon", true);
    await triageReplan(client, preview.id, ["d0000000000000001"]);
    await triageApply(client, preview);
    await triageUndo(client, "/x/klon", preview.runId);
    expect(calls).toEqual([
      ["plan", { root: "/x/klon" }],
      ["plan", { root: "/x/klon", useModel: true }],
      ["replan", { id: preview.id, keepInInbox: ["d0000000000000001"] }],
      ["apply", { id: preview.id, fingerprint: preview.fingerprint, confirm: true }],
      ["undo", { root: "/x/klon", runId: preview.runId, confirm: true }],
    ]);
  });
});

test("grant posiela root a potvrdenie", async () => {
  const calls: { path: string; body: unknown }[] = [];
  const client: TriageClient = { lawossTriage: async <T,>(path: TriageApiPath, body: unknown): Promise<T> => { calls.push({ path, body }); return { granted: true, root: "/k" } as T; } };
  expect(await triageGrant(client, "/k")).toEqual({ granted: true, root: "/k" });
  expect(calls).toEqual([{ path: "grant", body: { root: "/k", confirm: true } }]);
});

test("po vrátení na mieste sa ukážu ponechané dokumenty", () => {
  const out = html(<TriageUndoSummary text={(key, params) => `${key}${params ? JSON.stringify(params) : ""}`} result={{ status: "undone", runId: "triage-20261008-100000-abcdef", restored: 3, removed: 2, kept: ["05_Komunikacia/odpoved.eml"] }} />);
  expect(out).toContain("undo_restored{&quot;count&quot;:3}");
  expect(out).toContain("05_Komunikacia/odpoved.eml");
});

test("kľúče pre priečinok na mieste existujú vo všetkých jazykoch", () => {
  for (const locale of ["sk", "cs", "en", "de"] as const) {
    for (const key of ["undo_restored", "undo_kept", "not_reorganizable", "in_place_title", "organize_okf", "confirm_note_in_place", "nothing_in_place", "undo_question_in_place", "model_privacy_in_place"]) {
      expect(t(`lawoss.triage.${key}`, locale, { count: 3 })).not.toBe(`lawoss.triage.${key}`);
    }
    expect(t("lawoss.triage.undo_restored", locale, { count: 3 })).toContain("3");
  }
});

test("existujúci priečinok veci bez karty sa v náhľade nehlási ako vec zo spisovej značky (test 16. 10. 2026, N2)", () => {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
  const adopted: TriagePreview = { ...preview, matters: [{ key: "existing-1", title: "Kupa haly Senec", folder: "Kupa haly Senec", date: "2026-10-16", dateSource: "today", kind: "non_contentious", source: "folder", documents: 3 }] };
  const out = html(<TriagePreviewView preview={adopted} text={text} busy={false} inPlace onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} />);
  expect(out).toContain("Kupa haly Senec");
  expect(out).toContain(text("matter_from_folder"));
  expect(out).not.toContain(text("matter_from_rules"));
  for (const locale of ["sk", "cs", "en", "de"] as const) expect(t("lawoss.triage.matter_from_folder", locale)).not.toBe("lawoss.triage.matter_from_folder");
});

test("model sa ponúka aj v priečinku klienta na mieste (MČ 16. 12. 2026, mení spec #92)", () => {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
  const ready: TriagePreview = { ...preview, proposal: { state: "ready", file: ".lawoss/triage/navrh.json", documents: 2, matters: 1 }, classification: { used: true, documents: 2 } };
  const panel = <section data-testid="model-panel">panel modelu</section>;
  const inPlace = html(<TriagePreviewView preview={ready} text={text} busy={false} inPlace onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} model={panel} />);
  expect(inPlace).toContain("panel modelu");
  expect(inPlace).toContain(text("model_use"));
  expect(inPlace).toContain(text("model_rules_only"));
  const trial = html(<TriagePreviewView preview={ready} text={text} busy={false} onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} model={panel} />);
  expect(trial).toContain("panel modelu");
  expect(trial).toContain(text("model_use"));
});

test("priečinok na mieste nehovorí o klone", () => {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
  const out = html(<TriagePreviewView preview={preview} text={text} busy={false} inPlace onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} initialStep="layout" />);
  expect(out).toContain("Dokumenty sa presunú priamo vo vašom priečinku. Presun sa dá vrátiť na stránke Roztriedenie.");
  expect(out).not.toMatch(/klon/i);
  const empty = html(<TriagePreviewView preview={{ ...preview, documents: 0, moves: [] }} text={text} busy={false} inPlace onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} />);
  expect(empty).toContain("V priečinku nie je čo usporiadať.");
  expect(t("lawoss.triage.undo_question_in_place", "cs")).toBe("Vrátit dokumenty na původní místa? Dokumenty, které jste mezitím změnili, zůstanou na novém místě.");
  expect(t("lawoss.triage.model_privacy_in_place", "sk")).toBe("Model uvidí názvy a obsah dokumentov tohto klienta.");
});

describe("vstup do roztriedenia aj pri usporiadaní na mieste (D1 9. 10.)", () => {
  test("cieľ: odkaz, potom skúšobný klon, potom aktívny klient", () => {
    expect(triageTargetRoot({ param: "/a", trialRoot: "/b", activeRoot: "/c" })).toBe("/a");
    expect(triageTargetRoot({ trialRoot: "/b", activeRoot: "/c" })).toBe("/b");
    expect(triageTargetRoot({ trialRoot: null, activeRoot: "/c" })).toBe("/c");
    expect(triageTargetRoot({})).toBeNull();
  });
  test("vstup sa ukáže klientovi so súhlasom na mieste, nie klientovi bez neho", () => {
    expect(offersTriageEntry({ trial: true, mode: "in_place", root: "/c", runs: [] })).toBe(true);
    expect(offersTriageEntry({ trial: true, mode: "trial", root: "/b", runs: [] })).toBe(true);
    expect(offersTriageEntry({ trial: false, runs: [] })).toBe(false);
    expect(offersTriageEntry(null)).toBe(false);
  });
});

describe("štítok stránky roztriedenia podľa režimu (D1 9. 10.)", () => {
  const text = (key: string) => t(`lawoss.triage.${key}`, "sk");
  test("usporiadanie na mieste nehovorí o skúšobnom klone", () => {
    const markup = html(<TriageTopline text={text} root="/x/Samostatný klient" inPlace />);
    expect(markup).toContain("Priečinok klienta");
    expect(markup).not.toContain("klon");
    expect(markup).toContain("Samostatný klient");
  });
  test("skúšobná kópia ostáva označená ako kópia", () => {
    expect(html(<TriageTopline text={text} root="/x/Klient (trial 2026-10-05)" inPlace={false} />)).toContain("Kópia");
  });
});

test("spotrebovaný súhlas na mieste nežiada náhľad, skúšobný klon áno (rozhodnutie MČ 12. 10.)", () => {
  expect(plansPreview({ trial: true, mode: "in_place", root: "/x/K", canPlan: true, runs: [] })).toBe(true);
  expect(plansPreview({ trial: true, mode: "in_place", root: "/x/K", canPlan: false, runs: [] })).toBe(false);
  expect(plansPreview({ trial: true, mode: "trial", root: "/x/K (trial)", runs: [] })).toBe(true);
  expect(plansPreview({ trial: false, runs: [] })).toBe(false);
  for (const locale of ["sk", "cs", "en", "de"] as const) {
    expect(t("lawoss.triage.in_place_used", locale)).not.toBe("lawoss.triage.in_place_used");
    expect(t("lawoss.triage.in_place_again", locale)).not.toBe("lawoss.triage.in_place_again");
  }
  expect(t("lawoss.triage.in_place_used", "sk")).toContain("Usporiadať podľa OKF");
});

describe("vrátenie po novom súhlase (rozhodnutie MČ 13. 10. 2026)", () => {
  const run = (runId: string, state: TriageRun["state"] = "applied") => ({ runId, createdAt: "2026-10-13T10:00:00Z", state, moves: 3, matters: 1 });
  test("na mieste sa ponúkne len beh, na ktorý sa spotreboval súhlas", async () => {
    const { undoableRun } = await import("../src/lawoss/domains/roztriedenie/api");
    const runs = [run("triage-20261013-110000-bbbbbb"), run("triage-20261013-100000-aaaaaa")];
    expect(undoableRun({ trial: true, mode: "in_place", root: "/k", canPlan: false, undoRunId: "triage-20261013-110000-bbbbbb", runs })?.runId).toBe("triage-20261013-110000-bbbbbb");
    expect(undoableRun({ trial: true, mode: "in_place", root: "/k", canPlan: true, runs })).toBeUndefined();
    expect(undoableRun({ trial: true, mode: "trial", root: "/k", runs })?.runId).toBe("triage-20261013-110000-bbbbbb");
    expect(undoableRun({ trial: false, runs: [] })).toBeUndefined();
    expect(undoableRun(null)).toBeUndefined();
  });
  // Word pri presune: súhlas je spotrebovaný a nový náhľad sa neponúka, preto „Vrátiť“ musí ostať aj tu.
  test("na mieste sa ponúkne aj prerušený zápis alebo vrátenie toho behu, vrátený nie (NEW-1)", async () => {
    const { undoableRun } = await import("../src/lawoss/domains/roztriedenie/api");
    const named = (state: TriageRun["state"]) => undoableRun({ trial: true, mode: "in_place", root: "/k", canPlan: false, undoRunId: "triage-20261013-110000-bbbbbb", runs: [run("triage-20261013-110000-bbbbbb", state)] })?.runId;
    for (const state of ["applied", "interrupted", "undoing", "planned"] as const) expect(named(state)).toBe("triage-20261013-110000-bbbbbb");
    expect(named("undone")).toBeUndefined();
    expect(undoableRun({ trial: true, mode: "in_place", root: "/k", canPlan: false, undoRunId: "triage-20261013-110000-bbbbbb", runs: [run("triage-20261013-100000-aaaaaa", "interrupted")] })).toBeUndefined();
  });
  // Word zamkne dokument až uprostred zápisu: Potvrdiť by skončilo 403, preto náhľad zmizne a „Vrátiť“ sa ukáže hneď.
  test("po prerušenom zápise na mieste sa náhľad zahodí a ponúkne sa „Vrátiť“; zámok pred zápisom náhľad nechá (NEW-1)", async () => {
    const { statusAfterFailedApply, undoableRun } = await import("../src/lawoss/domains/roztriedenie/api");
    const calls: [string, unknown][] = [];
    const answering = (status: TriageStatus): TriageClient => ({ lawossTriage: async <T,>(path: string, body: unknown) => { calls.push([path, body]); return status as T; } });
    const interrupted = await statusAfterFailedApply(answering({ trial: true, mode: "in_place", root: "/k", canPlan: false, undoRunId: "triage-20261013-110000-bbbbbb", runs: [run("triage-20261013-110000-bbbbbb", "interrupted")] }), "/k");
    expect(interrupted?.keepPreview).toBe(false);
    expect(undoableRun(interrupted?.status ?? null)?.runId).toBe("triage-20261013-110000-bbbbbb");
    expect(calls).toEqual([["status", { root: "/k" }]]);
    // Sonda pred prvým zápisom súhlas nespotrebuje: po zatvorení Wordu stačí znova Potvrdiť. Skúšobný klon tiež.
    expect((await statusAfterFailedApply(answering({ trial: true, mode: "in_place", root: "/k", canPlan: true, runs: [] }), "/k"))?.keepPreview).toBe(true);
    expect((await statusAfterFailedApply(answering({ trial: true, mode: "trial", root: "/k (trial)", runs: [run("triage-20261013-110000-bbbbbb", "interrupted")] }), "/k (trial)"))?.keepPreview).toBe(true);
    // Stav sa nenačíta: stránka ostane, ako bola.
    expect(await statusAfterFailedApply({ lawossTriage: async () => { throw new Error("offline"); } }, "/k")).toBeNull();
  });
});

test("dokument otvorený vo Worde: veta o zatvorení dokumentu, nie o nemožnom vrátení (NEW-2)", () => {
  const quiet = spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    // Hlášky jadra pri sonde pred zápisom a pred vrátením; EBUSY príde, keď Word dokument otvorí až uprostred behu.
    const errors = [
      new LegalworkServerError(409, "triage_locked", "Dokument je otvorený v inom programe (napríklad vo Worde): Zmluva o dielo.docx. Nič sa nepresunulo. Zatvorte ho a pripravte nový náhľad."),
      new LegalworkServerError(409, "triage_locked", "Dokument je otvorený v inom programe (napríklad vo Worde): 01_Podklady/Zmluva o dielo.docx. Nič sa nepresunulo. Zatvorte ho a skúste vrátiť znova."),
      new LegalworkServerError(400, "EBUSY", "EBUSY: resource busy or locked, unlink 'Zmluva o dielo.docx'"),
    ];
    for (const locale of ["sk", "cs", "en", "de"] as const) {
      const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, locale, params);
      expect(text("error_locked")).not.toBe("lawoss.triage.error_locked");
      for (const error of errors) expect(friendlyError(error, text)).toBe(text("error_locked"));
    }
    expect(t("lawoss.triage.error_locked", "sk")).toBe("Niektorý z dokumentov je otvorený v inej aplikácii (napríklad vo Worde), preto sa nedá presunúť. Zatvorte ho a skúste to znova.");
    expect(t("lawoss.triage.error_locked", "cs")).toBe("Některý z dokumentů je otevřený v jiné aplikaci (například ve Wordu), proto ho nelze přesunout. Zavřete ho a zkuste to znovu.");
    // Skutočná výhrada pri vrátení ostáva pri svojej vete.
    const sk = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
    expect(friendlyError(new LegalworkServerError(409, "triage_conflict", "Roztriedenie sa nedá vrátiť bez zásahu do zmenených súborov: 01_Podklady/x.pdf"), sk)).toBe(sk("error_undo", { paths: "01_Podklady/x.pdf" }));
  } finally { quiet.mockRestore(); }
});

test("náhľad je čitateľný: odkiaľ ako meno priečinka, riadky zoskupené podľa prípadu (test 19. 10. 2026)", () => {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
  const m4 = "M004 Vyúčtovanie nájmu logistického skladu", m5 = "M005 Neakceptovaný modul informačného systému";
  const grouped: TriagePreview = {
    ...preview, keepInInbox: [], documents: 4,
    matters: [m4, m5].map((title, index) => ({ key: `existing-${index}`, title, folder: title, date: "2026-10-19", dateSource: "today" as const, kind: "non_contentious" as const, source: "folder" as const, documents: 2 })),
    moves: [
      { id: "d1", from: `${m5}/01-zmluva.docx`, to: `${m5}/01_Podklady/01-zmluva.docx`, size: 1, role: "client_documents", matter: "existing-1", source: "rules", confidence: "medium", rule: "contract", matched: "zmluva" },
      { id: "d2", from: `${m4}/01-zmluva.docx`, to: `${m4}/01_Podklady/01-zmluva.docx`, size: 1, role: "client_documents", matter: "existing-0", source: "rules", confidence: "medium", rule: "contract", matched: "zmluva" },
      { id: "d3", from: `${m4}/poznamky.txt`, to: `${m4}/00_Na_zatriedenie/poznamky.txt`, size: 1, role: "inbox", matter: "existing-0", source: "rules", confidence: "low", rule: "unknown" },
      { id: "d4", from: "odpoved.eml", to: "05_Komunikacia/odpoved.eml", size: 1, role: "correspondence", source: "rules", confidence: "high", rule: "email_file", matched: ".eml" },
    ],
  };
  const out = html(<TriagePreviewView preview={grouped} text={text} busy={false} inPlace onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} initialStep="layout" />);
  // Skupina na prípad: hlavička skupiny, pod ňou jeho dokumenty; najprv klient, potom prípady podľa názvu.
  const groups = [...out.matchAll(/data-lawoss-triage-group="([^"]*)"[^>]*>(?:<[^>]+>)*([^<]+)/g)].map((match) => [match[1], match[2]]);
  expect(groups).toEqual([["", text("root_folder")], ["existing-0", m4], ["existing-1", m5]]);
  const body = out.slice(out.indexOf("<tbody"));
  expect(body.indexOf(`title="${m4}/poznamky.txt"`)).toBeGreaterThan(body.indexOf(`data-lawoss-triage-group="existing-0"`));
  expect(body.indexOf(`title="${m4}/poznamky.txt"`)).toBeLessThan(body.indexOf(`data-lawoss-triage-group="existing-1"`));
  // Odkiaľ: meno priečinka s plnou cestou v tooltipe, nie celá cesta písaná po znakoch.
  expect(out).toContain(`<td class="lw-triage-from" title="${m4}">${m4}</td>`);
  expect(out).not.toMatch(/<td class="lw-triage-path/);
  // Kam: pracovný priečinok prípadu menom, plná cesta v tooltipe.
  expect(out).toContain(`title="${m4}/01_Podklady">01_Podklady</small>`);
});

test("existujúci priečinok sa dá odškrtnúť; v skupine je „existujúci priečinok“, nie „nový prípad“ (rozhodnutie 19. 10. 2026)", () => {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
  const m4 = "M004 Vyúčtovanie", m5 = "M005 Modul";
  const folders: TriagePreview = {
    ...preview, keepInInbox: [], leaveInPlace: ["existing-1"], documents: 2,
    matters: [
      { key: "existing-0", title: m4, folder: m4, date: "2026-10-19", dateSource: "today", kind: "non_contentious", source: "folder", documents: 1 },
      { key: "existing-1", title: m5, folder: m5, date: "2026-10-19", dateSource: "today", kind: "non_contentious", source: "folder", documents: 0, left: true },
    ],
    moves: [{ id: "d1", from: `${m4}/01-zmluva.docx`, to: `${m4}/01_Podklady/01-zmluva.docx`, size: 1, role: "client_documents", matter: "existing-0", source: "rules", confidence: "medium", rule: "contract", matched: "zmluva" }],
  };
  const calls: [string, boolean][] = [];
  const view = (step: "matters" | "layout") => html(<TriagePreviewView preview={folders} text={text} busy={false} inPlace onKeep={() => {}} onLeave={(key, leave) => calls.push([key, leave])} onConfirm={() => {}} onModel={() => {}} initialStep={step} />);
  const out = view("matters") + view("layout");
  expect(out).toContain(`data-lawoss-triage-group="existing-0"`);
  expect(out).toContain("existujúci priečinok");
  expect(out).not.toContain("nový prípad");
  expect(out).toMatch(/<input type="checkbox"[^>]*aria-label="Založiť ako prípad: M004 Vyúčtovanie" checked=""/);
  expect(out).toMatch(/<input type="checkbox"[^>]*aria-label="Založiť ako prípad: M005 Modul"(?![^>]*checked)/);
  expect(out).toContain("Priečinok ostane presne tak, ako je.");
  // Odškrtnutý priečinok sa nepočíta medzi nové prípady.
  expect(out).toMatch(/<dd>1<\/dd><dt>Prípady<small>z toho nové: 0<\/small><\/dt>/);
  for (const locale of ["sk", "cs", "en", "de"] as const) for (const key of ["existing_folder_badge", "matter_keep_folder", "matter_left"]) {
    expect(t(`lawoss.triage.${key}`, locale)).not.toBe(`lawoss.triage.${key}`);
    expect(t(`lawoss.triage.${key}`, locale)).not.toContain("—");
  }
});

test("replan posiela odškrtnuté priečinky", async () => {
  const calls: [string, unknown][] = [];
  const client: TriageClient = { lawossTriage: async <T,>(path: string, body: unknown) => { calls.push([path, body]); return {} as T; } };
  await triageReplan(client, preview.id, [], ["existing-1"]);
  expect(calls).toEqual([["replan", { id: preview.id, keepInInbox: [], leaveInPlace: ["existing-1"] }]]);
});

test("fix round 2: nad limit prípadov náhľad vopred povie, čo odškrtnúť, a nedovolí potvrdiť; chyba servera tiež", () => {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
  const many: TriagePreview = { ...preview, keepInInbox: [], matters: Array.from({ length: MAX_TRIAGE_MATTERS + 1 }, (_, index) => ({ key: `existing-${index}`, title: `Vec ${index}`, folder: `Vec ${index}`, date: "2026-10-19", dateSource: "today" as const, kind: "non_contentious", source: "folder" as const, documents: 1 })) };
  const view = (step: "matters" | "layout") => html(<TriagePreviewView preview={many} text={text} busy={false} inPlace onKeep={() => {}} onLeave={() => {}} onConfirm={() => {}} onModel={() => {}} initialStep={step} />);
  const out = view("matters") + view("layout");
  expect(out).toMatch(/<button[^>]*disabled=""[^>]*data-lawoss-triage-next=""/);
  expect(out).toContain(`Naraz sa dá založiť najviac ${MAX_TRIAGE_MATTERS} prípadov.`);
  expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Potvrdiť a roztriediť/);
  const quiet = spyOn(console, "warn").mockImplementation(() => undefined);
  expect(friendlyError(new LegalworkServerError(400, "triage_too_many_matters", "x"), text)).toBe(text("error_too_many_matters", { max: MAX_TRIAGE_MATTERS }));
  quiet.mockRestore();
  for (const locale of ["sk", "cs", "en", "de"] as const) {
    expect(t("lawoss.triage.error_too_many_matters", locale, { max: 100 })).toContain("100");
    expect(t("lawoss.triage.stat_matters_new", locale, { count: 2 })).toContain("2");
    expect(t("lawoss.triage.error_too_many_matters", locale, { max: 100 })).not.toContain("—");
  }
  expect(t("lawoss.triage.matter_keep_folder", "de")).toBe("Als Fall anlegen");
  expect(t("lawoss.triage.stat_matters", "sk")).toBe("Prípady");
});

test("fix round 2: prepínač modelu nesie odškrtnuté priečinky", async () => {
  const calls: [string, unknown][] = [];
  const client: TriageClient = { lawossTriage: async <T,>(path: string, body: unknown) => { calls.push([path, body]); return {} as T; } };
  await triagePlan(client, "/x/klient", true, ["existing-1"]);
  expect(calls).toEqual([["plan", { root: "/x/klient", useModel: true, leaveInPlace: ["existing-1"] }]]);
});

test("fix round 3: súbor so značkou odškrtnutého priečinka má v náhľade poznámku", () => {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
  const noted: TriagePreview = { ...preview, keepInInbox: [], matters: [], moves: [{ id: "d1", from: "Uznesenie 18Cb 47 2026.pdf", to: "00_Na_zatriedenie/Uznesenie 18Cb 47 2026.pdf", size: 1, role: "inbox", source: "rules", confidence: "medium", rule: "court_decision", matched: "uznesenie", leftFolder: "Spor BETA 18Cb-47-2026" }] };
  const out = html(<TriagePreviewView preview={noted} text={text} busy={false} inPlace onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} initialStep="layout" />);
  expect(out).toContain("Patrí k priečinku Spor BETA 18Cb-47-2026, ktorý ste nechali bez zmeny");
  for (const locale of ["sk", "cs", "en", "de"] as const) {
    const note = t("lawoss.triage.reason_left_folder", locale, { name: "X" });
    expect(note).toContain("X");
    expect(note).not.toContain("—");
  }
});

test("priveľký klient: kód servera triage_too_large dá advokátovi vetu v jeho jazyku (R7)", () => {
  const error = new LegalworkServerError(413, "triage_too_large", "Priečinok klienta je príliš veľký na usporiadanie naraz.");
  const warn = console.warn;
  console.warn = () => {};
  try {
    expect(friendlyError(error, (key, params) => t(`lawoss.triage.${key}`, "sk", params))).toBe("Priečinok klienta je príliš veľký na usporiadanie naraz (viac ako 4 GB alebo 20 000 súborov). Zvoľte „Nie, nechaj ho tak, ako je“ alebo usporiadajte menší podpriečinok.");
    expect(friendlyError(error, (key, params) => t(`lawoss.triage.${key}`, "cs", params))).toContain("„Ne, nech ji tak, jak je“");
    expect(friendlyError(error, (key, params) => t(`lawoss.triage.${key}`, "en", params))).toContain("“No, leave it as it is”");
    expect(friendlyError(error, (key, params) => t(`lawoss.triage.${key}`, "de", params))).toContain("„Nein, so lassen, wie er ist“");
  } finally { console.warn = warn; }
});

test("náhľad má dva kroky: najprv prípady, potom priečinky a súbory (MČ 15. 12. 2026)", () => {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
  const withLayout: TriagePreview = { ...preview, layout: [
    { path: "Spisy", kind: "directory" }, { path: "Spisy/2026-10 Konanie 8C 123-2023", kind: "directory" }, { path: "Spisy/2026-10 Konanie 8C 123-2023/matter.md", kind: "file" },
    { path: "05_Komunikacia", kind: "directory" }, { path: "VSTUPY.md", kind: "file" },
  ], layoutTotal: 7 };
  const first = html(<TriagePreviewView preview={withLayout} text={text} busy={false} onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} />);
  expect(first).toContain('data-lawoss-triage-step="matters"');
  expect(first).toContain("Konanie 8C 123-2023");
  expect(first).toContain("Pokračovať na priečinky");
  expect(first).not.toContain("Potvrdiť a roztriediť");
  expect(first).not.toContain("Dokument</th>");
  const second = html(<TriagePreviewView preview={withLayout} text={text} busy={false} onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} initialStep="layout" />);
  expect(second).toContain("Nové priečinky a súbory");
  expect(second).toContain("matter.md");
  expect(second).toContain("VSTUPY.md");
  expect(second).toContain("A ďalších 2 položiek.");
  expect(second).toContain("Späť na prípady");
  expect(second).toContain("Potvrdiť a roztriediť");
  // Bez prípadov z pravidiel začne náhľad tiež prípadmi: tam je panel modelu, ktorý ich navrhne z obsahu (test 16. 12. 2026).
  const panel = <section>panel modelu</section>;
  const plain = html(<TriagePreviewView preview={{ ...withLayout, matters: [] }} text={text} busy={false} inPlace onKeep={() => {}} onConfirm={() => {}} onModel={() => {}} model={panel} />);
  expect(plain).toContain('data-lawoss-triage-step="matters"');
  expect(plain).toContain("panel modelu");
  expect(plain).toContain(text("matters_none"));
  expect(plain).not.toContain("Potvrdiť a roztriediť");
  for (const locale of ["sk", "cs", "en", "de"] as const) for (const key of ["step_matters", "step_layout", "step_next", "step_back", "matters_lead", "matters_none", "layout_title", "layout_more"]) expect(t(`lawoss.triage.${key}`, locale, { count: 2 })).not.toBe(`lawoss.triage.${key}`);
});

test("zdôvodnenie modelu pri existujúcom priečinku je v prvom kroku (MČ 15. 12. 2026)", () => {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, "sk", params);
  const judged: TriagePreview = { ...preview, matters: [{ key: "existing-1", title: "2 - Corporate", folder: "2 - Corporate", date: "2026-12-15", dateSource: "today", kind: "non_contentious", source: "folder", documents: 0, left: true, reason: "Tematický priečinok so zmluvami viacerých vecí." }] };
  const out = html(<TriagePreviewView preview={judged} text={text} busy={false} onKeep={() => {}} onLeave={() => {}} onConfirm={() => {}} onModel={() => {}} />);
  expect(out).toContain("Tematický priečinok so zmluvami viacerých vecí.");
  expect(out).toContain("Priečinok ostane presne tak, ako je.");
});

describe("prototyp: zaradenie modelom v tomto počítači", () => {
  const job = { id: "1", model: "gemma4:12b-mlx", state: "running", total: 40, done: 12, classified: 11 } as const;
  const view = (locale: "sk" | "cs" | "en" | "de", state: LocalTriageJob | null) => html(<LocalModelView models={[{ name: "gemma4:12b-mlx", size: 8e9 }]} model="gemma4:12b-mlx" job={state} documents={42} busy={false}
    text={(key, params) => t(`lawoss.triage.${key}`, locale, params)} onModel={() => {}} onStart={() => {}} onCancel={() => {}} />);
  test("povie, kam ide text, a že presun čaká na potvrdenie", () => {
    const out = view("sk", null);
    expect(out).toContain("gemma4:12b-mlx (8 GB)");
    expect(out).toContain("len Ollame v tomto počítači");
    expect(out).toContain("kým náhľad nepotvrdíte");
    expect(out.replace(/<[^>]+>/g, " ")).not.toMatch(BANNED);
  });
  test("priebeh, výsledok aj chyba majú text vo všetkých jazykoch", () => {
    expect(view("sk", job)).toContain("Prečítané 12 z 40");
    expect(view("sk", { ...job, state: "done", classified: 36 })).toContain("Model zaradil 36 z 42 dokumentov");
    for (const locale of ["sk", "cs", "en", "de"] as const) for (const state of ["running", "done", "cancelled", "failed"] as const) expect(view(locale, { ...job, state })).not.toContain("lawoss.triage.");
  });
  test("spustenie pošle len priečinok, model, odškrtnuté priečinky a potvrdenie", async () => {
    const calls: unknown[] = [];
    const client: TriageClient = { lawossTriage: async (path: TriageApiPath, body: unknown) => { calls.push([path, body]); return { job } as never; } };
    await triageLocalStart(client, "/x", "gemma4:12b-mlx", ["existing-0123456789ab"]);
    expect(calls).toEqual([["local-start", { root: "/x", model: "gemma4:12b-mlx", leaveInPlace: ["existing-0123456789ab"], confirm: true }]]);
  });
});
