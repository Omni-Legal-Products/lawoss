import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { buildMemoryModel } from "../src/lawoss/lite/memory-model";
import { MemoryView } from "../src/lawoss/lite/pages/memory-page";
import { lawossRouteTitle } from "../src/lawoss/shell/routes";
import { MEMORY_PATH } from "../src/lawoss/lite/links";
import { practiceMemoryInputs } from "./lawoss-practice-memory.fixture";

describe("stránka Pamäť", () => {
  const model = buildMemoryModel({ inputs: practiceMemoryInputs() });

  test("vrstvy: kancelária a klient sa započítajú raz, aj keď ich zdieľa viac prípadov", () => {
    expect(model.layers.office.records).toBe(6);
    expect(model.layers.client.records).toBe(2);
    expect(model.layers.matter.records).toBe(6);
    expect(model.matterCount).toBe(3);
    expect(model.office.rules.map((i) => i.id)).toEqual(["R-102", "R-101"]);
    expect(model.office.lessons.map((i) => i.id)).toEqual(["L-005", "L-004"]);
    expect(model.office.sources.map((i) => i.id)).toEqual(["A-001"]);
    expect(model.office.banned.map((i) => i.id)).toEqual(["A-002"]);
  });

  test("klienti, overenie a zápisy", () => {
    expect(model.clients.map((c) => [c.title, c.records, c.matterRecords, c.matters])).toEqual([["Ján Novák", 2, 4, 2], ["Stavby Horec s.r.o.", 0, 2, 1]]);
    // A-002 (necitovať) sa medzi živé záznamy nepočíta.
    expect(model.verification).toEqual({ human: 6, machine: 0, proposal: 1, none: 6 });
    expect(model.events[0]).toMatchObject({ date: "2026-12-11", text: "Doručená výpoveď." });
    expect(model.events[0]?.item.owner?.title).toBe("2026-019 Novák nájom");
    expect(model.activity.get("2026-12-08")).toBe(2);
  });

  test("stránka ukazuje pamäť, nie lehoty ani úlohy prípadu", () => {
    const out = renderToStaticMarkup(<MemoryRouter><MemoryView model={model} locale="sk" todayIso="2026-12-11" /></MemoryRouter>);
    expect(out).toContain('data-lawoss-lite="memory"');
    for (const text of ["Čo LAWOSS vie o vašej praxi", "Tri vrstvy pamäte", "Rytmus pamäte", "Kto za tým stojí", "Posledné zápisy", "Pamäť kancelárie", "Pamäť klientov",
      "Pravidlá", "Poučenia", "Pramene", "Necitovať", "Podania podpisuje len partner", "Ján Novák", "Overené človekom · JUDr. Eva Testová"]) expect(out).toContain(text);
    for (const text of ["Lehoty a úlohy", "Ďalší krok", "Otvorené úlohy", "data-lawoss-tile"]) expect(out).not.toContain(text);
    expect(out).toContain('href="/klienti?klient=client%3AKlienti%2FNov%C3%A1k"');
    // Dátum ako kalendárový lístok, nie surový RRRR-MM-DD.
    expect(out).toContain('<time class="lw-mem-leaf" dateTime="2026-12-11" data-today="true">');
  });

  test("prázdna pamäť a CZ texty", () => {
    const empty = renderToStaticMarkup(<MemoryRouter><MemoryView model={buildMemoryModel({ inputs: [] })} locale="cs" todayIso="2026-12-11" /></MemoryRouter>);
    expect(empty).toContain("Co LAWOSS ví o vaší praxi");
    expect(empty).toContain("Paměť je zatím prázdná.");
    expect(lawossRouteTitle(MEMORY_PATH, "lite")).toBeDefined();
  });
});
