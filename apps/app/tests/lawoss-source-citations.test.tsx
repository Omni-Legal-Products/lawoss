/** @jsxImportSource react */
// Návrh č. 97, fáza 1: citácia predpisu ako odkaz, porovnanie citátu s úradným textom a štyri stavy.
import { afterEach, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { renderToStaticMarkup } from "react-dom/server";
import { citedSubsections, parseCitation, parseSourceCitation, prepareSourceCitations, sourceCitations, withoutSourceLinks, type OfficialTextResult } from "@legalwork/types/lawoss-source-citation";
import { currentLocale, setLocale } from "../src/i18n";
import { MessageListProvider } from "../src/components/chat/message-list-provider";
import { CitedSources, citedSources, sourceCitationHtml } from "../src/lawoss/chat/source-citations";
import { LegalSourcePanel, OfficialText } from "../src/lawoss/chat/legal-source-panel";
import { findQuote, findQuoteIn } from "../src/lawoss/chat/source-quote";
import { checkSource, requestSource, resetSourcesForTest, sourceEntry, subscribeSources, textForClipboard, type SourceClient } from "../src/lawoss/chat/source-store";
import { legalSourceTab, restoreLegalSourceTab } from "../src/lawoss/chat/source-tab";

const original = currentLocale();
afterEach(() => { setLocale(original); resetSourcesForTest(); });

const TEXT = "§ 77\nNeplatnosť skončenia pracovného pomeru výpoveďou, okamžitým skončením, skončením v skúšobnej dobe alebo dohodou môže zamestnanec, ako aj zamestnávateľ uplatniť na súde najneskôr v lehote dvoch mesiacov odo dňa, keď sa mal pracovný pomer skončiť.";
const URL_77 = "https://static.slov-lex.sk/static/SK/ZZ/2001/311/20261202.html#paragraf-77";
const LINK = '[§ 77 Zákonníka práce](lawoss-zdroj://sk/predpis/311/2001/77?k=2026-12-30 "najneskôr v lehote dvoch mesiacov")';
const target = parseSourceCitation("lawoss-zdroj://sk/predpis/311/2001/77?k=2026-12-30")!;

const official = (value: Partial<OfficialTextResult> = {}): OfficialTextResult => ({
  status: "found", source: "slovlex", lawTitle: "Zákonník práce", citation: "311/2001 Z. z.", text: TEXT, date: "2026-12-30",
  effectiveFrom: "2026-12-02", effectiveTo: null, sourceUrl: URL_77, checkedAt: "2026-12-30T12:00:00.000Z", ...value,
});
function client(respond: (path: string) => unknown) {
  const paths: string[] = [];
  const value: SourceClient = {
    lawossCommentaryRequest: async (_method: string, path: string) => { paths.push(path); return respond(path) as never; },
  };
  return { value, paths };
}
const settled = (done: () => boolean) => new Promise<void>((resolve) => {
  if (done()) return resolve();
  const stop = subscribeSources(() => { if (done()) { stop(); resolve(); } });
});
async function load(result: () => unknown) {
  const source = client(result);
  requestSource(source.value, target);
  await settled(() => sourceEntry(target)?.loading === false);
  return source;
}
const answer = (...texts: string[]): UIMessage[] => [{ id: "a1", role: "assistant", parts: texts.map((text) => ({ type: "text", text })) }];
const noop = () => {};
const list = (messages: UIMessage[]) => renderToStaticMarkup(<MessageListProvider workspaceId="syn" sessionId="chat-1" showThinking={false} developerMode={false} displaySuggestions={false}
  providerConnectedCount={1} dispatchAction={noop} setPrompt={noop} onRevertToUserMessage={noop} onForkAtMessage={noop} onEditUserMessage={noop}><CitedSources messages={messages} automatic /></MessageListProvider>);

test("odkaz sa rozoberie aj s drobnými odchýlkami modelu", () => {
  expect(target).toEqual({ jurisdiction: "sk", number: "311", year: "2001", provision: "77", date: "2026-12-30" });
  expect(parseSourceCitation("lawoss-zdroj://sk/predpis/2001/311/%C2%A777")).toEqual({ ...target, date: null });
  expect(parseSourceCitation("lawoss-zdroj://cs/predpis/89/2012/par-2910")).toEqual({ jurisdiction: "cz", number: "89", year: "2012", provision: "2910", date: null });
  expect(parseSourceCitation("lawoss-zdroj:sk/predpis/40/1964/5A")?.provision).toBe("5a");
});

test("neúplná alebo neznáma citácia nie je odkaz a neplatný dátum sa neopraví na dnešok", () => {
  for (const href of [
    "lawoss-zdroj://sk/predpis/311/2001/77?k=2026-02-30", "lawoss-zdroj://sk/predpis/311/2001/cl-5", "lawoss-zdroj://pl/predpis/311/2001/77",
    "lawoss-zdroj://sk/rozhodnutie/ECLI:SK:NSSR:2026:9900000001.1", "lawoss-zdroj://sk/predpis/311/01/77", "https://example.com/predpis/311/2001/77",
  ]) expect(parseSourceCitation(href)).toBeNull();
  expect(sourceCitationHtml("lawoss-zdroj://sk/rozhodnutie/X", null, "99CdoPr/3/2026")).toBe("99CdoPr/3/2026");
  expect(sourceCitationHtml("https://example.com", null, "web")).toBeNull();
});

test("vnorené úvodzovky v citáte odkaz nerozbijú a rozpísaný odkaz ukáže len názov", () => {
  const nested = '[§ 1](lawoss-zdroj://cz/predpis/89/2012/1 "tzv. "dobré mravy" (srov. výše)") a dál';
  expect(sourceCitations(nested)[0]?.quote).toBe('tzv. "dobré mravy" (srov. výše)');
  expect(prepareSourceCitations(nested, false)).toContain('"tzv. \\"dobré mravy\\" (srov. výše)")');
  expect(prepareSourceCitations(prepareSourceCitations(nested, false), false)).toBe(prepareSourceCitations(nested, false));
  for (const cut of [24, 30, 60, 90, LINK.length - 1]) expect(prepareSourceCitations(`Lehota (${LINK.slice(0, cut)}`, true)).toBe("Lehota (§ 77 Zákonníka práce");
  expect(prepareSourceCitations(`${LINK} a [§ 78 ZP](lawoss-zdroj://sk`, true)).toBe(`${LINK} a § 78 ZP`);
  expect(prepareSourceCitations(`${LINK}.`, true)).toBe(`${LINK}.`);
  expect(prepareSourceCitations("[web](https://example.com", true)).toBe("[web](https://example.com");
});

test("citát sa nájde napriek medzerám, úvodzovkám, číslam odsekov a poznámkam pod čiarou", () => {
  const range = findQuote(TEXT, "Najneskôr v lehote  dvoch mesiacov,");
  expect(range?.map(({ start, end }) => TEXT.slice(start, end))).toEqual(["najneskôr v lehote dvoch mesiacov"]);
  const marked = "(1) Premlčacia doba je trojročná.12) (2) Právo sa „premlčí“ – vždy.";
  expect(findQuote(marked, 'doba je trojročná. Právo sa "premlčí" - vždy')).not.toBeNull();
  const omitted = findQuote(TEXT, "Neplatnosť skončenia pracovného pomeru […] uplatniť na súde");
  expect(omitted?.length).toBe(2);
});

test("čísla odsekov sa prečítajú z názvu citácie, aj keď je v ňom viac paragrafov", () => {
  for (const [label, expected] of [
    ["§ 61 ods. 1 a 2 Zákonníka práce", ["1", "2"]], ["§ 2254 odst. 1 zákona č. 89/2012 Sb.", ["1"]], ["§ 9 ods. 1 až 3", ["1", "2", "3"]], ["§ 9 ods. 1, 3 a 4a písm. b)", ["1", "3", "4a"]],
    ["odsek 2", ["2"]], ["podľa odseku 3", ["3"]], ["podle odstavce 2", ["2"]], ["§ 77 Zákonníka práce", []], ["§ 61 zákona č. 311/2001 Z. z.", []],
  ] as const) expect([label, citedSubsections(label, label.match(/\d+/)![0])]).toEqual([label, [...expected]]);
  expect(citedSubsections("§ 61 ods. 1 a § 63 ods. 5 ZP", "63")).toEqual(["5"]);
  expect(citedSubsections("§ 61 ods. 1 a § 63 ZP", "63")).toEqual([]);
});

const REPEATED = "§ 9\n(1) Zmluva musí byť písomná.\na) Výpoveď musí mať písomnú formu.\n(2) Nájomca platí vopred podľa odseku (1).\nVýpoveď musí mať písomnú formu.\n(2a) Iné dojednanie je neplatné.";
test("veta, ktorá sa v paragrafe opakuje, sa zvýrazní v citovanom odseku, inak v celom paragrafe", () => {
  const sentence = "Výpoveď musí mať písomnú formu";
  const place = (...subsections: string[]) => findQuoteIn(REPEATED, sentence, subsections)?.[0].start;
  const [first, second] = [REPEATED.indexOf(sentence), REPEATED.lastIndexOf(sentence)];
  expect([place(), place("1"), place("2"), place("7", "2")]).toEqual([first, first, second, second]);
  // V odseku 2a ani v neexistujúcom odseku veta nie je: stav ostane „text sedí“ podľa celého paragrafu.
  expect([place("2a"), place("7")]).toEqual([first, first]);
  // Citát cez hranicu odsekov.
  expect(findQuoteIn(REPEATED, "podľa odseku (1). Výpoveď musí mať písomnú formu. Iné dojednanie", ["2"])).not.toBeNull();
  expect(findQuoteIn(REPEATED, "Výpoveď musí mať ústnu formu", ["2"])).toBeNull();
});

test("zmenené, doplnené alebo z polovice slova vybraté znenie nesedí", () => {
  expect(findQuote(TEXT, "najneskôr v lehote troch mesiacov")).toBeNull();
  expect(findQuote(TEXT, "uplatniť na súde … Neplatnosť skončenia")).toBeNull();
  expect(findQuote("Zamestnanec nemá nárok na náhradu mzdy.", "má nárok na náhradu mzdy")).toBeNull();
  expect(findQuote("Lehota je 12 mesiacov.", "Lehota je 1")).toBeNull();
});

test("citát cez výpočet nájde s písmenami aj bez nich, iné slová nie", () => {
  const list = "(1) Dlužník je v úpadku, jestliže má\na) více věřitelů a\nb) peněžité závazky podle písm. a) po dobu delší 30 dnů.";
  expect(findQuote(list, "Dlužník je v úpadku, jestliže má více věřitelů")).not.toBeNull();
  expect(findQuote(list, "jestliže má a) více věřitelů a b) peněžité závazky")).not.toBeNull();
  expect(findQuote(list, "jestliže má jednoho věřitele")).toBeNull();
  expect(findQuote(list, "peněžité závazky podle písm. b) po dobu")).toBeNull();
});

test("text sedí, nesedí a citácia bez citátu ostane neoverená", async () => {
  const source = await load(() => official());
  expect(source.paths).toEqual(["/official-text?jurisdiction=sk&number=311&year=2001&provision=77&date=2026-12-30"]);
  expect(checkSource(target, "najneskôr v lehote dvoch mesiacov").state).toBe("match");
  expect(checkSource(target, "najneskôr v lehote troch mesiacov").state).toBe("mismatch");
  expect(checkSource(target, null)).toMatchObject({ state: "unverified", reason: "no_quote" });
  expect(checkSource(target, "na súde")).toMatchObject({ state: "unverified", reason: "no_quote" });
});

test("nenájdený zdroj a výpadok sú dva rôzne stavy; výpadok sa dá zopakovať", async () => {
  await load(() => official({ status: "provision_not_found", text: null }));
  expect(checkSource(target, "čokoľvek dostatočne dlhé").state).toBe("not_found");
  resetSourcesForTest();
  await load(() => official({ status: "unavailable", text: null }));
  expect(checkSource(target, "čokoľvek dostatočne dlhé")).toMatchObject({ state: "unverified", reason: "unavailable" });
  resetSourcesForTest();
  const broken = await load(() => { throw new Error("offline"); });
  expect(checkSource(target, "čokoľvek dostatočne dlhé")).toMatchObject({ state: "unverified", reason: "unavailable" });
  requestSource(broken.value, target);
  expect(broken.paths.length).toBe(1);
  requestSource(client(() => official()).value, target, { retry: true });
  await settled(() => sourceEntry(target)?.result?.status === "found");
  expect(checkSource(target, "najneskôr v lehote dvoch mesiacov").state).toBe("match");
});

test("naraz bežia najviac dve kontroly a klik predbehne ostatné", async () => {
  const started: string[] = [];
  const release: Array<() => void> = [];
  const slow: SourceClient = { lawossCommentaryRequest: (_method: string, path: string) => {
    started.push(/provision=(\w+)/.exec(path)![1]);
    return new Promise((resolve) => release.push(() => resolve(official() as never)));
  } };
  for (const provision of ["1", "2", "3", "4"]) requestSource(slow, { ...target, provision });
  requestSource(slow, { ...target, provision: "9" }, { urgent: true });
  expect(started).toEqual(["1", "2"]);
  release[0]();
  await settled(() => started.length === 3 || sourceEntry({ ...target, provision: "1" })?.loading === false);
  await Bun.sleep(0);
  expect(started).toEqual(["1", "2", "9"]);
  while (started.length < 5 || release.length) { release.splice(0).forEach((done) => done()); await Bun.sleep(0); }
  expect(started).toEqual(["1", "2", "9", "3", "4"]);
});

test("vlastná schéma nie je v href a citát je bezpečne v atribúte", () => {
  expect(sourceCitationHtml("lawoss-zdroj://sk/predpis/311/2001/77", 'a "b" <i>', "§ 77")).toBe(
    '<a role="button" tabindex="0" class="lw-src-link" data-lawoss-source="lawoss-zdroj://sk/predpis/311/2001/77" data-lawoss-quote="a &quot;b&quot; &lt;i&gt;">§ 77</a>');
});

test("zoznam ukáže každý zdroj raz, s dátumom znenia a najhorším stavom", async () => {
  setLocale("sk");
  const messages = answer(LINK, `Ešte raz ${LINK} a [§ 77 ZP](lawoss-zdroj://sk/predpis/311/2001/77?k=2026-12-30 "v lehote piatich mesiacov")`);
  expect(citedSources(messages)).toHaveLength(1);
  expect(citedSources([{ ...messages[0], role: "user" }])).toHaveLength(0);
  expect(list(answer("Bez citácie."))).toBe("");
  await load(() => official());
  const html = list(messages);
  expect(html.match(/<li>/g)?.length).toBe(1);
  expect(html).toContain("znenie od 2. 12. 2026");
  expect(html).toContain('data-state="mismatch"');
  expect(html).toContain("Správnosť právneho záveru nepotvrdzuje");
  expect(list(answer(LINK))).toContain("text sedí");
});

test("panel zvýrazní pasáž a pri nesúlade ukáže citát aj skutočný text", async () => {
  setLocale("sk");
  await load(() => official());
  const good = renderToStaticMarkup(<LegalSourcePanel client={null} tab={legalSourceTab(target, "§ 77 Zákonníka práce", "najneskôr v lehote dvoch mesiacov")} />);
  expect(good).toContain("<mark>najneskôr v lehote dvoch mesiacov</mark>");
  expect(good).toContain("Zákonník práce (311/2001 Z. z.)");
  expect(good).toContain("Otvoriť úradný zdroj (Slov-Lex)");
  const bad = renderToStaticMarkup(<LegalSourcePanel client={null} tab={legalSourceTab(target, "§ 77 Zákonníka práce", "najneskôr v lehote troch mesiacov")} />);
  expect(bad).toContain("<blockquote>najneskôr v lehote troch mesiacov</blockquote>");
  expect(bad).toContain("odo dňa, keď sa mal pracovný pomer skončiť");
  expect(bad).not.toContain("<mark>");
  expect(renderToStaticMarkup(<OfficialText text={"prvý odsek\ndruhý odsek"} ranges={[{ start: 5, end: 16 }]} />)).toBe("<p>prvý <mark>odsek</mark></p><p><mark>druhý</mark> odsek</p>");
});

test("panel aj zoznam zvýraznia opakovanú vetu v odseku, ktorý citácia uvádza", async () => {
  setLocale("sk");
  await load(() => official({ text: REPEATED }));
  const panel = (label: string) => renderToStaticMarkup(<LegalSourcePanel client={null} tab={legalSourceTab(target, label, "Výpoveď musí mať písomnú formu")} />);
  expect(panel("§ 77 ods. 2 ZP")).toContain("<p><mark>Výpoveď musí mať písomnú formu</mark>.</p>");
  expect(panel("§ 77 ods. 1 ZP")).toContain("<p>a) <mark>Výpoveď musí mať písomnú formu</mark>.</p>");
  const link = (subsection: number, quote: string) => `[§ 77 ods. ${subsection} ZP](lawoss-zdroj://sk/predpis/311/2001/77?k=2026-12-30 "${quote}")`;
  const [source] = citedSources(answer(`${link(1, "Zmluva musí byť písomná")} ${link(2, "Výpoveď musí mať písomnú formu")}`));
  expect(source.quotes.map(({ label }) => label)).toEqual(["§ 77 ods. 1 ZP", "§ 77 ods. 2 ZP"]);
});

test("schránka dostane úradnú adresu, inak len názov citácie", async () => {
  expect(textForClipboard(`Lehota (${LINK}).`)).toBe("Lehota (§ 77 Zákonníka práce).");
  await load(() => official());
  expect(textForClipboard(`Lehota (${LINK}).`)).toBe(`Lehota ([§ 77 Zákonníka práce](${URL_77})).`);
  expect(withoutSourceLinks("[NS SR](lawoss-zdroj://sk/rozhodnutie/X) lawoss-zdroj://sk/predpis/1/2000/1")).toBe("NS SR ");
});

test("karta panela sa po reštarte obnoví len s platnou citáciou", () => {
  const tab = legalSourceTab(target, "§ 77 ZP", "najneskôr");
  expect(restoreLegalSourceTab({ ...tab })).toEqual(tab);
  expect(restoreLegalSourceTab({ ...tab, href: "https://example.com" })).toBeNull();
  expect(legalSourceTab({ ...target, date: null }, "§ 77 ZP", null).href).toMatch(/\?k=\d{4}-\d{2}-\d{2}$/);
});

const DECISION = "[99CdoPr/3/2026, bod 22](lawoss-zdroj://sk/rozhodnutie/ECLI:SK:NSSR:2026:9900000001.1?bod=22 \"lehoty pripadol na 30. januára 2024\")";
const decision = parseCitation("lawoss-zdroj://sk/rozhodnutie/ECLI:SK:NSSR:2026:9900000001.1?bod=22")!;
const DECISION_TEXT = "ROZSUDOK\n1. Žalobe vyhovuje.\n21. Súd uvádza.\n22. januára 2024 začala lehota.\n2 2. Posledný deň tejto lehoty pripadol na 30. januára 2024.\n23. Dovolanie je dôvodné.";
const judgment = (value: Partial<OfficialTextResult> = {}) => official({ source: "judikaty", lawTitle: "Najvyšší súd SR", citation: "99CdoPr/3/2026", text: DECISION_TEXT, date: "2026-05-20", effectiveFrom: null, sourceUrl: "https://www.nsud.sk/x/", ...value });

test("rozhodnutie sa cituje cez ECLI alebo spisovú značku, iné sa odkazom nestane", () => {
  expect(decision).toEqual({ jurisdiction: "sk", reference: "ECLI:SK:NSSR:2026:9900000001.1", point: "22" });
  for (const [written, reference] of [["4Cdo/3/2026", "4Cdo/3/2026"], ["4Cdo%2F3%2F2026", "4Cdo/3/2026"], ["III.%20%C3%9AS%20234/2020", "III.ÚS234/2020"], ["PL.ÚS10/2014", "PL.ÚS10/2014"], ["1Cdo23/2019", "1Cdo23/2019"], ["ecli:sk:USSR:2020:1.US.1.2020.1", "ECLI:SK:USSR:2020:1.US.1.2020.1"], ["ECLI:SK:OSBA1:2020:9900000001.1", "ECLI:SK:OSBA1:2020:9900000001.1"], ["ECLI:SK:SpSBA:2026:9900000001.2", "ECLI:SK:SpSBA:2026:9900000001.2"], ["K2-99Cpr/1/2023", "K2-99Cpr/1/2023"], ["BA-99S/1/2023", "BA-99S/1/2023"]])
    expect(parseCitation(`lawoss-zdroj://sk/rozhodnutie/${written}`)).toEqual({ jurisdiction: "sk", reference, point: null });
  for (const href of ["sk/rozhodnutie/X", "cz/rozhodnutie/4Cdo/3/2026", "sk/rozhodnutie/ECLI:CZ:NS:2020:1.1", "sk/rozhodnutie/4Cdo/3"]) expect(parseCitation(`lawoss-zdroj://${href}`)).toBeNull();
  expect(sourceCitations(DECISION)).toEqual([{ target: decision, label: "99CdoPr/3/2026, bod 22", quote: "lehoty pripadol na 30. januára 2024" }]);
});

test("rozhodnutie: citát sedí, bez citátu sa ukáže aspoň bod a dátum na začiatku riadka bod nie je", async () => {
  const source = client(() => judgment());
  requestSource(source.value, decision);
  await settled(() => sourceEntry(decision)?.loading === false);
  expect(source.paths).toEqual(["/decision-text?reference=ECLI%3ASK%3ANSSR%3A2026%3A9900000001.1"]);
  expect(checkSource(decision, "lehoty pripadol na 30. januára 2024").state).toBe("match");
  const point = checkSource(decision, null);
  expect(point).toMatchObject({ state: "unverified", reason: "no_quote" });
  expect(point.ranges.map(({ start, end }) => DECISION_TEXT.slice(start, end))).toEqual(["2 2."]);
  expect(checkSource(decision, "lehoty pripadol na 31. januára 2024").state).toBe("mismatch");
  expect(list(answer(DECISION))).toContain("Najvyšší súd SR · 99CdoPr/3/2026");
});

test("chýbajúci doplnok a viac rozhodnutí pod značkou nie sú „zdroj sa nenašiel“", async () => {
  for (const status of ["plugin_missing", "ambiguous", "decision_not_found"] as const) {
    resetSourcesForTest();
    requestSource(client(() => judgment({ status, text: null })).value, decision);
    await settled(() => sourceEntry(decision)?.loading === false);
    expect(checkSource(decision, "čokoľvek dostatočne dlhé")).toMatchObject(status === "decision_not_found" ? { state: "not_found" } : { state: "unverified", reason: status });
  }
});
