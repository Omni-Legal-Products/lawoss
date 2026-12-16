import { describe, expect, test } from "bun:test";
import {
  classifySupplement,
  extractConsolidationDate,
  extractHumanTitle,
  extractLawNumber,
  extractShortCode,
  normalizeProvisionKey,
  parseJurisdiction,
  parseChapterProvisions,
  parseIndexChapters,
  parseLawRepository,
} from "./parser.js";

describe("open-commentary parser", () => {
  test("rozpozná jurisdikcie, čísla predpisov, skratky a názvy", () => {
    expect(parseJurisdiction("Komentar-OSR-99-1963")).toBe("cz");
    expect(parseJurisdiction("Komentar-SK-TZ-300-2005")).toBe("sk");
    expect(parseJurisdiction("Komentar-AIA-2024-1689")).toBe("eu");
    expect(parseJurisdiction("Komentar-PL-KC-93-1964")).toBe("pl");

    expect(extractLawNumber("Komentar-OSR-99-1963")).toBe("99/1963 Sb.");
    expect(extractLawNumber("Komentar-SK-TZ-300-2005")).toBe("300/2005 Z. z.");
    expect(extractLawNumber("Komentar-Vlastni-12-2020", "Odborný komentář k zákonu č. 12/2020 Sb., o právu")).toBe(
      "12/2020 Sb.",
    );
    expect(extractShortCode("Komentar-OSR-99-1963")).toBe("OSŘ");
    expect(extractShortCode("Komentar-SK-CSP-160-2015")).toBe("CSP");
    expect(extractHumanTitle("Komentar-OSR-99-1963")).toBe("Občanský soudní řád");
  });

  test("extrahuje dátum konsolidácie a klasifikuje doplnky", () => {
    expect(extractConsolidationDate(["Aktuální znění k **1. 1. 2026**"])).toBe("2026-01-01");
    expect(extractConsolidationDate(["Znenie k 15. decembra 2026"])).toBe("2026-12-15");
    expect(extractConsolidationDate(["Bez dátumu"])).toBeNull();
    expect(classifySupplement("DUVODOVA-ZPRAVA.md")).toBe("duvodova");
    expect(classifySupplement("ZASADY.md")).toBe("zasady");
    expect(classifySupplement("00-uvod.md")).toBe("uvod");
    expect(classifySupplement("08-cast3-hlava2-dokazovani.md")).toBeNull();
  });

  test("rozdelí kapitolu na jednotlivé §, sekcie, klikacie väzby a karty judikatúry", () => {
    const parsed = parseLawRepository(
      "Komentar-OSR-99-1963",
      "main",
      [
        {
          path: "INDEX.md",
          content: `# Komentář k OSŘ
Aktuální znění k **1. 1. 2026**.

| Soubor | Část | Hlava | Paragrafy |
|---|---|---|---|
| [08-cast3-hlava2-dokazovani.md](08-cast3-hlava2-dokazovani.md) | III. | II. — Dokazování | § 120 – § 136 |
`,
        },
        {
          path: "00-uvod.md",
          content: "# Úvod k OSŘ\nZákladní přehled.",
        },
        {
          path: "DUVODOVA-ZPRAVA.md",
          content: "# Důvodová zpráva\nHistorický kontext.",
        },
        {
          path: "08-cast3-hlava2-dokazovani.md",
          content: `# ČÁST TŘETÍ — Řízení v prvním stupni
# HLAVA II — Dokazování

## § 118b — Koncentrace řízení

> (1) Ve věcech, v nichž bylo provedeno přípravné jednání...

### Výklad
Koncentrace omezuje nová tvrzení.

## § 120 — Projednací zásada

> (1) Účastníci jsou povinni označit důkazy k prokázání svých tvrzení.

**Judikatura:**
- NS 29 Odo 1538/2006 — koncentrace a dokazování.

### Výklad / smysl ustanovení
Nosník civilního procesu.

### Vazby
- § 118b — koncentrace řízení.
- § 999 — neexistující odkaz.

### Protiargumenty a rizika
Soud netvoří skutkový stav místo účastníka.

### Praktický závěr
Navrhněte důkazy nejpozději při prvním jednání.
`,
        },
        {
          path: "judikatura/NS-29-Odo-1538-2006.md",
          content: "# 29 Odo 1538/2006\n**Spisová značka:** 29 Odo 1538/2006\nPrávní věta k § 120.",
        },
      ],
      "Systematický komentář k zákonu č. 99/1963 Sb., občanský soudní řád",
    );

    expect(parsed.consolidationDate).toBe("2026-01-01");
    expect(parsed.chapters).toHaveLength(1);
    expect(parsed.chapters[0].title).toBe("II. — Dokazování");
    expect(parsed.provisions).toHaveLength(2);
    expect(normalizeProvisionKey("Čl. 5")).toBe("cl-5");

    const p120 = parsed.provisions.find((p) => p.provisionKey === "120")!;
    expect(p120.sections.wording).toContain("Účastníci jsou povinni označit důkazy");
    expect(p120.sections.commentary).toContain("Nosník civilního procesu");
    expect(p120.sections.counterarguments).toContain("Soud netvoří skutkový stav");
    expect(p120.sections.conclusion).toContain("Navrhněte důkazy");
    expect(p120.crossRefs).toEqual([
      { label: "§ 118b", targetProvisionKey: "118b" },
      { label: "§ 999", targetProvisionKey: null },
    ]);
    expect(p120.caseNumberRefs).toContain("29 Odo 1538/2006");
    expect(parsed.supplements.map((s) => s.kind).sort()).toEqual(["duvodova", "uvod"]);
    expect(parsed.caseCards).toHaveLength(1);
  });

  test("slovenské komentáre: § pod ### a #### a citácia so štítkom Doslovné znenie (§ 420 OZ, MČ 15. 12. 2026)", () => {
    const parsed = parseChapterProvisions({
      repo: "Komentar-SK-OZ-40-1964",
      defaultBranch: "main",
      chapterFile: "03-chapter.md",
      startOrder: 0,
      markdown: `## Šiesta časť
### § 419

**Doslovné znenie:**
> Kto odvracal hroziacu škodu, má právo na náhradu.

Ustanovenie dopĺňa úpravu krajnej núdze.

### § 420

**Doslovné znenie:**
> (1) Každý zodpovedá za škodu, ktorú spôsobil porušením právnej povinnosti.
> (3) Zodpovednosti sa zbaví ten, kto preukáže, že škodu nezavinil.

Ustanovením § 420 sa otvára Druhá hlava.

#### Praktický dopad
Poškodený nemusí zavinenie dokazovať.

#### § 420a — Prevádzková činnosť
> (1) Každý zodpovedá za škodu, ktorú spôsobí inému prevádzkovou činnosťou.
`,
    });
    const keys = parsed.provisions.map((provision) => provision.provisionKey);
    expect(keys).toEqual(["419", "420", "420a"]);
    const p420 = parsed.provisions[1]!;
    expect(p420.sections.wording).toContain("(1) Každý zodpovedá za škodu");
    expect(p420.sections.wording).not.toContain("Doslovné znenie");
    expect(p420.sections.commentary).toContain("Ustanovením § 420 sa otvára");
    expect(parsed.provisions[2]!.heading).toBe("§ 420a — Prevádzková činnosť");
  });

  test("nadpisy § z doslovného znenia a z rubriky, kapitoly a názov bez surových mien súborov (MČ 16. 12. 2026)", () => {
    const noz = parseChapterProvisions({
      repo: "Komentar-SK-NOZ-navrh",
      defaultBranch: "main",
      chapterFile: "01-chapter.md",
      startOrder: 0,
      markdown: `## Kapitola 01

Úvod kapitoly.

### § 108
**Doslovné znenie:**
> **Rozsah zastúpenia**
>
> Zástupca je oprávnený zastupovať zastúpeného v rozsahu potrebnom na dosiahnutie účelu zastúpenia.

Rozsah oprávnenia zástupcu je vymedzený funkčne.

### § 185
**Doslovné znenie:**
> Súdom ustanovený opatrovník je zákonným zástupcom opatrovanca.

Komentár.
`,
    });
    expect(noz.chapterTitle).toBe("Kapitola 01");
    expect(noz.provisions.map((p) => p.heading)).toEqual(["§ 108 — Rozsah zastúpenia", "§ 185"]);

    const oz = parseChapterProvisions({
      repo: "Komentar-SK-OZ-40-1964",
      defaultBranch: "main",
      chapterFile: "01-chapter.md",
      startOrder: 0,
      markdown: `### § 43

**Doslovné znenie:**

> Účastníci sú povinní dbať, aby sa odstránilo všetko, čo by mohlo viesť k vzniku rozporov.

Ustanovenie otvára podčasť o zmluvách.

Návrh na uzavretie zmluvy

### § 43a

Komentár.

Šiesta hlava

### § 879

Komentár.

PRÁVNE ÚKONY

### § 34

Komentár.
`,
    });
    expect(oz.provisions.map((p) => p.heading)).toEqual(["§ 43", "§ 43a — Návrh na uzavretie zmluvy", "§ 879", "§ 34 — Právne úkony"]);
    expect(oz.provisions[0]!.rawMarkdown).not.toContain("Návrh na uzavretie zmluvy");

    const index = parseIndexChapters(`# INDEX
- [01-chapter.md](01-chapter.md) — **Kapitola 01** (§ 1 – § 110, 110 §) · Prvá časť (Všeobecné ustanovenia): Veci; Právne úkony
- [01-chapter.md](02-chapter.md) — Kapitola 02: Premlčanie a preklúzia (§ 53 – § 151f)
`);
    expect(index.get("01-chapter.md")).toEqual({
      filename: "01-chapter.md",
      partLabel: "Prvá časť (Všeobecné ustanovenia)",
      title: "Kapitola 01 · § 1 – § 110",
      rangeLabel: "§ 1 – § 110",
    });
    expect(index.get("02-chapter.md")?.title).toBe("Kapitola 02 · § 53 – § 151f");

    const description = "Komentár k NÁVRHU nového Občianskeho zákonníka SR (rekodifikácia, § 1–2145) — NÁVRH, nie platné právo";
    expect(extractHumanTitle("Komentar-SK-NOZ-navrh", description)).toBe("Komentár k návrhu nového Občianskeho zákonníka SR");
    expect(extractLawNumber("Komentar-SK-NOZ-navrh", description)).toBe("návrh");
  });
});
