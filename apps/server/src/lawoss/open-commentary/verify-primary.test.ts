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

/** e-Sbírka s jedným predpisom v dvoch zneniach; fragmenty sú rozdelené na dve stránky. */
function esbirka(options: { failPage?: number } = {}) {
  const paths: string[] = [];
  const fragment = (eli: string, xhtml: string, kodTypuFragmentu = "Odstavec") => ({ eli: `/eli/cz/sb/2012/89/${eli}`, xhtml, kodTypuFragmentu, staleUrl: `/sb/2012/89/2014-01-01#${eli.split("/").pop()}` });
  const verifier = new PrimarySourceVerifier(async (input) => {
    const path = decodeURIComponent(String(input)).split("/dokumenty-sbirky/")[1] ?? "";
    paths.push(path);
    if (!path.startsWith("/sb/2012/89/") || path.startsWith("/sb/2012/89/2010")) return Response.json({ chyby: [{ kod: "DOKUMENT_NENALEZEN" }] }, { status: 404 });
    const page = /cisloStranky=(\d+)/.exec(path);
    if (!page) return Response.json({ nazev: "občanský zákoník", uplnaCitace: "Zákon č. 89/2012 Sb., občanský zákoník", datumUcinnostiZneniOd: path.endsWith("2016-05-01") ? "2014-01-01" : "2026-01-01" });
    if (Number(page[1]) === options.failPage) return new Response(null, { status: 502 });
    return Response.json({ pocetStranek: 2, seznam: page[1] === "0"
      ? [fragment("par_1", "§ 1", "Paragraf"), fragment("par_1/odst_1", "<var>(1)</var> Ustanovení <czechvoc-termin>právního řádu</czechvoc-termin> , vymezující práva."), fragment("dil_2", "Díl 2 Výklad právních předpisů", "Dil"), fragment("par_2", "§ 2", "Paragraf")]
      : [fragment("par_2/odst_1", "(1) Každé ustanovení lze vykládat."), fragment("priloha_1", "Příloha č. 1", "Priloha")] });
  });
  return { verifier, paths };
}
const oz = { jurisdiction: "cz", number: "89", year: "2012" } as const;

describe("úradný text citovaného ustanovenia (návrh č. 97)", () => {
  test("číta znenie k danému dňu, paragraf cez hranicu stránok a bez nadpisu ďalšieho dielu", async () => {
    const { verifier, paths } = esbirka();
    const first = await verifier.officialText({ ...oz, provision: "1", date: "2016-05-01" });
    expect(first).toMatchObject({ status: "found", source: "esbirka", date: "2016-05-01", effectiveFrom: "2014-01-01", sourceUrl: "https://e-sbirka.gov.cz/sb/2012/89/2014-01-01#par_1" });
    expect(first.text).toBe("§ 1\n(1) Ustanovení právního řádu, vymezující práva.");
    expect((await verifier.officialText({ ...oz, provision: "2", date: "2016-05-01" })).text).toBe("§ 2\n(1) Každé ustanovení lze vykládat.");
    expect(paths.every((path) => path.includes("/2016-05-01"))).toBe(true);
    // Iný deň je iné znenie, nie cache.
    expect((await verifier.officialText({ ...oz, provision: "1", date: "2026-12-30" })).effectiveFrom).toBe("2026-01-01");
  });

  test("rozlíši neexistujúci paragraf, neexistujúci predpis a výpadok", async () => {
    const { verifier } = esbirka();
    expect((await verifier.officialText({ ...oz, provision: "9910" })).status).toBe("provision_not_found");
    expect(await verifier.officialText({ ...oz, number: "9999", provision: "1" })).toMatchObject({ status: "law_not_found", sourceUrl: null });
    expect((await verifier.officialText({ ...oz, provision: "1", date: "2010-01-01" })).status).toBe("law_not_found");
    // Stratená stránka by z § 2 spravila neexistujúci paragraf.
    expect((await esbirka({ failPage: 1 }).verifier.officialText({ ...oz, provision: "9910" })).status).toBe("unavailable");
    expect((await new PrimarySourceVerifier(async () => new Response("Not found", { status: 404 })).officialText({ ...oz, provision: "1" })).status).toBe("unavailable");
  });

  test("súbežné citácie toho istého predpisu ho stiahnu raz a chyba sa nezapamätá", async () => {
    const { verifier, paths } = esbirka();
    await Promise.all(["1", "2", "3"].map((provision) => verifier.officialText({ ...oz, provision })));
    expect(paths.length).toBe(3);
    let online = false;
    const { verifier: later } = esbirka();
    const flaky = new PrimarySourceVerifier((input, init) => online ? Reflect.get(later, "fetchImpl")(input, init) : Promise.reject(new Error("offline")));
    expect((await flaky.officialText({ ...oz, provision: "1" })).status).toBe("unavailable");
    online = true;
    expect((await flaky.officialText({ ...oz, provision: "1" })).status).toBe("found");
  });

  test("v pamäti ostane najviac osem predpisov, najdlhšie nepoužitý odíde prvý", async () => {
    const fetched: string[] = [];
    const verifier = new PrimarySourceVerifier(async (input) => {
      const path = decodeURIComponent(String(input));
      if (!path.includes("/fragmenty")) { fetched.push(/\/2000\/(\d+)\//.exec(path)![1]); return Response.json({ nazev: "x" }); }
      return Response.json({ pocetStranek: 1, seznam: [{ eli: "/eli/cz/sb/2000/1/par_1", kodTypuFragmentu: "Paragraf", xhtml: "§ 1" }] });
    });
    const read = (number: number) => verifier.officialText({ jurisdiction: "cz", number: String(number), year: "2000", provision: "1", date: "2026-01-01" });
    for (let number = 1; number <= 8; number++) await read(number);
    await read(1);
    await read(9);
    await read(1);
    await read(2);
    expect(fetched).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "2"]);
  });

  test("Slov-Lex: znenie k dňu, odkaz na paragraf, dlhý paragraf vcelku a prázdny zoznam ako nenájdený predpis", async () => {
    const urls: string[] = [];
    const long = `<div class="text">${"Dlhý text ustanovenia. ".repeat(2_500)}Posledná veta.</div>`;
    const portal = `<div class="cast"><div class="paragraf" id="paragraf-77"><div>§ 77</div><div class="odsek"><div class="odsekOznacenie">(1)</div><div class="text"> Lehota je dva\n     mesiace podľa <a href="#x">§ 64</a>.</div></div>${long}</div></div><div class="castOznacenie">DRUHÁ ČASŤ</div><div class="paragraf" id="paragraf-78"><div>§ 78</div><div class="text">Ďalší.</div></div>`;
    const verifier = new PrimarySourceVerifier(async (input) => {
      const url = decodeURIComponent(String(input));
      urls.push(url);
      if (url.includes("/znenie?")) return Response.json({ docs: url.includes("/SK/ZZ/2001/311") ? [{ iri: "/SK/ZZ/2001/311/20200101" }] : [] });
      if (url.includes("/rozsirene")) return Response.json({ docs: [{ nazov: "Zákonník práce", cislo: "311/2001 Z. z.", ucinnyOd: "2020-01-01T00:00:00Z" }] });
      return new Response(portal);
    });
    const zp = { jurisdiction: "sk", number: "311", year: "2001", date: "2020-03-01" } as const;
    const found = await verifier.officialText({ ...zp, provision: "77" });
    expect(found).toMatchObject({ status: "found", lawTitle: "Zákonník práce", effectiveFrom: "2020-01-01", sourceUrl: "https://static.slov-lex.sk/static/SK/ZZ/2001/311/20200101.html#paragraf-77" });
    // Zalomenie v HTML nie je nový odsek, číslo odseku stojí pri texte a nadpis ďalšej časti k § nepatrí.
    expect(found.text).toStartWith("§ 77\n(1) Lehota je dva mesiace podľa § 64.\nDlhý text");
    expect(found.text).toEndWith("Posledná veta.");
    expect(urls[0]).toContain("zodpovedajucaUcinnost=2020-03-01");
    expect((await verifier.officialText({ ...zp, provision: "9977" })).status).toBe("provision_not_found");
    expect((await verifier.officialText({ ...zp, number: "9999", provision: "1" })).status).toBe("law_not_found");
    // Stránka bez rozpoznaných paragrafov (zmena portálu) nie je dôkaz, že paragraf neexistuje.
    const changed = new PrimarySourceVerifier(async (input) => String(input).includes("api-gateway") ? Response.json({ docs: [{ iri: "/SK/ZZ/2001/311/20200101" }] }) : new Response("<html></html>"));
    expect((await changed.officialText({ ...zp, provision: "77" })).status).toBe("unavailable");
  });
});
