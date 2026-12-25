import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCommentaryDb, parseJurisdictionFilter } from "./db.js";
import { parseLawRepository } from "./parser.js";

const tempDirs: string[] = [];
const dbs: OpenCommentaryDb[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createTempDb(): { dir: string; db: OpenCommentaryDb } {
  const dir = mkdtempSync(join(tmpdir(), "lawoss-oc-db-"));
  tempDirs.push(dir);
  const db = new OpenCommentaryDb(dir);
  dbs.push(db);
  return { dir, db };
}

describe("OpenCommentaryDb (SQLite FTS5)", () => {
  test("zasieva predvolené CZ/SK kódexy, pripína ich a indexuje s FTS5 bez diakritiky", async () => {
    const { db } = createTempDb();
    const initial = await db.queryCatalog({ jurisdiction: "cz-sk" });
    expect(initial.totalCount).toBeGreaterThanOrEqual(14);
    expect(initial.items.every((i) => i.pinned)).toBe(true);

    const osr = await db.getCatalogEntry("Komentar-OSR-99-1963");
    expect(osr?.shortCode).toBe("OSŘ");

    const toggled = await db.togglePin("Komentar-OSR-99-1963", false);
    expect(toggled?.pinned).toBe(false);

    const parsed = parseLawRepository("Komentar-OSR-99-1963", "main", [
      { path: "INDEX.md", content: "Aktuální znění k 1. 1. 2026" },
      {
        path: "08-dokazovani.md",
        content: `## § 120 — Projednací zásada\n\n> Účastníci jsou povinni označit důkazy.\n\n**Judikatura:** 29 Odo 1538/2006\n\n### Výklad\nŘeší koncentrace řízení a projednací zásadu.`,
      },
      {
        path: "judikatura/NS-29-Odo-1538-2006.md",
        content: "# NS 29 Odo 1538/2006\n**Spisová značka:** 29 Odo 1538/2006\nPrávní věta.",
      },
    ]);
    await db.replaceLawContent("Komentar-OSR-99-1963", parsed, 4096);

    const hits = await db.searchProvisions({ q: "projednaci zasada", jurisdiction: "cz" });
    expect(hits).toHaveLength(1);
    expect(hits[0].provisionKey).toBe("120");

    const p120 = await db.getProvision("Komentar-OSR-99-1963", "§ 120");
    expect(p120?.linkedCaseCards).toHaveLength(1);
    expect(p120?.consolidationDate).toBe("2026-01-01");
  });

  test("close() uvoľní SQLite aj WAL handlery a súbor ide ihneď zmazať", async () => {
    const { db } = createTempDb();
    await db.queryCatalog();
    db.close();
    // Overenie podľa AGENTS.md (bez leakujúcich SQLite/WAL handlerov)
    unlinkSync(db.filePath);
  });

  test("LRU evikcia uvoľní nepripnuté zákony nad 250 MB limit a zachová pripnuté", async () => {
    const { db } = createTempDb();
    await db.upsertCatalog([
      { repo: "Komentar-Unpinned-1-2020", defaultBranch: "main", updatedAt: "2026-01-01T00:00:00Z" },
      { repo: "Komentar-Unpinned-2-2020", defaultBranch: "main", updatedAt: "2026-01-01T00:00:00Z" },
    ]);
    const law = parseLawRepository("Komentar-Unpinned-1-2020", "main", [
      { path: "01.md", content: "## § 1 — Test\nObsah." },
    ]);
    await db.replaceLawContent("Komentar-Unpinned-1-2020", law, 200 * 1024 * 1024);
    await db.replaceLawContent("Komentar-Unpinned-2-2020", law, 100 * 1024 * 1024);

    const evicted = await db.getCatalogEntry("Komentar-Unpinned-1-2020");
    const kept = await db.getCatalogEntry("Komentar-Unpinned-2-2020");
    expect(evicted?.syncState).toBe("remote");
    expect(kept?.syncState).toBe("indexed");
  });

  test("filter jurisdikcie prijme cz,sk z klienta aj cz-sk (predtým prázdny zoznam)", async () => {
    expect(parseJurisdictionFilter("cz,sk")).toEqual(["cz", "sk"]);
    expect(parseJurisdictionFilter("cz-sk")).toEqual(["cz", "sk"]);
    expect(parseJurisdictionFilter("all")).toEqual([]);
    expect(parseJurisdictionFilter(undefined)).toEqual([]);
    const { db } = createTempDb();
    const comma = await db.queryCatalog({ jurisdiction: "cz,sk" });
    const dash = await db.queryCatalog({ jurisdiction: "cz-sk" });
    expect(comma.totalCount).toBeGreaterThanOrEqual(14);
    expect(comma.totalCount).toBe(dash.totalCount);
    expect(comma.items.some((item) => item.jurisdiction === "sk")).toBe(true);
  });
});
