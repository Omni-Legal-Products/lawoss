import { describe, expect, test } from "bun:test";
import { parseSlovLexPortalProvisions, PrimarySourceVerifier } from "./verify-primary.js";

describe("PrimarySourceVerifier (e-Sbírka + Slov-Lex)", () => {
  test("overí český predpis z verejnej e-Sbírky a odhalí novelu po dátume konsolidácie", async () => {
    let calls = 0;
    const verifier = new PrimarySourceVerifier(async (input) => {
      calls++;
      const url = String(input);
      if (url.includes("/sbr-cache/dokumenty-sbirky/%2Fsb%2F1963%2F99") && url.includes("/fragmenty")) {
        return Response.json({
          pocetStranek: 1,
          seznam: [
            {
              eli: "/eli/cz/sb/1963/99/2026-06-01/par_120",
              kodTypuFragmentu: "Paragraf",
              xhtml: "<p>§ 120</p>",
            },
            {
              eli: "/eli/cz/sb/1963/99/2026-06-01/par_120/odst_1",
              kodTypuFragmentu: "Odstavec",
              xhtml: "<p>(1) Účastníci jsou povinni označit důkazy k prokázání svých tvrzení.</p>",
            },
          ],
        });
      }
      if (url.includes("/sbr-cache/dokumenty-sbirky/%2Fsb%2F1963%2F99")) {
        return Response.json({
          nazev: "Občanský soudní řád",
          uplnaCitace: "zákon č. 99/1963 Sb., občanský soudní řád",
          datumUcinnostiZneniOd: "2026-06-01",
          datumUcinnostiZneniDo: null,
        });
      }
      return new Response(null, { status: 404 });
    });

    const first = await verifier.verifyProvision({
      jurisdiction: "cz",
      lawNumber: "99/1963 Sb.",
      provisionKey: "120",
      provisionLabel: "§ 120",
      consolidationDate: "2026-01-01",
    });

    expect(first.status).toBe("verified");
    expect(first.source).toBe("esbirka");
    expect(first.officialText).toContain("Účastníci jsou povinni označit důkazy");
    expect(first.amendedAfterConsolidation).toBe(true);
    expect(first.sourceUrl).toContain("https://e-sbirka.gov.cz/sb/1963/99/");

    // Opakované volanie využije 30-min cache bez nového sieťového dotazu
    const callsAfterFirst = calls;
    const second = await verifier.verifyProvision({
      jurisdiction: "cz",
      lawNumber: "99/1963 Sb.",
      provisionKey: "120",
      provisionLabel: "§ 120",
      consolidationDate: "2026-01-01",
    });
    expect(second.status).toBe("verified");
    expect(calls).toBe(callsAfterFirst);
  });

  test("overí slovenský zákon zo Slov-Lex .portal HTML a ignoruje div.citat aj div.obsah", async () => {
    const samplePortal = `
      <div class="obsah"><div class="paragraf" id="paragraf-3"><div class="text">Obsah link</div></div></div>
      <div class="paragraf" id="paragraf-3">
        <div class="paragrafOznacenie">§ 3</div>
        <div class="paragrafNadpis">Pôsobnosť</div>
        <div class="odsek"><div class="odsekOznacenie">(1)</div><div class="text">Trestný zákon platí pre činy spáchané na území SR.</div></div>
      </div>
      <div class="clanok"><div class="citat"><div class="paragraf" id="paragraf-99"><div class="text">Citované</div></div></div></div>
    `;
    const parsedMap = parseSlovLexPortalProvisions(samplePortal);
    expect(parsedMap.get("3")).toContain("Trestný zákon platí pre činy spáchané na území SR.");
    expect(parsedMap.has("99")).toBe(false);

    const verifier = new PrimarySourceVerifier(async (input) => {
      const url = String(input);
      if (url.includes("/vyhladavanie/predpisZbierky/znenie")) {
        return Response.json({ docs: [{ iri: "/SK/ZZ/2005/300/20260101" }] });
      }
      if (url.includes("/vyhladavanie/predpisZbierky/rozsirene")) {
        return Response.json({
          docs: [{ nazov: "Trestný zákon", cislo: "300/2005 Z. z.", ucinnyOd: "2026-01-01" }],
        });
      }
      if (url.includes("static.slov-lex.sk/static/SK/ZZ/2005/300/20260101.portal")) {
        return new Response(samplePortal, { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const sk = await verifier.verifyProvision({
      jurisdiction: "sk",
      lawNumber: "300/2005 Z. z.",
      provisionKey: "3",
      provisionLabel: "§ 3",
      consolidationDate: "2026-01-01",
    });

    expect(sk.status).toBe("verified");
    expect(sk.source).toBe("slovlex");
    expect(sk.amendedAfterConsolidation).toBe(false);
    expect(sk.officialText).toContain("Trestný zákon platí");
  });

  test("graceful fallback pri výpadku externého zdroja", async () => {
    const verifier = new PrimarySourceVerifier(async () => new Response(null, { status: 503 }));
    const res = await verifier.verifyProvision({
      jurisdiction: "cz",
      lawNumber: "99/1963 Sb.",
      provisionKey: "120",
      provisionLabel: "§ 120",
      consolidationDate: "2026-01-01",
    });
    expect(res.status).toBe("unavailable");
    expect(res.officialText).toBeNull();
  });
});
