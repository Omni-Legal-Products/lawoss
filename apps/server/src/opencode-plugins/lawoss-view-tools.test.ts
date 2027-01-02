import { expect, test } from "bun:test";
import ViewTools, { withCardNote } from "./lawoss-view-tools.js";
import { lawossNativePlugin } from "./lawoss-native-test-support.js";
import type { OpenCodeContext } from "./office-plugin-shared.js";

const LawossViewTools = (initial: OpenCodeContext = {}) => lawossNativePlugin(ViewTools, initial);
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { scopedWikiRuntime } from "../wiki/scoped-runtime.test-helper.js";
import type { ServerConfig } from "../types.js";

test("LAWOSS exposes the five local view tools and the chat cards without wiki tools or native file hooks", async () => {
  const plugin = await LawossViewTools();
  expect(Object.keys(plugin.tool).sort()).toEqual(["lawoss_ask_details", "lawoss_company_check", "lawoss_contract_review", "lawoss_late_interest", "lawoss_next_steps", "view_catalog", "view_create", "view_list", "view_read", "view_update"]);
  // Only the LAWOSS view, chat card, late-interest, company check and contract review rules: no wiki rules, wiki tools or wiki reminders.
  const output = { system: await plugin.system() };
  expect(output.system).toHaveLength(5);
  expect(output.system.join("\n")).toContain("lawoss_next_steps");
  expect(output.system.join("\n")).not.toContain("## Markdown wikis");
  expect(output.system.join("\n")).toContain("queries: {}");
  expect(output.system.join("\n")).toContain("user chooses Save");
  const catalog = await plugin.tool.view_catalog!.execute({});
  expect(String(catalog)).toContain("Stack");
});

test("workspace preview works through the real authenticated server; another client remains denied", async () => {
  const root = await mkdtemp(join(tmpdir(), "lawoss-view-syn-"));
  const directory = join(root, "SYN-client"); await mkdir(directory);
  const other = join(root, "SYN-other"); await mkdir(other);
  const config: ServerConfig = { host: "127.0.0.1", port: 0, token: "synthetic-client", hostToken: "synthetic-host",
    configPath: join(root, "server.json"), approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [{ id: "syn", path: directory, name: "SYN Client", preset: "starter", workspaceType: "local" }, { id: "other", path: other, name: "SYN Other", preset: "starter", workspaceType: "local" }],
    authorizedRoots: [directory, other], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false };
  const runtime = await scopedWikiRuntime(config, "syn-session", directory);
  try {
    await runtime.run(async () => {
      const plugin = await LawossViewTools({ sessionID: "syn-session", directory });
      const input = { version: 1, title: "SYN report", mode: "report", catalog: "legalwork-1", program: 'root = Text("SYN overview")', queries: {} };
      const output = await plugin.tool.view_create!.execute({ input });
      const preview = JSON.parse(output);
      expect(preview.status).toBe("preview");
      expect(preview.owner).toEqual({ kind: "workspace", id: "syn" });
      const deniedRaw = await plugin.tool.view_create!.execute({ owner: { kind: "workspace", id: "other" }, input });
      const denied = JSON.parse(deniedRaw);
      expect(denied.ok).toBe(false);
      const listRaw = await plugin.tool.view_list!.execute({});
      const list = JSON.parse(listRaw);
      expect(list.items).toEqual([]);
    });
  } finally { await runtime.close(); await rm(root, { recursive: true, force: true }); }
});

test("wiki owners are rejected before any API request; scoped workspace errors stay errors", async () => {
  const plugin = await LawossViewTools();
  for (const [name, tool] of Object.entries(plugin.tool)) {
    if (!name.startsWith("view_")) continue;
    const raw = await tool.execute({ owner: { kind: "wiki", id: "private" } });
    const result = JSON.parse(raw);
    expect(result.code).toBe("view_workspace_required");
  }
  const raw = await plugin.tool.view_list!.execute({});
  const result = JSON.parse(raw);
  expect(result.ok).toBe(false);
});

test("N-A11-24: polia pohľadu mimo input sa presunú dovnútra, ostatné argumenty ostanú", async () => {
  const { normalizeViewArgs } = await import("./lawoss-view-tools.js");
  const input = { version: 1, title: "SYN", mode: "report", catalog: "legalwork-1", queries: {} };
  expect(normalizeViewArgs({ input, program: 'root = Text("x")' })).toEqual({ input: { ...input, program: 'root = Text("x")' } });
  expect(normalizeViewArgs({ ...input, program: "p", owner: { kind: "workspace", id: "syn" } }))
    .toEqual({ owner: { kind: "workspace", id: "syn" }, input: { ...input, program: "p" } });
  // Hodnota vnútri input má prednosť; argumenty bez polí pohľadu sa nemenia.
  expect(normalizeViewArgs({ input: { ...input, program: "vnútri" }, program: "vonku" })).toEqual({ input: { ...input, program: "vnútri" } });
  const plain = { owner: { kind: "workspace", id: "syn" }, input };
  expect(normalizeViewArgs(plain)).toBe(plain);
  // Zmena rozloženia neuloženého náhľadu: `program` ostáva vedľa `preview_id`, dáta doplní náhľad.
  const layout = { preview_id: "call_1", program: 'root = Table(vec.rows)\nvec = Query("data", {name:"lehoty"}, {rows:[],total:0})' };
  expect(normalizeViewArgs(layout)).toBe(layout);
  expect(normalizeViewArgs({ preview_id: "call_1", ...input, program: "p" })).toEqual({ preview_id: "call_1", input: { ...input, program: "p" } });
});

test("N-A11-24: neplatný vstup povie, ktoré pole chýba", async () => {
  const plugin = await LawossViewTools();
  const raw = await plugin.tool.view_create!.execute({ input: { version: 1, title: "SYN", mode: "report", catalog: "legalwork-1", queries: {} } });
  const result = JSON.parse(raw);
  expect(result.ok).toBe(false);
  expect(result.code).toBe("wiki_invalid_data");
  expect(result.issues.map((issue: { path: string }) => issue.path)).toContain("input.program");
});

test("asOf v sekundách sa prepočíta na milisekundy, v milisekundách ostane", async () => {
  const { normalizeViewArgs } = await import("./lawoss-view-tools.js");
  const input = { version: 1, title: "SYN", mode: "report", catalog: "legalwork-1", program: "p", queries: {},
    datasets: { a: { rows: [], total: 0, revision: "r", asOf: 1_794_048_000, truncated: false }, b: { rows: [], total: 0, revision: "r", asOf: 1_794_048_000_000, truncated: false } } };
  const out = normalizeViewArgs({ input }) as { input: { datasets: Record<string, { asOf: number }> } };
  expect(out.input.datasets.a.asOf).toBe(1_794_048_000_000);
  expect(out.input.datasets.b.asOf).toBe(1_794_048_000_000);
});

test("N-A11-24: program s nedeklarovaným zdrojom dát sa nevráti ako preview", async () => {
  const { viewProgramIssues } = await import("./lawoss-view-tools.js");
  const datasets = { rows: { rows: [{ status: "Aktívny", count: 3 }], total: 1, revision: "r", asOf: 1, truncated: false } };
  const base = { version: 1, title: "SYN", mode: "report", catalog: "legalwork-1", queries: {}, datasets };
  // Kolo 3: model vynechal Query a poslal priamo meno datasetu.
  const missing = viewProgramIssues({ ...base, program: 'root = Stack([BarChart(rows, "status", ["count"], "Stavy")])' });
  expect(missing).toHaveLength(1);
  expect(missing[0].message).toContain('Query("data", {name:"rows"}');
  // Správny tvar prejde.
  expect(viewProgramIssues({ ...base, program: 'm = Query("data", {name:"rows"}, {rows:[],total:0})\nroot = Stack([Table(m.rows, [{field:"status",label:"Stav"}], true)])' })).toEqual([]);
  // Query na neexistujúci dataset a pomenovaný argument.
  const wrong = viewProgramIssues({ ...base, program: 'm = Query("data", {name:"veci"}, {rows:[],total:0})\nroot = Stack([Table(m.rows, [{field:"a",label:"A"}], searchable=true)])' });
  expect(wrong.map((issue) => issue.message).join(" ")).toContain('"veci"');
  expect(wrong.map((issue) => issue.message).join(" ")).toContain('"searchable="');
  // Priradenie na začiatku riadku nie je pomenovaný argument.
  expect(viewProgramIssues({ ...base, program: 'root = Stack([Text("a")])' })).toEqual([]);
});

test("N-A11-24: view_create s chybným programom vráti view_program_invalid, nie preview", async () => {
  const plugin = await LawossViewTools();
  const raw = await plugin.tool.view_create!.execute({ input: { version: 1, title: "SYN", mode: "report", catalog: "legalwork-1", queries: {},
    datasets: { rows: { rows: [], total: 0, revision: "r", asOf: 1, truncated: false } }, program: 'root = Stack([Table(rows, [{field:"a",label:"A"}], true)])' } }, {});
  const result = JSON.parse(raw);
  expect(result.ok).toBe(false);
  expect(result.code).toBe("view_program_invalid");
});

test("N-A11-24: vzor z katalógu a text so znakom = nie sú chybou", async () => {
  const { viewProgramIssues } = await import("./lawoss-view-tools.js");
  const base = { version: 1, title: "SYN", mode: "dashboard", catalog: "legalwork-1", queries: { clients: {} } };
  expect(viewProgramIssues({ ...base, program: 'clients = Query("wiki_query", {name:"clients"}, {rows:[],total:0})\nroot = Stack([Heading("Client engagements", 1), Metric("Clients", clients.total), Card("Engagement stages", [Board(clients.rows, "properties.stage", "title", [{field:"properties.partner",label:"Partner"}])])])' })).toEqual([]);
  expect(viewProgramIssues({ ...base, program: 'root = Stack([Text("Suma, x=1 a (y=2)")])' })).toEqual([]);
});

test("chat cards return the validated input and reject oversized or empty input (nápad 88)", async () => {
  const plugin = await LawossViewTools();
  const steps = JSON.parse(await plugin.tool.lawoss_next_steps!.execute({ steps: [{ label: " Pripraviť výzvu ", prompt: "Priprav predžalobnú výzvu pre SYN s.r.o." }] }));
  expect(steps).toEqual({ ok: true, shown: true, steps: [{ label: "Pripraviť výzvu", prompt: "Priprav predžalobnú výzvu pre SYN s.r.o." }] });
  await expect(plugin.tool.lawoss_next_steps!.execute({ steps: [] })).rejects.toThrow();
  const five = Array.from({ length: 5 }, (_, i) => ({ label: `Krok ${i}`, prompt: "SYN" }));
  await expect(plugin.tool.lawoss_next_steps!.execute({ steps: five })).rejects.toThrow();
  const form = JSON.parse(await plugin.tool.lawoss_ask_details!.execute({ title: "Údaje pre výzvu", fields: [{ label: "IČO" }, { label: "Doručené", type: "date", required: true }] }));
  expect(form.fields).toEqual([{ label: "IČO", type: "text" }, { label: "Doručené", type: "date", required: true }]);
  await expect(plugin.tool.lawoss_ask_details!.execute({ title: "SYN", fields: [{ label: "Typ", type: "choice" }] })).rejects.toThrow();
});

test("skill doplnku dostane pred text pokyn na kartu, iný skill ostáva bez zmeny", () => {
  const body = { content: "TELO" };
  for (const id of ["kalkulacky-pravne-vypocty", "kalkulacky-pravne-vypocty-remote", "cz-kalkulacky"]) expect(withCardNote({ id }, body).content).toMatch(/lawoss_late_interest[\s\S]*TELO$/);
  expect(withCardNote({ id: "orsr-obchodny-register" }, { content: [{ type: "text", text: "TELO" }] }).content).toMatchObject([{ text: expect.stringContaining("lawoss_company_check") }, { text: "TELO" }]);
  expect(withCardNote({ id: "judikaty" }, body)).toBe(body);
  expect(withCardNote(undefined, body)).toBe(body);
});
