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

  test("bez jedného z textov sa neporovnáva", () => {
    expect(diffWording(commentary, null)).toBeNull();
    expect(diffWording("  ", commentary)).toBeNull();
  });
});
