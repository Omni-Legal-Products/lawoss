import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { buildOverview, type MatterInput } from "../../../lawoss/okf/read";
import { agendaEvents } from "../src/lawoss/lite/agenda-model";
import { TodayView } from "../src/lawoss/lite/pages/today-page";
import { appTodayTasks, buildToday, caseDates, startHere, type AppTask } from "../src/lawoss/lite/today-model";
import { appTaskClient, currentTasks, inPractice, openAppTask, readOpenTasks } from "../src/lawoss/lite/app-tasks";
import { takePendingTasksPaneRequest } from "../src/react-app/domains/tasks/tasks-pane-request";
import type { OkfScope } from "../src/lawoss/okf/read-model";

// N-A5-4 (UI test dev 25. 10. 2026): úloha z „Nová úloha“ (natívne úlohy aplikácie) s dátumom zajtra sa na Dnes,
// v mesiaci ani na osi neukázala a „Začnite tu“ ostal na neskoršom termíne prípadu.

const TODAY = "2026-10-25";
const M001 = "Klienti/C001 SYN Tatran/Spisy/M001-uhrada";
const inputs: MatterInput[] = [{ path: M001, cardFrontmatter: { title: "Úhrada dodávok" }, records: [{
  okf: 1, id: "M001-T1", type: "task", title: "Vyžiadať chýbajúcu prílohu", description: "syntetický záznam", layer: "L2", jurisdiction: "sk",
  status: "active", created: "2026-10-01", updated: "2026-10-01", truth: "", timeline: [], state: "pending", due: "2026-10-28",
}] }];
const data = { ...buildOverview(inputs, TODAY), inputs };
const app = (over: Partial<AppTask> = {}): AppTask => ({ id: "tsk_1", title: "SYN test: zavolať klientovi k prílohe", status: "open", dueDate: "2026-10-26", projectId: "ws_c001", deletedAt: null, ...over });

describe("N-A5-4: úlohy aplikácie na Dnes", () => {
  const tasks = appTodayTasks([
    app(),
    app({ id: "tsk_done", status: "done" }),
    app({ id: "tsk_cancel", status: "cancelled" }),
    app({ id: "tsk_trash", deletedAt: "2026-10-24T10:00:00Z" }),
    app({ id: "tsk_nodate", title: "Bez dátumu", dueDate: null, projectId: null }),
  ], (projectId) => projectId === "ws_c001" ? "SYN Tatran Automatika" : undefined);

  test("otvorené úlohy aplikácie sú medzi úlohami, hotové, zrušené a v Koši nie", () => {
    expect(tasks.map((task) => [task.key, task.due ?? null, task.app?.client ?? null])).toEqual([
      ["app:tsk_1", "2026-10-26", "SYN Tatran Automatika"],
      ["app:tsk_nodate", null, null],
    ]);
    const model = buildToday(data, TODAY, undefined, tasks);
    expect(model.tasks.map((task) => task.title)).toEqual(["SYN test: zavolať klientovi k prílohe", "Vyžiadať chýbajúcu prílohu", "Bez dátumu"]);
    // Zajtrajšia úloha je skôr ako termín prípadu 28. 10.: „Začnite tu“ ju ukáže prvú.
    const dates = caseDates(model.tasks, TODAY, 14, model.deadlines);
    expect(dates.map((d) => d.due)).toEqual(["2026-10-26", "2026-10-28"]);
    expect(startHere(model.deadlines, dates)).toMatchObject({ kind: "work", item: { id: "tsk_1" } });
  });

  test("mesiac má úlohu ako pracovný termín s odkazom do panela Úlohy", () => {
    const events = agendaEvents(data, tasks);
    expect(events.map((event) => [event.kind, event.date, event.title, event.matter.title, event.link])).toEqual([
      ["work", "2026-10-26", "SYN test: zavolať klientovi k prílohe", "SYN Tatran Automatika", "/tasks"],
      ["work", "2026-10-28", "Vyžiadať chýbajúcu prílohu", "Úhrada dodávok", `/vec?vec=${encodeURIComponent(M001)}`],
    ]);
  });

  test("os dní a „Čo horí“ ukážu úlohu aplikácie s klientom a odkazom na ňu, ako úlohu, nie pracovný termín", () => {
    const model = buildToday(data, TODAY, undefined, tasks);
    const html = renderToStaticMarkup(<MemoryRouter><TodayView model={model} locale="sk" now={new Date(`${TODAY}T09:00:00`)} events={agendaEvents(data, tasks)} /></MemoryRouter>);
    const hot = html.slice(html.indexOf('aria-labelledby="lw-dnes-hot"'), html.indexOf("</section>", html.indexOf('aria-labelledby="lw-dnes-hot"')));
    const row = hot.match(/<a class="lw-dnes-item"[^>]*href="\/tasks"[^>]*>.*?<\/a>/)?.[0] ?? "";
    expect(row).toContain("SYN test: zavolať klientovi k prílohe");
    expect(row).toContain("Úloha · SYN Tatran Automatika");
    expect(row).toContain('<span class="lw-dnes-pill" data-tone="work">Úloha</span>');
    // Úvod a dlaždica „Najbližšia lehota“ hovoria o termíne z prípadu, nie o úlohe aplikácie.
    expect(html).not.toContain("Termín z prípadu: SYN test");
    expect(html.match(/data-lawoss-tile="nearest".*?<\/a>/)?.[0] ?? "").not.toContain("SYN test");
    const strip = html.match(/<section class="lw-today-strip".*?<\/section>/)?.[0] ?? "";
    const busy = strip.match(/<li[^>]*data-busy[^>]*>.*?<\/li>/g) ?? [];
    expect(busy[0]).toContain("SYN test: zavolať klientovi k prílohe");
    expect(busy[0]).toContain('href="/tasks"');
  });

  test("review: odkaz otvorí v paneli Úlohy práve túto úlohu", () => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });
    try {
      expect(openAppTask(undefined)).toBeUndefined();
      openAppTask("tsk_1")?.();
      expect(takePendingTasksPaneRequest()).toEqual({ taskId: "tsk_1" });
    } finally {
      if (prior) Object.defineProperty(globalThis, "window", prior); else Reflect.deleteProperty(globalThis, "window");
    }
  });

  test("review: termín s časom podľa miestneho dňa ako v paneli Úlohy", () => {
    const local = new Date(2026, 9, 26, 0, 30);
    expect(appTodayTasks([app({ dueDate: local.toISOString() })])[0]?.due).toBe("2026-10-26");
    expect(appTodayTasks([app({ dueDate: "2026-10-26" })])[0]?.due).toBe("2026-10-26");
  });

  test("pri veľkom počte úloh prechádza karty klientov len raz a v pôvodnom poradí", () => {
    const root = { id: "prax", path: "/AK", workspaceType: "local" as const, name: "AK", displayNameResolved: "AK" };
    const scope: OkfScope = { anchor: root, members: [{ workspace: root, prefix: "" }] };
    let cardReads = 0;
    let pathReads = 0;
    const workspaces = Array.from({ length: 64 }, (_, i) => ({ id: String(i), get path() { pathReads++; return `/AK/C${i}`; } }));
    const cards = workspaces.map((_, i) => ({ get path() { cardReads++; return `C${i}`; }, title: `Klient ${i}` }));
    const belongs = inPractice(workspaces, scope);
    const client = appTaskClient(workspaces, scope, cards);
    expect(client("0")).toBe("Klient 0");
    expect(cardReads).toBe(1);
    const tasks = Array.from({ length: 512 }, (_, i) => app({ projectId: String(63 - i % 64) }));
    const resolved = appTodayTasks(tasks.filter(belongs), client);
    expect(resolved.map(t => t.app?.client)).toEqual(tasks.map(t => `Klient ${t.projectId}`));
    expect(cardReads).toBe(cards.length);
    expect(pathReads).toBeLessThan(3 * workspaces.length);
  });

  test("prvá zhoda aj bez názvu vyhrá, nový výpočet rešpektuje zmenu praxe aj názvu", () => {
    const root = { id: "prax", path: "/AK", workspaceType: "local" as const, name: "AK", displayNameResolved: "AK" };
    const scope: OkfScope = { anchor: root, members: [{ workspace: root, prefix: "" }] };
    const workspaces = [{ id: "a", path: "/AK/Šíp", name: "Pôvodný" }, { id: "a", path: "/AK/B" }, { id: "b", path: "/AK/B" }];
    const cards = [{ path: "Šíp".normalize("NFD"), title: "" }, { path: "Šíp", title: "Druhá" }, { path: "B", title: "Beta" }];
    const resolve = appTaskClient(workspaces, scope, cards);
    expect(resolve("b")).toBe("Beta");
    expect(resolve("a")).toBe("Pôvodný");
    expect(inPractice(workspaces, scope)({ projectId: "a" })).toBe(true);
    cards[0].title = "Nový";
    expect(appTaskClient(workspaces, scope, cards)("a")).toBe("Nový");
    const moved = [{ id: "a", path: "/AK2/Šíp" }];
    expect(inPractice(moved, scope)({ projectId: "a" })).toBe(false);
    expect(appTaskClient(moved, scope, cards)("a")).toBeUndefined();
  });

  test("review: len úlohy klientov praxe (a bez projektu), meno z karty klienta", () => {
    const ROOT = "/Users/advokat/AK/Klienti";
    const workspaces = [
      { id: "ws_c001", path: `${ROOT}/C001 SYN Tatran`, name: "C001-syn-tatran", displayNameResolved: "C001-syn-tatran" },
      { id: "ws_ina", path: "/Users/advokat/Ina prax/Klient", name: "Iny" },
    ];
    const scope: OkfScope = { anchor: { ...workspaces[0]!, workspaceType: "local" }, members: [{ workspace: { ...workspaces[0]!, workspaceType: "local" }, prefix: "C001 SYN Tatran" }], practiceRoot: ROOT };
    const belongs = inPractice(workspaces, scope);
    expect([app(), app({ projectId: "ws_ina" }), app({ projectId: null }), app({ projectId: "ws_neznamy" })].map(belongs)).toEqual([true, false, true, false]);
    const client = appTaskClient(workspaces, scope, [{ path: "C001 SYN Tatran", title: "SYN Tatran Automatika" }]);
    expect(client("ws_c001")).toBe("SYN Tatran Automatika");
    expect(appTaskClient(workspaces, scope, [])("ws_c001")).toBe("C001-syn-tatran");
    expect(client("ws_neznamy")).toBeUndefined();
  });
});


// #271: úlohy sú celostrojové a server vráti najviac 200 na stránku; Dnes a Domov klienta čítali len prvú stránku.
describe("#271: všetky otvorené úlohy, nie prvých 200 celého stroja", () => {
  type Params = { projectId?: string; cursor?: string; limit?: number };
  const pages = (all: AppTask[], calls: Params[] = []) => async (_workspace: string, params: Params) => {
    calls.push(params);
    const own = params.projectId ? all.filter((task) => task.projectId === params.projectId) : all;
    const start = params.cursor ? own.findIndex((task) => task.id === params.cursor) + 1 : 0;
    const page = own.slice(start, start + (params.limit ?? 200));
    return { tasks: page, nextCursor: start + page.length < own.length ? page[page.length - 1]?.id ?? null : null };
  };
  const many = Array.from({ length: 450 }, (_, i) => app({ id: `tsk_${i}`, projectId: i === 449 ? "ws_c001" : "ws_ine" }));

  test("Dnes dočíta všetky stránky", async () => {
    const read = await readOpenTasks(pages(many), "ws_c001");
    expect(read.complete).toBe(true);
    expect(read.tasks.map((task) => task.id)).toContain("tsk_449");
  });

  test("Domov klienta nechá filtrovať server podľa projektu", async () => {
    const calls: Params[] = [];
    const read = await readOpenTasks(pages(many, calls), "ws_c001", "ws_c001");
    expect(read.tasks.map((task) => task.id)).toEqual(["tsk_449"]);
    expect(calls).toEqual([expect.objectContaining({ projectId: "ws_c001" })]);
  });

  test("načítavanie a chyba čítania nie sú úplný prázdny zoznam (Codex)", () => {
    expect(currentTasks(undefined, false)).toEqual({ tasks: [], complete: false });
    const cached = { tasks: [app()], complete: true };
    expect(currentTasks(cached, true)).toEqual({ tasks: [app()], complete: false });
    expect(currentTasks(cached, false)).toBe(cached);
  });

  test("pri priveľa stránkach sa zoznam nehlási ako úplný", async () => {
    const read = await readOpenTasks(pages(Array.from({ length: 30 * 200 }, (_, i) => app({ id: `tsk_${i}` }))), "ws_c001");
    expect(read.complete).toBe(false);
    expect(read.tasks.length).toBeGreaterThan(200);
  });
});
