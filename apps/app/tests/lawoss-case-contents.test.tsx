import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { IntakeFile } from "@legalwork/types/folder-intake";
import { CaseContents } from "../src/lawoss/lite/case-contents";
import { caseContents, contentsDays, searchContents } from "../src/lawoss/lite/case-contents-model";
import { openScopeFile } from "../src/lawoss/lite/source-open";
import type { RouteWorkspace } from "../src/react-app/shell/route-workspaces";
import type { OkfScope } from "../src/lawoss/okf/read-model";
import { recordDocuments } from "../../../lawoss/okf/cockpit";
import { parseRecord } from "../../../lawoss/okf-pamat/src/record";

const TODAY = "2026-12-22";
const CASE = "Spisy/M001-spor";
const file = (name: string, extra: Partial<IntakeFile> = {}): IntakeFile => ({ path: `${CASE}/${name}`, state: "indexed", modified: Date.parse("2026-12-20T12:00:00Z"), ...extra });
const link = (name: string, extra: { day?: string; page?: number; verified?: boolean; title?: string } = {}) => ({ document: `${CASE}/${name}`, verified: false, title: "Záznam", ...extra });
const one = (source: IntakeFile, records: ReturnType<typeof link>[] = []) => caseContents([source], CASE, records, TODAY)[0]!;

describe("obsah spisu podľa dátumu listiny", () => {
  test("zmena súboru na disku nikdy nie je dátumom listiny", () => {
    expect(one(file("scan.pdf"))).toMatchObject({ conflict: [], pages: [] });
    expect(one(file("scan.pdf")).day).toBeUndefined();
  });

  test("prednosť: overený záznam, záznam, e-mail alebo text, názov; budúci deň z textu či názvu sa nepoužije", () => {
    const name = "2026-01-10 zmluva.pdf";
    expect(one(file(name))).toMatchObject({ day: "2026-01-10", basis: "name", conflict: [] });
    expect(one(file(name, { written: "2026-01-08" }))).toMatchObject({ day: "2026-01-08", basis: "text", conflict: ["2026-01-08", "2026-01-10"] });
    expect(one(file(name, { written: "2026-01-08" }), [link(name, { day: "2026-01-07" })])).toMatchObject({ day: "2026-01-07", basis: "record" });
    // Dátum, ktorý overil človek, je rozhodnutý: iné zdroje už otázku neotvárajú.
    expect(one(file(name, { written: "2026-01-08" }), [link(name, { day: "2026-01-07" }), link(name, { day: "2026-01-06", verified: true })])).toMatchObject({ day: "2026-01-06", basis: "verified", conflict: [] });
    expect(one(file("sprava.eml", { written: "2026-02-02" }))).toMatchObject({ basis: "mail" });
    expect(one(file("2027-01-10 návrh.pdf", { written: "2027-01-01" })).day).toBeUndefined();
  });

  test("len dokumenty prípadu, bez pomocných súborov; veľkosť písmen a NFD v ceste neprekáža", () => {
    const docs = caseContents([file("zmluva.pdf"), { ...file("matter.md"), helper: true }, { ...file("x.pdf"), path: "Spisy/M001-spor-2/x.pdf" }, { ...file("žaloba.pdf"), path: `spisy/m001-SPOR/${"žaloba.pdf".normalize("NFD")}` }], CASE, [link("žaloba.pdf", { page: 4 })], TODAY);
    expect(docs.map((doc) => doc.name.normalize("NFC"))).toEqual(["zmluva.pdf", "žaloba.pdf"]);
    expect(docs[1]?.pages).toEqual([{ page: 4, title: "Záznam" }]);
    expect(caseContents([file("zmluva.pdf")], "", [], TODAY)).toHaveLength(1);
  });

  test("poradie: od najstaršieho, dá sa obrátiť, bez dátumu vždy posledné", () => {
    const docs = caseContents([file("bez.pdf"), file("2026-03-01 b.pdf"), file("2025-01-01 a.pdf"), file("2026-03-01 a.pdf")], CASE, [], TODAY);
    expect(contentsDays(docs, false).map((g) => [g.day, g.docs.length])).toEqual([["2025-01-01", 1], ["2026-03-01", 2], [undefined, 1]]);
    expect(contentsDays(docs, true).map((g) => g.day)).toEqual(["2026-03-01", "2025-01-01", undefined]);
    expect(contentsDays(docs, false)[1]?.docs.map((doc) => doc.name)).toEqual(["2026-03-01 a.pdf", "2026-03-01 b.pdf"]);
  });

  test("v rovnakom dni rozhoduje slovenské číselné poradie názvov, potom cesta a pôvodné poradie", () => {
    const dated = (name: string) => one(file(name, { written: "2026-03-01" }));
    const first = dated("A/Príloha 2.pdf");
    const second = { ...first, titles: ["Druhý záznam"] };
    const docs = Object.freeze([
      dated("Príloha 10.pdf"), one(file("Sken 10.pdf")), dated("Chata.pdf"), dated("B/Príloha 2.pdf"),
      first, dated("Igor.pdf"), second, dated("Hrad.pdf"), one(file("Sken 2.pdf")), one(file("2025-01-01 doklad.pdf")),
    ]);
    for (const newest of [false, true]) {
      const groups = contentsDays(docs, newest);
      expect(groups.map((group) => group.day)).toEqual(newest
        ? ["2026-03-01", "2025-01-01", undefined]
        : ["2025-01-01", "2026-03-01", undefined]);
      const sameDay = groups[newest ? 0 : 1]!.docs;
      expect(sameDay.map((doc) => doc.path.slice(CASE.length + 1))).toEqual([
        "Hrad.pdf", "Chata.pdf", "Igor.pdf", "A/Príloha 2.pdf", "A/Príloha 2.pdf", "B/Príloha 2.pdf", "Príloha 10.pdf",
      ]);
      expect(sameDay[3]).toBe(first);
      expect(sameDay[4]).toBe(second);
      expect(groups.at(-1)?.docs.map((doc) => doc.name)).toEqual(["Sken 2.pdf", "Sken 10.pdf"]);
    }
  });

  test("pri jednom dokumente za deň netreba porovnávať názvy", () => {
    const source = one(file("Sken.pdf"));
    let reads = 0;
    const docs = Array.from({ length: 365 }, (_, i) => ({
      ...source,
      day: new Date(Date.UTC(2025, 0, 365 - i)).toISOString().slice(0, 10),
      get name() { reads++; return `Sken ${i}.pdf`; },
    }));
    const days = contentsDays(docs, false);
    expect(days).toHaveLength(365);
    expect(days[0]!.day).toBe("2025-01-01");
    expect(reads).toBe(0);
  });

  test("hľadanie bez diakritiky v názve, zázname aj dátume", () => {
    const docs = caseContents([file("2026-03-01 žaloba.pdf"), file("scan.pdf")], CASE, [link("scan.pdf", { title: "Znalecký posudok" })], TODAY);
    const find = (query: string) => searchContents(docs, query, (doc) => doc.day ? "1. 3. 2026" : "").map((doc) => doc.name);
    expect(find("zaloba")).toEqual(["2026-03-01 žaloba.pdf"]);
    expect(find("znalecky posud")).toEqual(["scan.pdf"]);
    expect(find("1. 3. 2026")).toEqual(["2026-03-01 žaloba.pdf"]);
    expect(find("  ")).toHaveLength(2);
  });

  test("zobrazenie: roky, bez dátumu na konci, strana, upozornenie na rozpor a rozbalenie dlhého spisu", () => {
    const docs = caseContents([file("bez.pdf"), file("2026-03-01 žaloba.pdf", { written: "2026-02-27" }), file("2025-01-01 zmluva.pdf")], CASE, [link("2025-01-01 zmluva.pdf", { page: 4, title: "Zmluvná pokuta" })], TODAY);
    const render = (list = docs, state: "reading" | "ready" | "failed" = "ready") => renderToStaticMarkup(<CaseContents docs={list} state={state} locale="sk" onOpen={() => {}} onRefresh={() => {}} />);
    const out = render();
    expect([...out.matchAll(/class="lw-obsah-year"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["2025", "2026", "Bez dátumu listiny"]);
    expect(out).toContain('aria-label="Otvoriť 2025-01-01 zmluva.pdf na strane 4: Zmluvná pokuta">s. 4</button>');
    expect(out.match(/Overiť dátum/g)).toHaveLength(1);
    const many = caseContents(Array.from({ length: 12 }, (_, i) => file(`2026-01-${String(i + 1).padStart(2, "0")} a.pdf`)), CASE, [], TODAY);
    expect(render(many).match(/lw-obsah-doc"/g)).toHaveLength(8);
    expect(render(many)).toContain("Zobraziť všetky (12)");
    expect(render([], "reading")).toContain("Čítam dokumenty prípadu…");
    expect(render([], "failed")).toContain('role="alert"');
  });
});

describe("dátum a strana zo záznamu", () => {
  const record = (fields: string) => parseRecord(`---\nokf: 0.1\ndescription: Dôkaz\njurisdiction: sk\nstatus: active\nid: E-001\ntype: evidence\nlayer: L2\ntitle: Dôkaz\ncreated: 2026-09-11\nupdated: 2026-09-11\n${fields}\n---\n\n## Truth\n\nText.\n\n## History\n\n- 2026-09-11 — Založené.\n`);
  const input = (fields: string) => ({ path: CASE, records: [record(fields)], recordFiles: { "E-001": `${CASE}/memory/E-001.md` }, scopePaths: [CASE] });
  const source = (id: string, resource: string) => `  - id: ${id}\n    title: ${id}\n    resource: "${resource}"`;

  test("dátum patrí dokumentu len pri jedinom prameni; strana sa číta z odkazu", () => {
    expect(recordDocuments(input(`origin_date: "2025-05-31"\nsources:\n${source("a", "../01_Podklady/x.pdf#page=4")}`))).toEqual([{ document: `${CASE}/01_Podklady/x.pdf`, page: 4, day: "2025-05-31", verified: false, title: "Dôkaz" }]);
    expect(recordDocuments(input(`origin_date: "2025-05-31"\nsources:\n${source("a", "../01_Podklady/x.pdf")}\n${source("b", "../01_Podklady/y.pdf")}`)).map((r) => r.day)).toEqual([undefined, undefined]);
    expect(recordDocuments(input(`sources:\n${source("a", "../../../../Iny klient/x.pdf#page=4")}`))).toEqual([]);
  });
});

test("skok na stranu pošle číslo strany do karty; otvorenie bez strany starú stranu zruší", () => {
  const workspace: RouteWorkspace = { id: "w", name: "Klient", displayNameResolved: "Klient", path: "/k", workspaceType: "local" };
  const scope: OkfScope = { anchor: workspace, members: [{ workspace, prefix: "" }] };
  const seen: unknown[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { dispatchEvent: (event: CustomEvent<unknown>) => { seen.push(event.detail); return true; } } });
  try {
    expect(openScopeFile(scope, "Spisy/M001/x.pdf", "w", () => {}, 4)).toBe(true);
    openScopeFile(scope, "Spisy/M001/x.pdf", "w", () => {});
  } finally { if (original) Object.defineProperty(globalThis, "window", original); else Reflect.deleteProperty(globalThis, "window"); }
  expect(seen[0]).toMatchObject({ value: "Spisy/M001/x.pdf", sourcePage: 4 });
  expect(seen[1]).toHaveProperty("sourcePage", undefined);
});
