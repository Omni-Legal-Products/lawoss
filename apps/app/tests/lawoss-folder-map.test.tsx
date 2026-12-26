import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { IntakeFile } from "@legalwork/types/folder-intake";
import { ClientJourney } from "../src/lawoss/lite/client-journey";
import { FolderMap } from "../src/lawoss/lite/folder-map";
import { areaLayout, areaOf, caseDocuments, caseDocumentsByPath, clientJourney, docKind, folderAreas, folderDocs, kindCounts, monthlyRhythm, namedDay } from "../src/lawoss/lite/folder-map-model";

const today = "2026-12-21";
const file = (path: string, modified?: string): IntakeFile => ({ path, state: "indexed", ...(modified ? { modified: Date.parse(`${modified}T12:00:00Z`) } : {}) });
const files = [
  file("Zmluvy/2026-10-02 kúpna zmluva.docx"), file("Zmluvy/2026-11-05 dodatok č. 1.docx"), file("Zmluvy/faktúra 2026001.pdf", "2026-11-20"),
  file("Spor/2026-12-01 žaloba.pdf"), file("Spor/2026-12-15 rozsudok OS.pdf"), file("Spor/Dôkazy/foto.jpg", "2026-12-16"), file("poznámky.txt", "2026-09-01"),
];
const docs = folderDocs(files, today);

describe("model mapy priečinka", () => {
  test("druh dokumentu ide z názvu a prípony, neznámy názov ostáva „ostatné“", () => {
    expect(docKind("2026-10-02 kúpna zmluva.docx")).toBe("contract");
    expect(docKind("žaloba.pdf")).toBe("filing");
    expect(docKind("rozsudok OS.pdf")).toBe("decision");
    expect(docKind("foto.jpg")).toBe("image");
    expect(docKind("poznámky.txt")).toBe("note");
    expect(docKind("priloha.zip")).toBe("other");
  });

  test("dátum v názve má prednosť pred dátumom súboru; neplatný dátum sa nepoužije", () => {
    expect(namedDay("2026-10-02 kúpna zmluva.docx")).toBe("2026-10-02");
    expect(namedDay("2026-13-45 kúpna zmluva.docx")).toBeUndefined();
    expect(docs.find((doc) => doc.name.startsWith("2026-10-02"))?.day).toBe("2026-10-02");
    expect(docs.find((doc) => doc.name === "foto.jpg")?.day).toBe("2026-12-16");
  });

  test("súčty sedia: oblasti aj druhy dajú spolu všetky dokumenty a plochy celú mapu", () => {
    const areas = folderAreas(docs);
    expect(areas.reduce((sum, area) => sum + area.count, 0)).toBe(docs.length);
    expect(kindCounts(docs).reduce((sum, kind) => sum + kind.count, 0)).toBe(docs.length);
    const boxes = areaLayout([5, 3, 2, 1], 3.4);
    expect(boxes.reduce((sum, box) => sum + box.w * box.h, 0)).toBeCloseTo(10_000, 3);
    expect(boxes.every((box) => box.x >= 0 && box.y >= 0 && box.x + box.w <= 100.001 && box.y + box.h <= 100.001)).toBe(true);
    expect(folderAreas(folderDocs([file("Spisy/M001-uhrada-dodavok/a.pdf")], today))[0]?.name).toBe("M001 uhrada dodavok");
    expect(folderAreas(folderDocs([file("01_Podklady/a.pdf")], today))[0]?.name).toBe("Podklady");
    expect(areaOf("Spor/Dôkazy/foto.jpg")).toBe("Spor");
  });

  test("rytmus potrebuje aspoň dva mesiace a ukáže aj prázdne, najmenej šesť", () => {
    expect(monthlyRhythm(docs.slice(0, 1))).toBeNull();
    expect(monthlyRhythm(docs)?.map((month) => month.count)).toEqual([0, 0, 1, 1, 2, 3]);
  });

  test("dokumenty prípadu sú len z jeho priečinka, nie z priečinka s podobným názvom", () => {
    const own = caseDocuments(folderDocs([...files, file("Spor 2/iné.pdf")], today), "Spor");
    expect(own?.count).toBe(3);
    expect(own?.latest?.name).toBe("foto.jpg");
    expect(caseDocuments(docs, "Neexistuje")).toBeUndefined();
  });

  test("prehľad zoskupí dokumenty naraz, zachová vnorené prípady a pôvodné cesty", () => {
    const child = "Spor/Dôkazy";
    const records = folderDocs([
      ...files, file(child.normalize("NFD") + "/foto.jpg", "2026-12-16"), file("Spor 2/iné.pdf"),
      file("Spor"), file("Bez dátumu/zápis.txt"), { ...file("Spor/matter.md"), helper: true },
    ], today);
    const folders = ["Spor", child, child.normalize("NFD"), "Spor", "Bez dátumu", "Chýba", ""]
      .map((folder) => ({ path: "Klient/" + folder, folder }));
    const expected = Object.fromEntries(folders.flatMap(({ path, folder }) => {
      const own = caseDocuments(records, folder);
      return own ? [[path, own]] : [];
    }));
    let reads = 0;
    const counted = records.map((doc) => ({ ...doc, get path() { reads++; return doc.path; } }));
    const result = caseDocumentsByPath(counted, folders);
    expect(reads).toBe(records.length);
    expect(result).toEqual(expected);
    expect(result["Klient/Spor"]?.latest).toBe(counted.find((doc) => doc.day === "2026-12-16"));
    expect(result["Klient/Bez dátumu"]?.latest).toBeUndefined();
    expect(caseDocumentsByPath(records, [folders[0]!])).toEqual({ "Klient/Spor": expected["Klient/Spor"] });
    expect(caseDocumentsByPath(records, [])).toEqual({});
    expect(caseDocumentsByPath([], folders)).toEqual({});
  });
});

describe("cesta klienta", () => {
  const intake = { state: "ready", files: 7 } as const;
  const matter = (records: number) => ({ counts: { records } });
  test("priečinok, prípady, spracovanie a koniec", () => {
    expect(clientJourney({ state: "scanning", files: 3 }, []).current).toBe("folder");
    expect(clientJourney(intake, []).current).toBe("cases");
    expect(clientJourney(intake, [matter(0), matter(0), matter(4)]).current).toBe("process");
    expect(clientJourney(intake, [matter(0), matter(4)]).current).toBe("done");
  });

  test("ukáže práve jednu hlavnú akciu a po dokončení sa stratí", () => {
    const render = (cases: ReturnType<typeof matter>[]) => renderToStaticMarkup(<MemoryRouter><ClientJourney journey={clientJourney(intake, cases)} locale="sk" propose={<button type="button">navrhnúť</button>} nextCase={{ to: "/x", title: "Spor" }} /></MemoryRouter>);
    expect(render([])).toContain("navrhnúť");
    expect(render([])).not.toContain('href="/x"');
    expect(render([matter(0)])).toContain('href="/x"');
    expect(render([matter(0)])).not.toContain("navrhnúť");
    expect(render([matter(2)])).toBe("");
  });
});

test("mapa vykreslí každú oblasť ako tlačidlo s počtom a najnovší dokument ako prvý", () => {
  const html = renderToStaticMarkup(<FolderMap docs={docs} coverage={{ indexed: 5, partial: 2, skipped: 0 }} coverageLabels={{ indexed: "prečítané", partial: "čiastočne", skipped: "preskočené" }} locale="sk" onOpen={() => {}} />);
  expect(html.match(/aria-pressed="false"/gu)?.length).toBe(folderAreas(docs).length);
  expect(html.indexOf("foto.jpg")).toBeLessThan(html.indexOf("rozsudok OS.pdf"));
  expect(html).toContain("čiastočne");
});
