import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";
import { TodayView } from "../src/lawoss/lite/pages/today-page";
import { ClientsView } from "../src/lawoss/lite/pages/clients-page";
import { LiteMatterView, matterFromParams } from "../src/lawoss/lite/pages/matter-page";
import { LITE_INPUTS_PATH, liteMatterLink, NEW_CLIENT_PATH, NEW_MATTER_PATH } from "../src/lawoss/lite/links";
import type { TodayModel } from "../src/lawoss/lite/today-model";
import type { Cockpit } from "../../../lawoss/okf/cockpit";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OkfPageState, showsSkeleton } from "../src/lawoss/domains/okf-page";
import { litePageProps, liteStateText } from "../src/lawoss/lite/state-text";
import { TodayPage } from "../src/lawoss/lite/pages/today-page";
import { ClientsPage } from "../src/lawoss/lite/pages/clients-page";
import { LiteMatterPage } from "../src/lawoss/lite/pages/matter-page";
import { addDays, today } from "../src/lawoss/okf/read-model";
import { buildOverview } from "../../../lawoss/okf/read";

const BANNED = /workspace|session|skill|\bMCP\b|\bOKF\b|opencode|plugin/i;

const matter = { path: "Klienti/Novák/Spisy/Odvolání", title: "Novák - 14 C 101/2025", matterRef: "14 C 101/2025", court: "OS Praha 2",
  deadlines: [], openTasks: [], counts: { records: 2, evidence: 0, subjects: 1 } };
const model: TodayModel = {
  deadlines: [{ date: "2026-09-25", title: "Odvolání", recordId: "D-1", matter, tier: "soon", daysLeft: 2 }],
  tasks: [{ key: "k", id: "T-1", title: "Podepsat plnou moc", matters: [{ path: matter.path, title: matter.title }] }],
  inputs: [{ id: "IN-1", received: "2026-09-22", source: "datová schránka", original: "zprava.zfo", matterPath: matter.path, file: `${matter.path}/VSTUPY.md` }],
  recent: [matter],
};
const html = (node: ReactElement) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
// MemoryRouter vykreslí `<Link to>` jako href s procentovým kódováním cesty, bez `#`.
const href = (to: string) => `href="${to}"`;

describe("stránky LAWOSS-lite", () => {
  test("Dnes: lhůta, úkol, počet dokumentov na zaradenie s odkazom na zoznam a odkaz na věc", () => {
    const out = html(<TodayView model={model} locale="en" />);
    expect(out).toContain('data-lawoss-lite="today"');
    expect(out).toContain("Odvolání");
    expect(out).toContain("Next deadline: Odvolání, in 2 days.");
    // Úlohy sú zbalené do jedného riadku s počtom (alfa 14), nie zoznam.
    expect(out).toContain("Open tasks: 1");
    expect(out).not.toContain("Podepsat plnou moc");
    // Rozhodnutie MČ 23. 10. 2026 (N-A3-2): len počet a odkaz na podrobný zoznam, nie riadky vstupov.
    expect(out).toMatch(/<a class="lw-dnes-mini" data-tone="gold" data-lawoss-waiting="filing" data-lawoss-inputs-count="1" href="\/na-zaradenie"/);
    expect(out).toContain(href(LITE_INPUTS_PATH));
    expect(out).not.toContain("IN-1");
    expect(out).not.toContain("datová schránka");
    expect(out).toContain(href(liteMatterLink(matter.path)));
    // #428: Dnes bez „+ Nový prípad“, prípad sa zakladá vetou v chate.
    expect(out).not.toContain(href(NEW_MATTER_PATH));
    // poradie: dlaždice → Čo horí → Čaká na vás → Pokračovať → pole chatu
    const at = (marker: string) => out.indexOf(marker);
    expect(at('data-lawoss-tile="nearest"')).toBeLessThan(at('id="lw-dnes-hot"'));
    expect(at('id="lw-dnes-hot"')).toBeLessThan(at('id="lw-dnes-waiting"'));
    expect(at('id="lw-dnes-waiting"')).toBeLessThan(at('id="lw-dnes-continue"'));
    expect(at('id="lw-dnes-continue"')).toBeLessThan(at("data-lawoss-chatbar"));
  });
  test("Klienti: jediný vstup „+ New matter“, žádný duplicitní „New client“ (final review I4); Dnes bez neho (#428)", () => {
    const clients = html(<ClientsView groups={[]} />);
    expect(clients.split(href(NEW_MATTER_PATH)).length - 1).toBe(1);
    expect(clients).toContain("+ New case");
    expect(clients).not.toContain("New client");
    const today = html(<TodayView model={model} locale="en" />);
    expect(today).not.toContain(href(NEW_MATTER_PATH));
    expect(today).not.toContain("New case");
    expect(today).not.toContain("New client");
  });
  test("Dnes: lhůta za 1/2/5 dní gramaticky v en/cs/sk/de (final review I6), v úvode aj v štvorčeku dní", () => {
    const due = (locale: "en" | "cs" | "sk" | "de", daysLeft: number) =>
      html(<TodayView model={{ ...model, deadlines: [{ ...model.deadlines[0]!, daysLeft }] }} locale={locale} />);
    const expected = {
      en: [["tomorrow", "in 2 days", "in 5 days"], ["day", "days", "days"]],
      cs: [["zítra", "za 2 dny", "za 5 dní"], ["den", "dny", "dní"]],
      sk: [["zajtra", "o 2 dni", "o 5 dní"], ["deň", "dni", "dní"]],
      de: [["morgen", "in 2 Tagen", "in 5 Tagen"], ["Tag", "Tage", "Tage"]],
    } as const;
    for (const [locale, [lead, unit]] of Object.entries(expected) as [keyof typeof expected, readonly (readonly string[])[]][]) {
      [1, 2, 5].forEach((days, i) => {
        const out = due(locale, days);
        expect(out).toContain(`, ${lead[i]}.</p>`);
        expect(out).toContain(`<b>${days}</b><span>${unit[i]}</span>`);
        expect(out).toContain(`>${days}</span><small>${unit[i]}</small>`);
      });
    }
  });
  test("Věc: /vec bez parametru nebo s neznámou cestou nikdy nevybere jinou věc (final review M1)", () => {
    const other = { ...matter, path: "Klienti/Svoboda/Spisy/Nájem", title: "Svoboda - nájem" };
    const matters = [other, matter];
    expect(matterFromParams(matters, new URLSearchParams(""))).toBeNull();
    expect(matterFromParams(matters, new URLSearchParams("vec="))).toBeNull();
    expect(matterFromParams(matters, new URLSearchParams("vec=Klienti/Neexistuje"))).toBeNull();
    expect(matterFromParams(matters, new URLSearchParams(`vec=${encodeURIComponent(matter.path)}`))).toBe(matter);
  });
  test("Dnes: prázdné stavy", () => {
    const out = html(<TodayView model={{ deadlines: [], tasks: [], inputs: [], recent: [] }} locale="en" />);
    expect(out).toContain("No recorded deadlines in the next 14 days.");
    expect(out).toContain("No recorded deadline or work date in the next 14 days.");
    // Bez úloh a prípadov sa sekcia „Pokračovať“ ani riadok úloh neukážu; nula v malých dlaždiciach je tlmená.
    expect(out).not.toContain("lw-dnes-continue");
    expect(out.match(/data-zero="true"/g)).toHaveLength(3);
    expect(out).toContain('data-lawoss-tile="nearest" data-state="none"');
    // Bez evidencie čítania netvrdí „nič nečaká“ ani „žiadna evidovaná lehota“, ukáže len pomlčku.
    const unknown = html(<TodayView model={{ deadlines: [], tasks: [], inputs: [], recent: [] }} locale="en" evidence={{ complete: false, recorded: 0, unrecorded: 0 }} />);
    expect(unknown).not.toContain("nothing waiting");
    expect(unknown).not.toContain("no recorded deadline");
    expect(unknown).toContain('data-lawoss-deadlines="not_loaded"');
    const known = html(<TodayView model={{ deadlines: [], tasks: [], inputs: [], recent: [] }} locale="en" evidence={{ complete: true, recorded: 2, unrecorded: 0 }} />);
    expect(known).toContain("nothing waiting");
    expect(known).toContain("no recorded deadline");
  });
  test("Klienti a věci", () => {
    const out = html(<ClientsView groups={[{ key: "client:Novák Jan", client: "Novák Jan", matters: [matter] }]} />);
    expect(out).toContain('data-lawoss-lite="clients"');
    expect(out).toContain("Novák Jan");
    expect(out).toContain(matter.title);
    expect(out).toContain(href(liteMatterLink(matter.path)));
    expect(html(<ClientsView groups={[]} />)).toContain("No clients yet. Create the first one.");
  });
  test("Klienti: viditelné tlačítko Pridať klienta vede na tok nového klienta", () => {
    expect(NEW_CLIENT_PATH).toBe("/welcome?continue=client");
    const out = html(<ClientsView groups={[]} locale="sk" />);
    expect(out).toContain(href("/welcome?continue=client"));
    expect(out).toContain(">Pridať klienta</a>");
    expect(out.indexOf("Pridať klienta")).toBeLessThan(out.indexOf("Pripojiť existujúci priečinok klienta"));
  });
  test("Věc: hlavička, pět rychlých akcí (návrhy v poli chatu), žádný technický pojem", () => {
    const out = html(<LiteMatterView matter={matter} cockpit={null} busy={null} error={null} onAction={() => {}} />);
    expect(out).toContain('data-lawoss-lite="matter"');
    expect(out).toContain("OS Praha 2");
    for (const label of ["Summarise the file", "Check deadlines", "Prepare a reply", "Add a document", "Verify the client"]) expect(out).toContain(label);
    expect(out).toContain('role="tablist"');
    expect(out).toContain('aria-selected="true"');
    expect(out).not.toMatch(/workspace|session|skill|\bOKF\b/i);
    expect(out).toContain("Nothing recorded yet.");
  });
  test("Věc: běžící akce vypne tlačítka, chyba se ukáže srozumitelně", () => {
    const out = html(<LiteMatterView matter={matter} cockpit={null} busy="summarize" error="boom" onAction={() => {}} />);
    // Hlavních 5 akcí + 6 dalších (typy práce z /legal): během běžící akce jsou vypnuté všechny.
    expect(out.match(/<button[^>]*disabled=""[^>]*>(Summarise|Check|Prepare|Add|Verify|Legal research|Strategy|Revise|Letter|Produce)/g)?.length).toBe(11);
    expect(out).toContain("The conversation could not be opened. Try again, or use the advanced mode.");
    expect(out).toContain("<details><summary>Technical details (original text)</summary>");
    expect(out).toContain(">boom</pre>");
    expect(out.replace(/<details>[\s\S]*?<\/details>/g, "")).not.toContain("boom");
  });
  test("Věc: přehled ukáže lhůty s označením neověřených a úkoly z paměti", () => {
    const cockpit: Pick<Cockpit, "deadlines" | "tasks" | "attention" | "facts" | "parties"> = {
      deadlines: {
        confirmed: [{ date: addDays(today(), 1), title: "Odvolání", recordId: "D-1", provenance: "overené", file: "f", overdue: false, confirmed: true }],
        candidates: [{ date: addDays(today(), 6), title: "Vyjádření", recordId: "D-2", provenance: "AI návrh", file: "f", overdue: false, confirmed: false }],
      },
      tasks: [{ id: "T-9", title: "Zavolat klientovi", overdue: false, file: "f" }],
      attention: [],
      facts: [{ id: "E-1", title: "Rozsudek doručen 10. 9.", kind: "dôkaz", provenance: "zapísané", file: "f", source: "Rozsudek.pdf" }],
      parties: [],
    };
    // Prehľad zaradí potvrdenú lehotu; kandidát workflow (Vyjádření) v ňom chýba, preto čaká na potvrdenie.
    const out = html(<LiteMatterView matter={{ ...matter, deadlines: [{ date: addDays(today(), 1), title: "Odvolání", recordId: "D-1" }] }} cockpit={cockpit} busy={null} error={null} onAction={() => {}} />);
    expect(out).toContain("Vyjádření");
    expect(out).toContain(">check<");
    expect(out).toContain("Zavolat klientovi");
    // Najbližšia potvrdená lehota v dlaždici; kandidát čaká na potvrdenie (alfa 14, spec-pripad.md).
    expect(out).toMatch(/data-lawoss-tile="nearest"[^]*?title="Odvolání"/);
    expect(out).toContain("1 to confirm");
    expect(out).toContain("What we know");
    expect(out).toContain("Rozsudek doručen 10. 9.");
    expect(out).not.toContain("Nothing recorded yet.");
  });
});

describe("stavy stránek LAWOSS-lite", () => {
  const empty = { ...buildOverview([], "2026-09-20"), problems: [], truncated: false, inputs: [] };
  type StateProps = Omit<Parameters<typeof OkfPageState>[0], "children">;
  const base: StateProps = { connection: "ready", workspace: "Kancelář", error: null, data: empty, loading: false };
  const lite = (props: Partial<StateProps>) => html(<OkfPageState {...base} {...props} stateText={liteStateText("en")}>{() => "dashboard"}</OkfPageState>);

  test("celé lite stránky při startu: načítání bez „Try again“ (ukáže se až po dlhom čakaní), bez technických pojmů", () => {
    for (const Page of [TodayPage, ClientsPage, LiteMatterPage]) {
      const out = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter><Page /></MemoryRouter></QueryClientProvider>);
      expect(out).toContain("Loading your cases…");
      expect(out).not.toContain("Try again");
      // Navigace LawossLayout je pro chrome (lite shell řeší Task 6); kontrolujeme obsah stránky.
      const sheet = out.slice(out.indexOf('<section class="lw-sheet">'));
      expect(sheet).toContain("Loading your cases…");
      expect(sheet).not.toMatch(BANNED);
    }
  });
  test("Věc: žádný nadpis „Clients and matters“ - hlavní nadpis je až název věci (ultrareview 1)", () => {
    const out = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter><LiteMatterPage /></MemoryRouter></QueryClientProvider>);
    expect(out).not.toContain("Clients and matters</h1>");
    const view = html(<LiteMatterView matter={matter} cockpit={null} busy={null} error={null} onAction={() => {}} />);
    expect(view.match(/<h1/g) ?? []).toHaveLength(1);
    expect(view).toContain(`<h1 class="lw-h1">${matter.title}</h1>`);
  });
  test("načítání / bez připojení / bez složky / prázdná složka / chyba", () => {
    const cases: [Partial<StateProps>, string][] = [
      [{ connection: "loading" }, "Loading your cases…"],
      [{ data: undefined }, "Loading your cases…"],
      [{ connection: "unavailable" }, "Your cases could not be loaded."],
      [{ workspace: null }, "No office folder is open."],
      [{}, "The office folder has no cases yet."],
      [{ error: new Error("workspace ws-1 unreachable") }, "Your cases could not be loaded."],
      [{ data: { ...empty, problems: [{ path: "AK", message: "Přístup odepřen" }] } }, "Your cases could not be loaded."],
    ];
    for (const [props, expected] of cases) {
      const out = lite(props);
      expect(out).toContain(expected);
      expect(out).not.toContain("dashboard");
      expect(out.replace(/<details>[\s\S]*?<\/details>/g, "")).not.toMatch(BANNED);
    }
    expect(lite({ workspace: null })).toContain("Open the office folder");
    expect(lite({})).toContain("New case");
  });
  test("bez OKF prázdná stránka vysvětlí proč a nabídne zapnutí, bez „Try again“ (D1 2026-10-04)", () => {
    const retry = <button type="button">Try again</button>;
    const off = html(<OkfPageState {...base} okfOff retry={retry} stateText={liteStateText("en")}>{() => "dashboard"}</OkfPageState>);
    expect(off).toContain("built from case organisation, which is off");
    expect(off).toContain('href="/welcome?continue=folder"');
    expect(off).toContain("Turn on case organisation");
    expect(off).not.toContain("The office folder has no cases yet.");
    expect(off).not.toContain("Try again");
    // Odkaz na trasu zapnutí smí obsahovat „okf“; čtený text ne.
    expect(off.replace(/<[^>]+>/g, " ")).not.toMatch(BANNED);
    // Pro smí jmenovat OKF.
    expect(html(<OkfPageState {...base} okfOff>{() => "dashboard"}</OkfPageState>)).toContain("Turn on OKF");
    // Prázdná paměť s OKF: nová věc stejnou cestou jako boční panel, bez „Try again“.
    const noMatters = html(<OkfPageState {...base} retry={retry} stateText={liteStateText("en")}>{() => "dashboard"}</OkfPageState>);
    expect(noMatters).toContain('href="/welcome?continue=matter"');
    expect(noMatters).not.toContain("Try again");
    expect(html(<OkfPageState {...base} workspace={null} retry={retry} stateText={liteStateText("en")}>{() => "dashboard"}</OkfPageState>)).not.toContain("Try again");
    // Chyba a čekání „Try again“ nabízejí dál.
    expect(html(<OkfPageState {...base} error={new Error("x")} retry={retry} stateText={liteStateText("en")}>{() => "dashboard"}</OkfPageState>)).toContain("Try again");
    expect(html(<OkfPageState {...base} connection="loading" retry={retry} stateText={liteStateText("en")}>{() => "dashboard"}</OkfPageState>)).toContain("Try again");
    expect(html(<OkfPageState {...base} data={{ ...empty, problems: [{ path: "AK", message: "x" }] }} retry={retry} stateText={liteStateText("en")}>{() => "dashboard"}</OkfPageState>)).toContain("Try again");
    // Bežný režim (retryAfterMs): kostra načítania ešte nič nezlyhala, „Try again“ až po dlhom čakaní; chyba ho ukáže hneď.
    const liteProps = { stateText: liteStateText("en"), retryAfterMs: litePageProps("en").retryAfterMs, retry };
    expect(html(<OkfPageState {...base} {...liteProps} connection="loading">{() => "dashboard"}</OkfPageState>)).not.toContain("Try again");
    expect(html(<OkfPageState {...base} {...liteProps} data={undefined}>{() => "dashboard"}</OkfPageState>)).not.toContain("Try again");
    expect(html(<OkfPageState {...base} {...liteProps} error={new Error("x")}>{() => "dashboard"}</OkfPageState>)).toContain("Try again");
    expect(html(<OkfPageState {...base} {...liteProps} connection="unavailable">{() => "dashboard"}</OkfPageState>)).toContain("Try again");
    expect(html(<OkfPageState {...base} {...liteProps} data={{ ...empty, problems: [{ path: "AK", message: "x" }] }}>{() => "dashboard"}</OkfPageState>)).toContain("Try again");
  });
  test("kostra načítania: len čakanie na spojenie alebo na pamäť otvoreného priečinka", () => {
    expect(showsSkeleton({ ...base, connection: "loading" })).toBe(true);
    expect(showsSkeleton({ ...base, data: undefined })).toBe(true);
    expect(showsSkeleton({ ...base })).toBe(false);
    expect(showsSkeleton({ ...base, data: undefined, error: new Error("x") })).toBe(false);
    expect(showsSkeleton({ ...base, data: undefined, hostAccessDenied: true })).toBe(false);
    expect(showsSkeleton({ ...base, data: undefined, missingFolder: "chýba" })).toBe(false);
    expect(showsSkeleton({ ...base, data: undefined, workspace: null })).toBe(false);
    expect(showsSkeleton({ ...base, data: undefined, connection: "unavailable" })).toBe(false);
  });
  test("pro stav zůstává beze změny", () => {
    const out = html(<OkfPageState {...base} workspace={null}>{() => "dashboard"}</OkfPageState>);
    expect(out).toContain("No workspace is open.");
    expect(out).toContain("Open a workspace");
  });
});


test("existing memory files remain visible beside the typed view", () => {
  const out = html(<LiteMatterView matter={matter} cockpit={null} busy={null} error={null} onAction={() => {}}
    scopePaths={["Klienti/ACME/Spisy/A", "Klienti/ACME", "Office"]}
    existingMemorySources={["Klienti/ACME/Spisy/A/MEMORY.md"]} />);
  expect(out).toContain("Klienti/ACME/Spisy/A/MEMORY.md");
  expect(out).toContain("Other notes on the case");
  expect(out).toContain('href="/settings/extensions"');
});
