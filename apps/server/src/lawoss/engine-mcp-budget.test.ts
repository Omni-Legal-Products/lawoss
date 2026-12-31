import { expect, test } from "bun:test";
import { readsEngineConfig, createEngineMcpBudget, engineMcpBudgetSettings, engineSessionAction, initializesEngineMcp, settleWithin, type EngineScope } from "./engine-mcp-budget.js";

const scope = (directory: string): EngineScope => ({ baseUrl: "http://127.0.0.1:1", authHeader: null, directory });

function fixture(options: { limit?: number; idleMs?: number; drainMs?: number; busy?: Set<string> } = {}) {
  let clock = 1_000;
  const disposed: string[] = [];
  const initialized: string[] = [];
  const busy = options.busy ?? new Set<string>();
  const budget = createEngineMcpBudget({
    limit: options.limit ?? 1,
    idleMs: options.idleMs ?? 60_000,
    drainMs: options.drainMs,
    busy: async (s) => busy.has(s.directory),
    dispose: async (s) => { disposed.push(s.directory); },
    initialize: async (s) => { initialized.push(s.directory); },
    now: () => clock,
  });
  return { budget, disposed, initialized, busy, advance: (ms: number) => { clock += ms; } };
}

test("engine v2: cesty, ktoré postavia lokáciu (pluginy a MCP), sa rozpoznajú; zoznam a čítanie chatov nie", () => {
  for (const [method, path] of [["GET", "/mcp"], ["POST", "/experimental/mcp/orsr/connect"], ["GET", "/command"], ["GET", "/model"],
    ["GET", "/agent"], ["GET", "/api/location"], ["POST", "/api/session/ses_1/prompt"], ["POST", "/session/ses_1/command"],
    ["PATCH", "/session/ses_1"], ["POST", "/session/ses_1/fork"], ["POST", "/api/rpc/legalwork.managed-settings/refresh"], ["GET", "/fs/list"]]) {
    expect([method, path, initializesEngineMcp(method, path)]).toEqual([method, path, true]);
  }
  for (const [method, path] of [["GET", "/api/info"], ["GET", "/event"], ["GET", "/session"], ["GET", "/api/session/active"],
    ["GET", "/session/ses_1"], ["GET", "/session/ses_1/message"], ["GET", "/api/session/ses_1/message/msg_1"], ["POST", "/session"],
    ["POST", "/session/ses_1/move"], ["POST", "/api/session/ses_1/interrupt"], ["DELETE", "/session/ses_1"],
    ["GET", "/api/experimental/migration/v1"], ["DELETE", "/api/debug/location"], ["GET", "/credential"]]) {
    expect([method, path, initializesEngineMcp(method, path)]).toEqual([method, path, false]);
  }
});

test("druhý otvorený klient uvoľní najdlhšie nepoužitého nečinného", async () => {
  const { budget, disposed, initialized, advance } = fixture({ limit: 1 });
  (await budget.admit(scope("/a")))();
  advance(10);
  (await budget.admit(scope("/b")))();
  expect(initialized).toEqual(["/a", "/b"]);
  expect(disposed).toEqual(["/a"]);
  expect(budget.activeDirectories()).toEqual(["/b"]);
  expect(budget.isActive(scope("/a"))).toBe(false);
  // Opätovné použitie aktívneho nič neinicializuje znova.
  (await budget.admit(scope("/b")))();
  expect(initialized).toEqual(["/a", "/b"]);
});

test("rozpracovaný chat ani prebiehajúca požiadavka sa neuvoľnia", async () => {
  const { budget, disposed, busy } = fixture({ limit: 1 });
  const releaseA = await budget.admit(scope("/a"));
  (await budget.admit(scope("/b")))();
  expect(disposed).toEqual([]);
  releaseA();
  busy.add("/a");
  (await budget.admit(scope("/c")))();
  // /a beží, /b je nečinný a najstarší z nečinných.
  expect(disposed).toEqual(["/b"]);
  expect(budget.activeDirectories().sort()).toEqual(["/a", "/c"]);
  busy.delete("/a");
  await budget.sweep();
  expect(disposed).toEqual(["/b", "/a"]);
  expect(budget.activeDirectories()).toEqual(["/c"]);
});

test("kontrola nad limitom neuvoľní práve otvoreného klienta, kým beží chat v predošlom", async () => {
  // N5 (test alfa10): A beží, B sa otvoril; kontrola po chvíli uvoľnila B, nie A, a B dostal MCP až ďalším dotazom.
  const { budget, disposed, busy, advance } = fixture({ limit: 1 });
  (await budget.admit(scope("/a")))();
  busy.add("/a");
  advance(10);
  (await budget.admit(scope("/b")))();
  await budget.sweep();
  expect(disposed).toEqual([]);
  expect(budget.activeDirectories().sort()).toEqual(["/a", "/b"]);
  busy.delete("/a");
  await budget.sweep();
  expect(disposed).toEqual(["/a"]);
  expect(budget.activeDirectories()).toEqual(["/b"]);
});

test("koniec behu v A neurobí z A práve otvoreného klienta", async () => {
  // N5 na skutočnom engine: front drží požiadavku celý beh, jej koniec posunul A pred B a kontrola uvoľnila B.
  const { budget, disposed, advance } = fixture({ limit: 1 });
  const releaseA = await budget.admit(scope("/a"));
  advance(10);
  (await budget.admit(scope("/b")))();
  advance(10);
  releaseA();
  await budget.sweep();
  expect(disposed).toEqual(["/a"]);
  expect(budget.activeDirectories()).toEqual(["/b"]);
});

test("nečinnosť nad idleMs uvoľní inštanciu, použitie ju predĺži", async () => {
  const { budget, disposed, advance } = fixture({ limit: 2, idleMs: 1_000 });
  (await budget.admit(scope("/a")))();
  (await budget.admit(scope("/b")))();
  advance(800);
  budget.touch(scope("/b"));
  advance(300);
  await budget.sweep();
  expect(disposed).toEqual(["/a"]);
  expect(budget.activeDirectories()).toEqual(["/b"]);
});

test("pasívny stav neotvorí lokáciu a požičia si iba presne tú istú pripravenú lokáciu", async () => {
  const { budget, initialized } = fixture();
  const location = scope("/client");
  expect(budget.tryBorrow(location)).toBeNull();
  expect(initialized).toEqual([]);
  (await budget.admit(location))();
  expect(budget.tryBorrow(scope("/client/case"))).toBeNull();
  expect(budget.tryBorrow({ ...location, baseUrl: location.baseUrl + "0" })).toBeNull();
  expect(budget.tryBorrow({ ...location, authHeader: "other" })).toBeNull();
  const release = budget.tryBorrow({ ...location, baseUrl: location.baseUrl + "/" });
  expect(typeof release).toBe("function");
  release?.();
  expect(initialized).toEqual(["/client"]);
  budget.forget(location);
  expect(budget.tryBorrow(location)).toBeNull();
});

test("pasívny stav nečaká na aktiváciu a po neúspechu počká na explicitný reload", async () => {
  const location = scope("/client");
  let fail = () => {};
  const activation = new Promise<void>((_, reject) => { fail = () => reject(new Error("unavailable")); });
  const budget = createEngineMcpBudget({ limit: 1, idleMs: 1000, initialize: () => activation,
    busy: async () => false, dispose: async () => {} });
  (await budget.admit(location, { awaitReady: false }))();
  expect(budget.tryBorrow(location)).toBeNull();
  fail();
  (await budget.admit(location))();
  expect(budget.tryBorrow(location)).toBeNull();
  await budget.adopt(location);
  const release = budget.tryBorrow(location);
  expect(typeof release).toBe("function");
  release?.();
});

test("úspešná explicitná odpoveď obnoví pasívne čítanie iba pre vlastnú aktiváciu", async () => {
  const location = scope("/client");
  const budget = createEngineMcpBudget({ limit: 1, idleMs: 1000, initialize: async () => { throw new Error("unavailable"); },
    busy: async () => false, dispose: async () => {} });
  const old = await budget.admit(location);
  budget.forget(location);
  const current = await budget.admit(location);
  old("active");
  (await budget.admit({ ...location, authHeader: "other" }))("active");
  expect(budget.tryBorrow(location)).toBeNull();
  current("active");
  const release = budget.tryBorrow(location);
  expect(typeof release).toBe("function");
  release?.();
});

test("pasívny stav chráni len počas čítania a neposunie začiatok nečinnosti", async () => {
  const { budget, advance, disposed } = fixture({ idleMs: 1000 });
  const location = scope("/client");
  await budget.adopt(location);
  advance(900);
  const first = budget.tryBorrow(location), second = budget.tryBorrow(location);
  advance(101);
  first?.();
  first?.();
  await budget.sweep();
  expect(disposed).toEqual([]);
  second?.();
  await budget.sweep();
  expect(disposed).toEqual(["/client"]);
});

test("pasívne čítanie nemení poradie otvorenia ani neobnoví aktivitu pri kontrole pre layout", async () => {
  const { budget, disposed } = fixture({ limit: 2 });
  const a = scope("/a"), b = scope("/b");
  await budget.adopt(a);
  await budget.adopt(b);
  budget.tryBorrow(a)?.();
  await budget.adopt(scope("/c"));
  expect(disposed).toEqual(["/a"]);
  const trim = budget.releaseIdleForDocument(b.baseUrl, () => true);
  budget.tryBorrow(b)?.();
  await trim;
  expect(disposed).toEqual(["/a", "/b", "/c"]);
});

test("uvoľnenie pasívneho čítania prebudí čakajúce otvorenie, nové čítanie zatváranej lokácie sa neprijme", async () => {
  const a = scope("/a"), b = scope("/b");
  const disposed: string[] = [];
  const budget = createEngineMcpBudget({ limit: 1, idleMs: 1000, drainMs: 1000,
    busy: async () => false, dispose: async entry => { disposed.push(entry.directory); } });
  await budget.adopt(a);
  const release = budget.tryBorrow(a);
  const opening = budget.adopt(b);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(disposed).toEqual([]);
  expect(budget.tryBorrow(a)).toBeNull();
  release?.();
  await opening;
  expect(disposed).toEqual(["/a"]);
  expect(budget.activeDirectories()).toEqual(["/b"]);
});

test("layout uvoľní len nečinnú lokáciu svojho enginu a pri návrate ju znova aktivuje", async () => {
  const { budget, disposed, initialized, busy } = fixture({ limit: 4 });
  const idle = scope("/idle");
  (await budget.admit(idle))();
  (await budget.admit(scope("/chat")))();
  busy.add("/chat");
  const release = await budget.admit(scope("/request"));
  const remote = { ...idle, baseUrl: idle.baseUrl + "0" };
  (await budget.admit(remote))();
  await budget.releaseIdleForDocument(idle.baseUrl + "/", () => true);
  expect(disposed).toEqual(["/idle"]);
  expect(budget.isActive(idle)).toBe(false);
  for (const entry of [remote, scope("/chat"), scope("/request")]) expect(budget.isActive(entry)).toBe(true);
  release();
  (await budget.admit(idle))();
  expect(initialized).toEqual(["/idle", "/chat", "/request", "/idle", "/idle"]);
});

test("layout pri vypnutom limite, vypnutej nečinnosti alebo zamietnutí ani nespustí sondu", async () => {
  const location = scope("/a");
  for (const { limit, idleMs, allowed } of [
    { limit: 0, idleMs: 1000, allowed: true },
    { limit: 1, idleMs: 0, allowed: true },
    { limit: 1, idleMs: 1000, allowed: false },
  ]) {
    let probes = 0;
    const budget = createEngineMcpBudget({ limit, idleMs,
      busy: async () => { probes++; return false; }, dispose: async () => {} });
    await budget.adopt(location);
    await budget.releaseIdleForDocument(location.baseUrl, () => allowed);
    expect(probes).toBe(0);
    expect(budget.isActive(location)).toBe(true);
  }
});

test("layout preskočí aj lokáciu použitú pred začiatkom sondy", async () => {
  const { budget, disposed } = fixture({ limit: 2 });
  const first = scope("/a"), second = scope("/b");
  await budget.adopt(first);
  await budget.adopt(second);
  const trim = budget.releaseIdleForDocument(first.baseUrl, () => true);
  budget.touch(second);
  await trim;
  expect(disposed).toEqual(["/a"]);
  expect(budget.activeDirectories()).toEqual(["/b"]);
});

test("layout rešpektuje novú aktivitu aj v rovnakom tiknutí hodín a odvolanie súhlasu počas sondy", async () => {
  const location = scope("/a");
  for (const change of ["request", "touch", "cancel", "forget"]) {
    let started = () => {}, finish = () => {};
    const probing = new Promise<void>(resolve => { started = resolve; });
    const pending = new Promise<void>(resolve => { finish = resolve; });
    let allowed = true, disposals = 0;
    const budget = createEngineMcpBudget({
      limit: 1, idleMs: 1000, now: () => 1,
      busy: async () => { started(); await pending; return false; },
      dispose: async () => { disposals++; },
    });
    await budget.adopt(location);
    const trim = budget.releaseIdleForDocument(location.baseUrl, () => allowed);
    await probing;
    if (change === "request") (await budget.admit(location))();
    if (change === "touch") budget.touch(location);
    if (change === "cancel") allowed = false;
    if (change === "forget") budget.forget(location);
    finish();
    await trim;
    expect(disposals).toBe(0);
    expect(budget.isActive(location)).toBe(change !== "forget");
  }
});

test("layout preskočí nedokončenú aktiváciu pluginu, neznámy stav a po chybe obnoví evidenciu", async () => {
  const location = scope("/a");
  let finish = () => {};
  const activation = new Promise<void>(resolve => { finish = resolve; });
  let probes = 0, disposals = 0;
  const budget = createEngineMcpBudget({
    limit: 1, idleMs: 1000, initialize: () => activation,
    busy: async () => { if (++probes === 1) throw new Error("unavailable"); return false; },
    dispose: async () => { if (++disposals === 1) throw new Error("failed"); },
  });
  const trim = () => budget.releaseIdleForDocument(location.baseUrl, () => true);
  (await budget.admit(location, { awaitReady: false }))();
  await trim();
  expect(probes).toBe(0);
  finish();
  (await budget.admit(location))();
  await trim();
  expect(disposals).toBe(0);
  await trim();
  expect(disposals).toBe(1);
  expect(budget.isActive(location)).toBe(true);
  await trim();
  expect(disposals).toBe(2);
  expect(budget.isActive(location)).toBe(false);
});

test("layout sleduje iba svoj reload a počká aj na súbežné obnovenie katalógu mimo prijímacieho poradia", async () => {
  const { budget, disposed } = fixture();
  const location = scope("/client");
  const other = budget.beginReload(location.baseUrl + "0");
  const first = budget.beginReload(location.baseUrl + "/"), second = budget.beginReload(location.baseUrl);
  let done = false;
  const trim = budget.releaseIdleForDocument(location.baseUrl, () => true).then(() => { done = true; });
  first();
  first();
  await Bun.sleep(125);
  expect(done).toBe(false);
  const release = await budget.admit(location);
  second();
  await Bun.sleep(125);
  expect(done).toBe(false);
  expect(disposed).toEqual([]);
  release();
  await trim;
  expect(disposed).toEqual(["/client"]);
  other();
});

test("zrušenie počas obnovy ani vyčerpanie lehoty nespustí neskoré uvoľnenie", async () => {
  const { budget, disposed, advance } = fixture();
  const location = scope("/client");
  (await budget.admit(location))();
  const end = budget.beginReload(location.baseUrl);
  const controller = new AbortController();
  const wait = budget.releaseIdleForDocument(location.baseUrl, () => true, controller.signal);
  controller.abort();
  await expect(wait).rejects.toMatchObject({ name: "AbortError" });
  const expired = budget.releaseIdleForDocument(location.baseUrl, () => true);
  advance(15_001);
  await expired;
  end();
  expect(disposed).toEqual([]);
  expect(budget.isActive(location)).toBe(true);
});

test("layout nezačne uvoľňovať po uplynutí lehoty sondy", async () => {
  const location = scope("/client");
  let now = 0, disposed = false;
  const budget = createEngineMcpBudget({
    limit: 1, idleMs: 60_000, now: () => now,
    busy: async () => { now += 3001; return false; },
    dispose: async () => { disposed = true; },
  });
  (await budget.admit(location))();
  await budget.releaseIdleForDocument(location.baseUrl, () => true);
  expect(disposed).toBe(false);
  expect(budget.isActive(location)).toBe(true);
});

test("layout počká na začaté uvoľnenie aj po lehote sondy, zrušenie nezastaví čistenie", async () => {
  const location = scope("/client");
  const controller = new AbortController();
  let start = () => {}, finish = () => {};
  const started = new Promise<void>(resolve => { start = resolve; });
  const closing = new Promise<void>(resolve => { finish = resolve; });
  let cleaned = false;
  const budget = createEngineMcpBudget({
    limit: 1, idleMs: 60_000, busy: async () => false,
    dispose: async () => { start(); await closing; cleaned = true; },
  });
  (await budget.admit(location))();
  let done = false;
  const trim = budget.releaseIdleForDocument(location.baseUrl, () => true, controller.signal).then(() => { done = true; });
  try {
    await started;
    await new Promise(resolve => setTimeout(resolve, 3050));
    expect(done).toBe(false);
    controller.abort();
    await trim;
    expect(cleaned).toBe(false);
  } finally { finish(); }
  await budget.sweep();
  expect(cleaned).toBe(true);
  expect(budget.isActive(location)).toBe(false);
}, 12_000);

test("súbežné prvé dotyky toho istého adresára inicializujú raz", async () => {
  const { budget, initialized } = fixture({ limit: 1 });
  const releases = await Promise.all([budget.admit(scope("/a")), budget.admit(scope("/a")), budget.admit(scope("/a"))]);
  releases.forEach((release) => release());
  expect(initialized).toEqual(["/a"]);
});

test("požiadavka pluginu počas aktivácie lokality na aktiváciu nečaká (inak engine po 5 s vráti 503)", async () => {
  // Aktivácia (GET /api/model) čaká na pluginy lokality; plugin príkazov počas nej číta definície cez server.
  let finishActivation = () => {};
  const activation = new Promise<void>((resolve) => { finishActivation = resolve; });
  const initialized: string[] = [];
  const budget = createEngineMcpBudget({
    limit: 1, idleMs: 60_000, busy: async () => false, dispose: async () => {},
    initialize: async (s) => { initialized.push(s.directory); await activation; },
  });
  let opened = false;
  const first = budget.admit(scope("/a")).then((release) => { opened = true; return release; });
  // Plugin volá až počas aktivácie, teda keď už beží `initialize` lokality.
  while (!initialized.includes("/a")) await Bun.sleep(1);
  // Plugin: prepustí sa hneď, hoci aktivácia ešte beží; bežná požiadavka by tu čakala.
  const pluginRelease = await Promise.race([budget.admit(scope("/a"), { awaitReady: false }), Bun.sleep(200).then(() => null)]);
  expect(pluginRelease).not.toBeNull();
  expect(opened).toBe(false);
  pluginRelease?.();
  finishActivation();
  (await first)();
  expect(initialized).toEqual(["/a"]);
  // Prvý dotyk lokality od pluginu aktiváciu spustí, ale nečaká na ňu.
  let hold = () => {};
  const slow = createEngineMcpBudget({ limit: 1, idleMs: 60_000, busy: async () => false, dispose: async () => {},
    initialize: () => new Promise<void>((resolve) => { hold = resolve; }) });
  const direct = await Promise.race([slow.admit(scope("/b"), { awaitReady: false }), Bun.sleep(200).then(() => null)]);
  expect(direct).not.toBeNull();
  direct?.(); hold();
});

test("dva prípady naraz: plugin nezaevidovanej lokality nečaká na poradie prijímania (24. 12. 2026)", async () => {
  // Engine postavil /m023 sám; poradie drží aktivácia /m022, ktorá sa dokončí až po odpovedi pluginu.
  let answered = () => {};
  const pluginAnswered = new Promise<void>((resolve) => { answered = resolve; });
  const initialized: string[] = [];
  const disposed: string[] = [];
  const budget = createEngineMcpBudget({
    limit: 1, idleMs: 60_000, drainMs: 500, busy: async () => false, dispose: async (s) => { disposed.push(s.directory); },
    initialize: async (s) => { initialized.push(s.directory); await pluginAnswered; },
  });
  const first = budget.admit(scope("/m022"));
  while (!initialized.includes("/m022")) await Bun.sleep(1);
  const plugin = await Promise.race([budget.admit(scope("/m023"), { awaitReady: false }), Bun.sleep(200).then(() => null)]);
  expect(plugin).not.toBeNull();
  answered();
  (await first)();
  plugin?.();
  // Lokalita ostane v rozpočte: zaeviduje sa na pozadí a limit platí ďalej.
  (await budget.admit(scope("/m023")))();
  expect(initialized).toEqual(["/m022", "/m023"]);
  expect(disposed).toEqual(["/m022"]);
  expect(budget.activeDirectories()).toEqual(["/m023"]);
});

test("limit 0 zachová pôvodné správanie: všetko je aktívne, nič sa neuvoľní", async () => {
  const { budget, disposed } = fixture({ limit: 0 });
  for (const directory of ["/a", "/b", "/c"]) (await budget.admit(scope(directory)))();
  await budget.sweep();
  expect(disposed).toEqual([]);
  expect(budget.isActive(scope("/never"))).toBe(true);
});

test("explicitný reload otvorí priečinok bez inicializácie a uvoľní predošlý", async () => {
  const { budget, disposed, initialized, advance } = fixture({ limit: 1 });
  (await budget.admit(scope("/a")))();
  advance(10);
  await budget.adopt(scope("/b"));
  expect(initialized).toEqual(["/a"]);
  expect(disposed).toEqual(["/a"]);
  expect(budget.isActive(scope("/b"))).toBe(true);
  await budget.adopt(scope("/b"));
  expect(disposed).toEqual(["/a"]);
});

test("požiadavka, ktorú engine vykoná v priečinku chatu, sa rozpozná; ostatné engine cesty nie", () => {
  for (const [method, path] of [["POST", "/session/ses_1/command"], ["post", "/api/session/ses_1/prompt"], ["POST", "/api/session/ses_1/agent"],
    ["POST", "/api/session/ses_1/model"], ["PATCH", "/api/session/ses_1"], ["GET", "/session/ses_1/permission"], ["POST", "/session/ses_1/permission/per_1/reply"]]) {
    expect([method, path, engineSessionAction(method!, path!)]).toEqual([method, path, "ses_1"]);
  }
  for (const [method, path] of [["GET", "/session/ses_1"], ["GET", "/session/ses_1/message"], ["POST", "/session/ses_1/interrupt"], ["GET", "/session/active"], ["POST", "/session"], ["GET", "/mcp"]]) {
    expect([method, path, engineSessionAction(method!, path!)]).toEqual([method, path, null]);
  }
});

test("dva prípady odoslané naraz: priečinok odosielanej správy sa medzi krokmi neuvoľní ani naň nikto nečaká", async () => {
  const { budget, disposed, initialized } = fixture({ limit: 1, drainMs: 60_000 });
  const first = await budget.admit(scope("/a/M001"), { sending: true });
  const second = await budget.admit(scope("/a/M002"), { sending: true });
  // Kroky odoslania (agent, model, prijatie) prídu striedavo; ani jeden nepostaví priečinok znova.
  for (const directory of ["/a/M001", "/a/M002", "/a/M001", "/a/M002"]) (await budget.admit(scope(directory)))();
  expect(initialized).toEqual(["/a/M001", "/a/M002"]);
  expect(disposed).toEqual([]);
  first(); first();
  second();
  // Odoslané a chat už nebeží: ďalší priečinok ich uvoľní ako inokedy.
  (await budget.admit(scope("/b")))();
  expect(disposed.sort()).toEqual(["/a/M001", "/a/M002"]);
});

test("priečinok klienta so spustenými MCP: bežiaci prípad zastúpi koreň a naopak, iný klient nie", async () => {
  const { budget, advance } = fixture({ limit: 2 });
  (await budget.admit(scope("/klienti/a/Spisy/M001")))();
  (await budget.admit(scope("/klienti/ab")))();
  expect(budget.residentWithin(scope("/klienti/a"), "/klienti/a")).toBe("/klienti/a/Spisy/M001");
  expect(budget.residentWithin(scope("/klienti/a/Spisy/M002"), "/klienti/a")).toBe("/klienti/a/Spisy/M001");
  // Sám aktívny priečinok sa nezastupuje a iný klient s podobným menom sa nepočíta.
  expect(budget.residentWithin(scope("/klienti/a/Spisy/M001"), "/klienti/a")).toBeNull();
  expect(budget.residentWithin(scope("/klienti/c"), "/klienti/c")).toBeNull();
  expect(budget.residentWithin({ ...scope("/klienti/a"), baseUrl: "http://127.0.0.1:2" }, "/klienti/a")).toBeNull();
  advance(5);
  expect(fixture({ limit: 0 }).budget.residentWithin(scope("/klienti/a"), "/klienti/a")).toBeNull();
});

test("reset uvoľní nečinný priečinok aj mimo evidencie; bežiaci chat ani prebiehajúcu požiadavku nie", async () => {
  const { budget, disposed, initialized, busy } = fixture({ limit: 1 });
  expect(await budget.reset(scope("/a"))).toBe(true);
  expect(disposed).toEqual(["/a"]);
  const release = await budget.admit(scope("/b"));
  expect(await budget.reset(scope("/b"))).toBe(false);
  release();
  busy.add("/b");
  expect(await budget.reset(scope("/b"))).toBe(false);
  busy.delete("/b");
  expect(await budget.reset(scope("/b"))).toBe(true);
  expect(budget.isActive(scope("/b"))).toBe(false);
  // Prvé použitie po resete znova zaregistruje jeho MCP.
  (await budget.admit(scope("/b")))();
  expect(initialized).toEqual(["/b", "/b"]);
});

test("zlyhané uvoľnenie cez reset ohlási chybu a priečinok ostane v evidencii", async () => {
  const failure = new Error("engine");
  const budget = createEngineMcpBudget({ limit: 1, idleMs: 0, busy: async () => false, dispose: async () => { throw failure; } });
  (await budget.admit(scope("/a")))();
  await expect(budget.reset(scope("/a"))).rejects.toBe(failure);
  expect(budget.isActive(scope("/a"))).toBe(true);
});

test("settleWithin: skorý výsledok vráti hneď, neskorá chyba ide do záznamu", async () => {
  const late: unknown[] = [];
  const failure = new Error("skoro");
  expect(await settleWithin(Promise.resolve(), 1_000, (error) => late.push(error))).toEqual({});
  expect(await settleWithin(Promise.reject(failure), 1_000, (error) => late.push(error))).toEqual({ error: failure });
  let fail: (reason: unknown) => void = () => {};
  const slow = new Promise<void>((_, reject) => { fail = reject; });
  expect(await settleWithin(slow, 5, (error) => late.push(error))).toEqual({});
  expect(late).toEqual([]);
  fail(failure);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(late).toEqual([failure]);
});

test("zastaraný neotvorený priečinok sa uvoľní pred prijatím, aktívny ani adoptovaný nie", async () => {
  const { budget, disposed, initialized } = fixture({ limit: 1 });
  budget.markStale(scope("/a"));
  (await budget.admit(scope("/a")))();
  expect(disposed).toEqual(["/a"]);
  expect(initialized).toEqual(["/a"]);
  budget.markStale(scope("/a"));
  (await budget.admit(scope("/a")))();
  expect(disposed).toEqual(["/a"]);
  budget.markStale(scope("/b"));
  await budget.adopt(scope("/b"));
  expect(disposed).toEqual(["/a", "/a"]);
});

test("cesty, pri ktorých záleží na konfigurácii inštancie", () => {
  expect(readsEngineConfig("/provider")).toBe(true);
  expect(readsEngineConfig("/config/providers")).toBe(true);
  expect(readsEngineConfig("/agent")).toBe(true);
  expect(readsEngineConfig("/skill")).toBe(true);
  expect(readsEngineConfig("/api/model")).toBe(true);
  expect(readsEngineConfig("/session")).toBe(false);
  expect(readsEngineConfig("/event")).toBe(false);
  expect(readsEngineConfig("/session/ses_1/message")).toBe(false);
});

test("nastavenia z prostredia", () => {
  expect(engineMcpBudgetSettings({})).toEqual({ limit: 1, idleMs: 600_000, drainMs: 2_000 });
  expect(engineMcpBudgetSettings({ LAWOSS_ENGINE_MCP_INSTANCES: "0", LAWOSS_ENGINE_MCP_IDLE_MS: "5000", LAWOSS_ENGINE_MCP_DRAIN_MS: "0" })).toEqual({ limit: 0, idleMs: 5_000, drainMs: 0 });
  expect(engineMcpBudgetSettings({ LAWOSS_ENGINE_MCP_INSTANCES: "-2" })).toEqual({ limit: 1, idleMs: 600_000, drainMs: 2_000 });
});

test("#367: ďalší klient počká na dobehnutie krátkej požiadavky predošlého, limit sa neprekročí", async () => {
  // Meranie alfa13: výpis rozhovorov predošlého klienta (GET /api/location) práve bežal, nový klient sa prijal nad
  // limit a dve sady MCP bežali do kontroly (2,1–2,4 GB).
  const events: string[] = [];
  const budget = createEngineMcpBudget({
    limit: 1, idleMs: 60_000, drainMs: 1_000, busy: async () => false,
    dispose: async (s) => { events.push(`dispose ${s.directory}`); },
    initialize: async (s) => { events.push(`init ${s.directory}`); },
  });
  (await budget.admit(scope("/a")))();
  const readA = await budget.admit(scope("/a"));
  const openB = budget.admit(scope("/b"));
  await Bun.sleep(20);
  // Kým beží požiadavka do A, B sa nestavia; ďalšia požiadavka do A ju nepredĺži, čaká v poradí.
  expect(events).toEqual(["init /a"]);
  const lateA = budget.admit(scope("/a"));
  readA();
  (await openB)();
  expect(events).toEqual(["init /a", "dispose /a", "init /b"]);
  // Neskorá požiadavka do A ho postaví znova až po B, opäť v limite.
  (await lateA)();
  expect(events).toEqual(["init /a", "dispose /a", "init /b", "dispose /b", "init /a"]);
  expect(budget.activeDirectories()).toEqual(["/a"]);
});

test("#367: počas sondy pôvodne voľného klienta počká katalóg, plugin pri aktivácii prejde", async () => {
  for (const state of ["idle", "busy", "unknown"]) {
    let started = () => {}, finish = () => {};
    const probing = new Promise<void>(resolve => { started = resolve; });
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const events: string[] = [];
    const a = scope("/a"), b = scope("/b");
    const budget = createEngineMcpBudget({
      limit: 1, idleMs: 60_000, drainMs: 1_000,
      busy: async entry => {
        if (entry.directory !== a.directory) return false;
        started();
        await pending;
        if (state === "unknown") throw new Error("unavailable");
        return state === "busy";
      },
      dispose: async entry => { events.push(`dispose ${entry.directory}`); },
      initialize: async entry => { events.push(`init ${entry.directory}`); },
    });
    (await budget.admit(a))();
    const openB = budget.admit(b);
    await probing;
    // Po GET /model sa vrátia súbežné čítania provider, model/default, integration a mcp.
    const reads = Array.from({ length: 4 }, () => budget.admit(a));
    (await budget.admit(a, { awaitReady: false }))();
    const passive = budget.tryBorrow(a);
    passive?.();
    finish();
    (await openB)();
    for (const release of await Promise.all(reads)) release();
    expect(events).toEqual(state === "idle"
      ? ["init /a", "dispose /a", "init /b", "dispose /b", "init /a"]
      : ["init /a", "init /b"]);
    expect(passive).toBeNull();
    expect(budget.activeDirectories()).toEqual(state === "idle" ? ["/a"] : ["/a", "/b"]);
  }
});

test("#367: bežiaci chat sa nečaká a neuvoľní; príliš dlhá požiadavka po lehote pustí nového nad limit", async () => {
  const busy = new Set<string>(["/a"]);
  const disposed: string[] = [];
  const budget = createEngineMcpBudget({
    limit: 1, idleMs: 60_000, drainMs: 50, busy: async (s) => busy.has(s.directory),
    dispose: async (s) => { disposed.push(s.directory); },
  });
  const runA = await budget.admit(scope("/a"));
  const started = Date.now();
  (await budget.admit(scope("/b")))();
  expect(Date.now() - started).toBeLessThan(40);
  expect(disposed).toEqual([]);
  runA();
  busy.clear();
  const readB = await budget.admit(scope("/b"));
  (await budget.admit(scope("/c")))();
  // A nečinný sa uvoľní, B s požiadavkou dlhšou ako lehota ostane (pôvodné správanie), C sa prijme.
  expect(disposed).toEqual(["/a"]);
  expect(budget.activeDirectories().sort()).toEqual(["/b", "/c"]);
  readB();
});

test("late cleanup after a restart cannot forget a replacement on the same port", async () => {
  const { budget, disposed, initialized } = fixture({ limit: 1 });
  const first = { ...scope("/a"), authHeader: "first" };
  const next = { ...first, authHeader: "next" };
  const release = await budget.admit(first);
  budget.forget(first);
  (await budget.admit(next))();
  budget.forget(first);
  release();
  expect(budget.isActive(next)).toBe(true);
  (await budget.admit(next))();
  expect(initialized).toEqual(["/a", "/a"]);
  expect(disposed).toEqual([]);
});

test("čítanie priečinka klienta zastúpi aj prípad, ktorý sa ešte len otvára; uvoľňovaný priečinok už nezastupuje", async () => {
  const { budget, disposed } = fixture({ limit: 1, drainMs: 1_000 });
  const reading = await budget.admit(scope("/klienti/a"));
  // Klient ešte číta svoje modely, keď si chat prípadu otvára vlastný priečinok.
  const opening = budget.admit(scope("/klienti/a/Spisy/M001"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(budget.residentWithin(scope("/klienti/a"), "/klienti/a")).toBe("/klienti/a/Spisy/M001");
  reading();
  (await opening)();
  expect(disposed).toEqual(["/klienti/a"]);
  expect(budget.residentWithin(scope("/klienti/a"), "/klienti/a")).toBe("/klienti/a/Spisy/M001");
  expect(budget.residentWithin(scope("/klienti/a/Spisy/M001"), "/klienti/a")).toBeNull();
});
