import { afterEach, describe, expect, test } from "bun:test";
import { sourceCitations } from "@legalwork/types/lawoss-source-citation";
import OpenCommentaryTools, { OPEN_COMMENTARY_SYSTEM, SOURCE_CITATIONS_SYSTEM } from "./lawoss-open-commentary-tools.js";
import { nativePluginTools } from "./native-plugin-test-support.js";

const closers: Array<() => Promise<void>> = [];
const previousUrl = process.env.LEGALWORK_SERVER_URL;

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  if (previousUrl === undefined) delete process.env.LEGALWORK_SERVER_URL;
  else process.env.LEGALWORK_SERVER_URL = previousUrl;
});

describe("lawoss_open_commentary native tool", () => {
  test("číta katalóg aj konkrétny § cez read-only serverové trasy bez schvaľovacej karty", async () => {
    const requests: string[] = [];
    const srv = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        requests.push(`${req.method} ${url.pathname}${url.search}`);
        if (url.pathname === "/lawoss/commentary/resolve") {
          return Response.json({
            query: url.searchParams.get("q"),
            catalogCount: 2,
            stale: false,
            items: [{ jurisdiction: "sk", law: "160/2015", repo: "Komentar-SK-CSP-160-2015", provisionKey: "137" }],
          });
        }
        if (url.pathname === "/lawoss/commentary/catalog") {
          return Response.json({ items: [{ repo: "Komentar-OSR-99-1963", title: "Občanský soudní řád" }], totalCount: 1 });
        }
        if (url.pathname === "/lawoss/commentary/laws/Komentar-OSR-99-1963/provisions/120") {
          return Response.json({
            repo: "Komentar-OSR-99-1963",
            provisionKey: "120",
            provisionLabel: "§ 120",
            consolidationDate: "2026-01-01",
            secondarySourceNotice: "Sekundární zdroj · nerecenzováno",
          });
        }
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    });
    closers.push(async () => { srv.stop(true); });
    process.env.LEGALWORK_SERVER_URL = srv.url.origin;

    const plugin = await nativePluginTools(OpenCommentaryTools, { sessionID: "ses_1", directory: "/prax/Klient" });
    closers.push(plugin.close);

    const asked: unknown[] = [];
    const searchRes = JSON.parse(
      await plugin.tool.lawoss_open_commentary!.execute(
        { action: "search_laws", query: "99/1963" },
        { sessionID: "ses_1", directory: "/prax/Klient", ask: async (v) => { asked.push(v); } },
      ),
    );
    expect(searchRes.totalCount).toBe(1);

    const provRes = JSON.parse(
      await plugin.tool.lawoss_open_commentary!.execute(
        { action: "provision", repo: "Komentar-OSR-99-1963", provision: "§ 120" },
        { sessionID: "ses_1", directory: "/prax/Klient", ask: async (v) => { asked.push(v); } },
      ),
    );
    expect(provRes.provisionKey).toBe("120");
    expect(provRes.readerLink).toBe("/komentare?zakon=Komentar-OSR-99-1963&p=120");
    expect(asked).toEqual([]);
    expect(plugin.runtime.permissions.length).toBe(0);
    expect(requests).toEqual([
      "GET /lawoss/commentary/catalog?q=99%2F1963&limit=20",
      "GET /lawoss/commentary/laws/Komentar-OSR-99-1963/provisions/120",
    ]);

    const resolvedRes = JSON.parse(
      await plugin.tool.lawoss_open_commentary!.execute(
        { action: "resolve_citation", query: "§ 137 CSP" },
        { sessionID: "ses_1", directory: "/prax/Klient", ask: async (v) => { asked.push(v); } },
      ),
    );
    expect(resolvedRes.items[0].readerLink).toBe("/komentare?zakon=Komentar-SK-CSP-160-2015&p=137");
    expect(asked).toEqual([]);
  });

  test("systémová veta pre prompt caching učí preferovať lawoss_open_commentary a overiť v primárnom prameni", () => {
    expect(OPEN_COMMENTARY_SYSTEM).toContain("lawoss_open_commentary");
    expect(OPEN_COMMENTARY_SYSTEM).toContain("secondary unreviewed source");
    expect(OPEN_COMMENTARY_SYSTEM).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  test("pokyn na citácie je pevný text a jeho vzor je platný odkaz", () => {
    expect(SOURCE_CITATIONS_SYSTEM).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(sourceCitations(SOURCE_CITATIONS_SYSTEM.replace("YYYY-MM-DD", "2026-12-30").replace("rozhodnutie/ECLI", "rozhodnutie/ECLI:SK:NSSR:2026:9900000001.1"))).toEqual([
      { target: { jurisdiction: "sk", number: "311", year: "2001", provision: "77", date: "2026-12-30" }, label: "§ 77 Zákonníka práce", quote: "verbatim quote" },
      { target: { jurisdiction: "sk", reference: "ECLI:SK:NSSR:2026:9900000001.1", point: "22" }, label: "4Cdo/3/2026, bod 22", quote: "verbatim quote" },
    ]);
    expect(SOURCE_CITATIONS_SYSTEM).toContain("never in files, e-mails, documents or tool inputs");
  });
});
