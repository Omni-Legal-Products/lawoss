import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalService } from "../../approvals.js";
import { ReloadEventStore } from "../../events.js";
import { matchRoute, type Route } from "../../routes/registry.js";
import { OfficialTextResultSchema } from "@legalwork/types/lawoss-source-citation";
import { TokenService } from "../../tokens.js";
import type { ServerConfig } from "../../types.js";
import { registerOpenCommentaryRoutes } from "./routes.js";
import { OpenCommentaryService } from "./service.js";
import { buildSyntheticTarGz } from "./sync.test.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

function createTestHarness() {
  const dir = mkdtempSync(join(tmpdir(), "lawoss-oc-routes-"));
  const archive = buildSyntheticTarGz([
    { name: "Komentar-OSR-99-1963-main/INDEX.md", content: "# Index\nAktuální znění k 1. 1. 2026" },
    {
      name: "Komentar-OSR-99-1963-main/08-dokazovani.md",
      content: `## § 120 — Projednací zásada\n\n> Účastníci jsou povinni označit důkazy.\n\n### Výklad\nNosník procesu.`,
    },
    { name: "Komentar-OSR-99-1963-main/DUVODOVA-ZPRAVA.md", content: "# Důvodová zpráva\nText." },
  ]);

  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "client",
    hostToken: "host",
    configPath: join(dir, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: [],
    authorizedRoots: [dir],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
    workspaces: [],
  };

  const network: { offline: boolean; catalog: Array<Record<string, string>> | null } = { offline: false, catalog: null };
  const service = new OpenCommentaryService({
    config,
    fetchImpl: async (input) => {
      const url = String(input);
      if (network.offline) throw new TypeError("fetch failed");
      if (url.includes("catalog-all.json")) {
        return Response.json([
          {
            jurisdiction: "CZ",
            law: "99/1963",
            abbreviation: "OSŘ",
            description: "Občanský soudní řád (99/1963 Sb.)",
            total: 1,
            json: "99/1963/index.json",
            sources: { "LexaurinTheDog/Komentar-OSR-99-1963": { commit: "aaa" } },
          },
        ]);
      }
      if (url.endsWith("/99/1963/index.json")) {
        return Response.json({
          entries: [
            {
              jurisdiction: "CZ",
              law: "99/1963",
              abbreviation: "OSŘ",
              type: "section",
              number: "120",
              title: "Projednací zásada",
              heading: "§ 120 — Projednací zásada",
              repository: "LexaurinTheDog/Komentar-OSR-99-1963",
              file: "08-dokazovani.md",
              path: "/99/1963/120/",
              width: 1,
              coverage: "individual",
              url: "https://github.com/LexaurinTheDog/Komentar-OSR-99-1963/blob/main/08-dokazovani.md#-120",
              source: "https://github.com/LexaurinTheDog/Komentar-OSR-99-1963/blob/aaa/08-dokazovani.md?plain=1#L1",
              alternatives: [],
            },
          ],
        });
      }
      if (url.includes("repos-index.json") && network.catalog) return Response.json({ repos: network.catalog });
      if (url.includes("codeload.github.com")) return new Response(Buffer.from(archive), { status: 200 });
      if (url.includes("e-sbirka.gov.cz/sbr-cache/dokumenty-sbirky/%2Fsb%2F1963%2F99") && url.includes("/fragmenty")) {
        return Response.json({
          pocetStranek: 1,
          seznam: [{ eli: "/eli/cz/sb/1963/99/2026-01-01/par_120", kodTypuFragmentu: "Paragraf", xhtml: "<p>§ 120 text</p>" }],
        });
      }
      if (url.includes("e-sbirka.gov.cz/sbr-cache/dokumenty-sbirky/%2Fsb%2F1963%2F99")) {
        return Response.json({ nazev: "Občanský soudní řád", uplnaCitace: "99/1963 Sb.", datumUcinnostiZneniOd: "2026-01-01" });
      }
      return new Response(null, { status: 404 });
    },
  });

  cleanups.push(() => {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const routes: Route[] = [];
  registerOpenCommentaryRoutes({
    routes,
    config,
    service,
    decisions: { officialText: async (reference) => ({ status: "plugin_missing", source: "judikaty", citation: reference, lawTitle: null, text: null, date: "", effectiveFrom: null, effectiveTo: null, sourceUrl: null, checkedAt: "2026-12-31T00:00:00.000Z" }) },
    jsonResponse: (value, status = 200) => Response.json(value, { status }),
    readJsonBodyLimited: async (req) => (await req.json()) as Record<string, unknown>,
    ensureWritable: () => undefined,
  });

  const call = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://127.0.0.1${path}`);
    const matched = matchRoute(routes, method, url.pathname);
    if (!matched) throw new Error(`Route not found: ${method} ${path}`);
    const request = new Request(url.toString(), {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    });
    const res = await matched.handler({
      request,
      url,
      params: matched.params,
      config,
      approvals: new ApprovalService(config.approval),
      reloadEvents: new ReloadEventStore(),
      tokens: new TokenService(config),
    });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  };

  return { call, service, network };
}

describe("Open Commentary HTTP routes", () => {
  test("katalóg, sync, detail § pod 15 ms, FTS5 search, pin a verify-primary", async () => {
    const { call } = createTestHarness();

    const catalog = await call("GET", "/lawoss/commentary/catalog?jurisdiction=cz-sk");
    expect(catalog.status).toBe(200);
    expect((catalog.data.items as unknown[]).length).toBeGreaterThanOrEqual(14);

    const pinned = await call("PUT", "/lawoss/commentary/laws/Komentar-OSR-99-1963/pin", { pinned: false });
    expect(pinned.status).toBe(200);
    expect(pinned.data.pinned).toBe(false);

    const law = await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963");
    expect(law.status).toBe(200);

    // Benchmark cachovaného dotazu na § 120 — musí byť výrazne pod 15 ms
    const t0 = performance.now();
    const prov = await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963/provisions/120");
    const elapsedMs = performance.now() - t0;
    expect(prov.status).toBe(200);
    expect(prov.data.provisionKey).toBe("120");
    expect(String(prov.data.secondarySourceNotice)).toContain("Sekundární zdroj");
    expect(elapsedMs).toBeLessThan(15);

    const search = await call("GET", "/lawoss/commentary/search?q=nosnik");
    expect(search.status).toBe(200);
    expect((search.data.items as unknown[]).length).toBe(1);

    const supp = await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963/supplements/duvodova");
    expect(supp.status).toBe(200);

    const verified = await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963/provisions/120/verify-primary");
    expect(verified.status).toBe(200);
    expect(verified.data.status).toBe("verified");
    expect(verified.data.officialText).toBe("§ 120 text");
  });

  test("úradný text citácie bez katalógu komentárov; neplatný dotaz sa von nepošle", async () => {
    const { call } = createTestHarness();
    const found = await call("GET", "/lawoss/commentary/official-text?jurisdiction=cz&number=99&year=1963&provision=120&date=2026-01-01");
    expect(found.status).toBe(200);
    expect(OfficialTextResultSchema.parse(found.data)).toMatchObject({ status: "found", text: "§ 120 text", date: "2026-01-01" });
    for (const query of ["jurisdiction=sk&number=99&year=1963", "jurisdiction=pl&number=99&year=1963&provision=120", "jurisdiction=cz&number=99&year=1963&provision=../120", "jurisdiction=cz&number=99&year=1963&provision=120&date=2026-02-30"])
      await expect(call("GET", `/lawoss/commentary/official-text?${query}`)).rejects.toMatchObject({ status: 400, code: "invalid_official_text_query" });
  });

  test("rozhodnutie sa hľadá podľa ECLI alebo značky; iný text sa doplnku nepošle", async () => {
    const { call } = createTestHarness();
    const one = await call("GET", "/lawoss/commentary/decision-text?reference=III.%20%C3%9AS%20234%2F2020");
    expect(OfficialTextResultSchema.parse(one.data)).toMatchObject({ status: "plugin_missing", citation: "III.ÚS234/2020" });
    for (const reference of ["", "Jozef Vymyslený", "ECLI:CZ:NS:2020:1.1", "--help"])
      await expect(call("GET", `/lawoss/commentary/decision-text?reference=${encodeURIComponent(reference)}`)).rejects.toMatchObject({ status: 400, code: "invalid_decision_reference" });
  });

  test("zákon zaindexovaný bez ustanovení sa pri otvorení stiahne znova (MČ 16. 12. 2026)", async () => {
    const { call, service } = createTestHarness();
    await call("GET", "/lawoss/commentary/catalog?jurisdiction=cz-sk");
    const first = await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963");
    expect((first.data.item as { provisionCount: number }).provisionCount).toBeGreaterThan(0);
    // Stav po staršom parseri: kapitoly ostali, ustanovenia nie.
    const adapter = await (service.db as unknown as { ensureOpen: () => Promise<{ run: (sql: string, params?: unknown[]) => void }> }).ensureOpen();
    adapter.run("DELETE FROM provisions WHERE repo = ?", ["Komentar-OSR-99-1963"]);
    adapter.run("UPDATE catalog SET provision_count = 0 WHERE repo = ?", ["Komentar-OSR-99-1963"]);
    const again = await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963");
    expect(again.status).toBe(200);
    expect((again.data.item as { provisionCount: number }).provisionCount).toBeGreaterThan(0);
    expect((await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963/provisions/120")).status).toBe(200);
  });

  test("komentár spracovaný starším parserom sa pri otvorení spracuje znova, bez siete ostane pôvodný (MČ 16. 12. 2026)", async () => {
    const { call, service, network } = createTestHarness();
    await call("GET", "/lawoss/commentary/catalog?jurisdiction=cz-sk");
    await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963");
    const adapter = await (service.db as unknown as { ensureOpen: () => Promise<{ run: (sql: string, params?: unknown[]) => void }> }).ensureOpen();
    const markOld = () => {
      adapter.run("UPDATE provisions SET heading = provision_label WHERE repo = ?", ["Komentar-OSR-99-1963"]);
      adapter.run("UPDATE meta SET value = '1' WHERE key = ?", ["parser_version:Komentar-OSR-99-1963"]);
    };
    const heading = async () => {
      const law = await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963");
      expect(law.status).toBe(200);
      expect((law.data.item as { syncState: string }).syncState).toBe("indexed");
      return (law.data.provisions as Array<{ heading: string }>)[0]!.heading;
    };

    markOld();
    network.offline = true;
    expect(await heading()).toBe("§ 120");
    network.offline = false;
    expect(await heading()).toBe("§ 120 — Projednací zásada");
  });

  test("novinky: nový a zmenený komentár, pripnutý sa stiahne sám, označenie ako videné (MČ 16. 12. 2026)", async () => {
    const { call, service, network } = createTestHarness();
    const osr = (updatedAt: string) => ({
      name: "Komentar-OSR-99-1963",
      jurisdiction: "cz",
      lawNumber: "99/1963 Sb.",
      title: "Občanský soudní řád",
      default_branch: "main",
      updated_at: updatedAt,
    });
    network.catalog = [osr("2026-12-01T10:00:00Z")];
    await call("POST", "/lawoss/commentary/catalog/refresh");
    // Prvé stiahnutie zoznamu po inštalácii novinky nehlási.
    expect((await call("GET", "/lawoss/commentary/news")).data.items).toEqual([]);

    await call("PUT", "/lawoss/commentary/laws/Komentar-OSR-99-1963/pin", { pinned: true });
    await call("GET", "/lawoss/commentary/laws/Komentar-OSR-99-1963");

    network.catalog = [
      osr("2026-12-16T10:00:00Z"),
      { name: "Komentar-SK-ZAK-1-2026", jurisdiction: "sk", title: "Testovací zákon", default_branch: "main", updated_at: "2026-12-16T09:00:00Z" },
    ];
    await call("POST", "/lawoss/commentary/catalog/refresh");
    const news = await call("GET", "/lawoss/commentary/news");
    expect(news.data.newCount).toBe(1);
    expect(news.data.updatedCount).toBe(1);
    const kinds = Object.fromEntries((news.data.items as Array<{ repo: string; kind: string }>).map((entry) => [entry.repo, entry.kind]));
    expect(kinds).toEqual({ "Komentar-OSR-99-1963": "updated", "Komentar-SK-ZAK-1-2026": "new" });

    expect((await service.checkForUpdates()).autoUpdated).toEqual(["Komentar-OSR-99-1963"]);
    const after = (await call("GET", "/lawoss/commentary/news")).data.items as Array<{ repo: string; autoUpdated: boolean; item: { syncState: string } }>;
    const updated = after.find((entry) => entry.repo === "Komentar-OSR-99-1963")!;
    expect(updated.autoUpdated).toBe(true);
    expect(updated.item.syncState).toBe("indexed");

    const seenOne = await call("POST", "/lawoss/commentary/news/seen", { repos: ["Komentar-SK-ZAK-1-2026"] });
    expect((seenOne.data.items as Array<{ repo: string }>).map((entry) => entry.repo)).toEqual(["Komentar-OSR-99-1963"]);
    const seenAll = await call("POST", "/lawoss/commentary/news/seen", {});
    expect(seenAll.data.items).toEqual([]);
  });

  test("GET /lawoss/commentary/resolve vyhľadá ustanovenie podľa citácie", async () => {
    const { call } = createTestHarness();
    const res = await call("GET", "/lawoss/commentary/resolve?q=" + encodeURIComponent("§ 120 OSŘ"));
    expect(res.status).toBe(200);
    const items = res.data.items as Array<{ repo: string; provisionKey: string }>;
    expect(items[0]).toMatchObject({ repo: "Komentar-OSR-99-1963", provisionKey: "120" });
  });
});
