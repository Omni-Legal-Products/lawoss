import { describe, expect, test } from "bun:test";
import { diffWording } from "../src/lawoss/domains/commentary/wording-diff";

const commentary =
  "> V bezpodielovom spoluvlastníctve manželov je všetko, čo môže byť predmetom vlastníctva a čo nadobudol niektorý z manželov, ktorému bola vec vydaná ako právnemu nástupcovi pôvodného vlastníka.";

describe("porovnanie znenia komentára s primárnym prameňom", () => {
  test("nadpis ustanovenia, zalomenia a značka poznámky pod čiarou nie sú rozdiel", () => {
    const official =
      "§ 143\n\nV bezpodielovom spoluvlastníctve manželov je všetko, čo môže byť predmetom vlastníctva\na čo nadobudol niektorý z manželov, ktorému bola vec vydaná ako právnemu nástupcovi pôvodného vlastníka. 3 )";
    const diff = diffWording(commentary, official, "§ 143");
    expect(diff?.identical).toBe(true);
    expect(diff?.changes).toBe(0);
  });

  test("zmenené a doplnené slová sa počítajú ako samostatné miesta", () => {
    const official = commentary
      .replace("niektorý z manželov", "ktorýkoľvek z manželov")
      .replace("pôvodného vlastníka.", "pôvodného vlastníka, ak sa nedohodli inak.");
    const diff = diffWording(commentary, official, "§ 143");
    expect(diff?.identical).toBe(false);
    expect(diff?.changes).toBe(2);
    expect(diff?.segments.at(-1)).toEqual({ kind: "same", text: ".", glued: true });
    expect(diff?.segments.filter((s) => s.kind === "removed").map((s) => s.text)).toEqual(["niektorý"]);
    expect(diff?.segments.filter((s) => s.kind === "added").map((s) => s.text)).toEqual(["ktorýkoľvek", ", ak sa nedohodli inak"]);
  });

  test("číslovanie odsekov (1) ostáva a jeho zmena je rozdiel", () => {
    expect(diffWording("(1) Prvý odsek.", "(1) Prvý odsek.")?.identical).toBe(true);
    expect(diffWording("(1) Prvý odsek.", "(2) Prvý odsek.")?.identical).toBe(false);
  });

  // Audit L007-01: „ods. 2)“ sa bral ako značka poznámky a rozdiel v čísle odseku sa stratil.
  test("zmenené číslo pred zátvorkou v texte je rozdiel, značka poznámky nie", () => {
    const differs = (a: string, b: string) => diffWording(a, b)?.identical === false;
    expect(differs("Postup podľa predpisu (§ 12 ods. 2) platí.", "Postup podľa predpisu (§ 12 ods. 3) platí.")).toBe(true);
    expect(differs("Lehota (do 15) dní platí.", "Lehota (do 30) dní platí.")).toBe(true);
    expect(differs("(1) Nárok (§ 5 ods. 1 písm. a) a § 12 ods. 2) zaniká.", "(1) Nárok (§ 5 ods. 1 písm. a) a § 12 ods. 4) zaniká.")).toBe(true);
    expect(differs("(1) Postupuje sa podľa osobitného predpisu.", "(1) Postupuje sa podľa osobitného predpisu. 5)")).toBe(false);
    expect(differs("(1) Úrad (ďalej len „úrad“) koná, ak to zákon ustanoví.", "(1) Úrad (ďalej len „úrad“) 12) koná, 3a) ak to zákon ustanoví.")).toBe(false);
  });

  test("bez jedného z textov sa neporovnáva", () => {
    expect(diffWording(commentary, null)).toBeNull();
    expect(diffWording("  ", commentary)).toBeNull();
  });
});
