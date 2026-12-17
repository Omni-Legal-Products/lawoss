import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCommentaryCitationIndex, parseCitationQuery } from "./citation-index.js";
import { OpenCommentaryDb } from "./db.js";

const dirs: string[] = [];
const dbs: OpenCommentaryDb[] = [];

afterEach(() => {
  while (dbs.length) dbs.pop()?.close();
  while (dirs.length) {
    const dir = dirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createDb(): OpenCommentaryDb {
  const dir = mkdtempSync(join(tmpdir(), "lawoss-oc-cit-"));
  dirs.push(dir);
  const db = new OpenCommentaryDb(dir);
  dbs.push(db);
  return db;
}

const SAMPLE_CATALOG = [
  {
    jurisdiction: "CZ",
    law: "89/2012",
    abbreviation: "OZ",
    description: "Komentář k občanskému zákoníku (89/2012 Sb.)",
    total: 3,
    json: "89/2012/index.json",
    sources: { "LexaurinTheDog/Komentar-OZ-89-2012": { commit: "aaa" } },
  },
  {
    jurisdiction: "CZ",
    law: "2/1993",
    abbreviation: "Listina",
    description: "Listina základních práv a svobod (2/1993 Sb.)",
    total: 1,
    json: "2/1993/index.json",
    sources: { "LexaurinTheDog/Komentar-Ustava-Listina-1-2-1993": { commit: "bbb" } },
  },
  {
    jurisdiction: "SK",
    law: "40/1964",
    abbreviation: "OZ",
    description: "Občiansky zákonník č. 40/1964 Zb.",
    total: 1,
    json: "sk/40/1964/index.json",
    sources: { "LexaurinTheDog/Komentar-SK-OZ-40-1964": { commit: "ccc" } },
  },
  {
    jurisdiction: "SK",
    law: "160/2015",
    abbreviation: "CSP",
    description: "Civilný sporový poriadok č. 160/2015 Z. z.",
    total: 2,
    json: "sk/160/2015/index.json",
    sources: { "LexaurinTheDog/Komentar-SK-CSP-160-2015": { commit: "ddd" } },
  },
];

const LAW_PAYLOADS: Record<string, unknown> = {
  "89/2012/index.json": {
    law: "89/2012",
    entries: [
      {
        jurisdiction: "CZ",
        law: "89/2012",
        abbreviation: "OZ",
        type: "section",
        number: "2910",
        title: "Porušení zákonné povinnosti",
        heading: "§ 2910 — Porušení zákonné povinnosti",
        repository: "LexaurinTheDog/Komentar-OZ-89-2012",
        file: "26-zavazky-z-deliktu.md",
        path: "/89/2012/2910/",
        width: 1,
        coverage: "individual",
        url: "https://github.com/LexaurinTheDog/Komentar-OZ-89-2012/blob/main/26-zavazky-z-deliktu.md#-2910",
        source: "https://github.com/LexaurinTheDog/Komentar-OZ-89-2012/blob/aaa/26-zavazky-z-deliktu.md?plain=1#L10",
        alternatives: [],
      },
      {
        jurisdiction: "CZ",
        law: "89/2012",
        abbreviation: "OZ",
        type: "section",
        number: "1246",
        title: "Předkupní právo v rozsahu",
        heading: "§ 1245–1246 — Obecné ustanovení",
        repository: "LexaurinTheDog/Komentar-OZ-89-2012",
        file: "13-vecna-prava.md",
        path: "/89/2012/1246/",
        width: 2,
        coverage: "shared",
        url: "https://github.com/LexaurinTheDog/Komentar-OZ-89-2012/blob/main/13-vecna-prava.md#-1245",
        source: "https://github.com/LexaurinTheDog/Komentar-OZ-89-2012/blob/aaa/13-vecna-prava.md?plain=1#L55",
        alternatives: [],
      },
    ],
  },
  "2/1993/index.json": {
    law: "2/1993",
    entries: [
      {
        jurisdiction: "CZ",
        law: "2/1993",
        abbreviation: "Listina",
        type: "article",
        number: "36",
        title: "Právo na spravedlivý proces",
        heading: "Čl. 36 — Právo na spravedlivý proces",
        repository: "LexaurinTheDog/Komentar-Ustava-Listina-1-2-1993",
        file: "02-listina.md",
        path: "/2/1993/cl/36/",
        width: 1,
        coverage: "individual",
        url: "https://github.com/LexaurinTheDog/Komentar-Ustava-Listina-1-2-1993/blob/main/02-listina.md#cl-36",
        source: "https://github.com/LexaurinTheDog/Komentar-Ustava-Listina-1-2-1993/blob/bbb/02-listina.md?plain=1#L20",
        alternatives: [],
      },
    ],
  },
  "sk/40/1964/index.json": {
    law: "40/1964",
    entries: [
      {
        jurisdiction: "SK",
        law: "40/1964",
        abbreviation: "OZ",
        type: "section",
        number: "420",
        title: "Všeobecná zodpovednosť za škodu",
        heading: "§ 420 — Všeobecná zodpovednosť za škodu",
        repository: "LexaurinTheDog/Komentar-SK-OZ-40-1964",
        file: "06-zodpovednost.md",
        path: "/sk/40/1964/420/",
        width: 1,
        coverage: "individual",
        url: "https://github.com/LexaurinTheDog/Komentar-SK-OZ-40-1964/blob/main/06-zodpovednost.md#-420",
        source: "https://github.com/LexaurinTheDog/Komentar-SK-OZ-40-1964/blob/ccc/06-zodpovednost.md?plain=1#L12",
        alternatives: [],
      },
    ],
  },
  "sk/160/2015/index.json": {
    law: "160/2015",
    entries: [
      {
        jurisdiction: "SK",
        law: "160/2015",
        abbreviation: "CSP",
        type: "section",
        number: "137",
        title: "Druhy žalôb",
        heading: "§ 137 — Žaloba na plnenie a určenie",
        repository: "LexaurinTheDog/Komentar-SK-CSP-160-2015",
        file: "06-konanie.md",
        path: "/sk/160/2015/137/",
        width: 1,
        coverage: "individual",
        url: "https://github.com/LexaurinTheDog/Komentar-SK-CSP-160-2015/blob/main/06-konanie.md#-137",
        source: "https://github.com/LexaurinTheDog/Komentar-SK-CSP-160-2015/blob/ddd/06-konanie.md?plain=1#L5",
        alternatives: [],
      },
      {
        jurisdiction: "SK",
        law: "160/2015",
        abbreviation: "CSP",
        type: "article",
        number: "1",
        title: "Základné princípy",
        heading: "Čl. 1 — Právo na súdnu ochranu",
        repository: "LexaurinTheDog/Komentar-SK-CSP-160-2015",
        file: "01-principy.md",
        path: "/sk/160/2015/cl/1/",
        width: 1,
        coverage: "individual",
        url: "https://github.com/LexaurinTheDog/Komentar-SK-CSP-160-2015/blob/main/01-principy.md#cl-1",
        source: "https://github.com/LexaurinTheDog/Komentar-SK-CSP-160-2015/blob/ddd/01-principy.md?plain=1#L8",
        alternatives: [],
      },
    ],
  },
};

describe("OpenCommentaryCitationIndex (CZ + SK)", () => {
  test("parseCitationQuery rozpozná české aj slovenské citácie vrátane Čl. II § 1", () => {
    expect(parseCitationQuery("§ 2910 OZ")).toMatchObject({
      number: "2910",
      provisionType: "section",
      lawTerm: "oz",
      jurisdictionHint: null,
    });
    expect(parseCitationQuery("čl. 36 Listiny")).toMatchObject({
      number: "36",
      provisionType: "article",
      lawTerm: "listina",
    });
    expect(parseCitationQuery("čl. II § 1 191/1950")).toMatchObject({
      number: "1",
      provisionType: "section",
      romanSection: "II",
      lawNumber: "191/1950",
    });
    expect(parseCitationQuery("§ 420 OZ SK")).toMatchObject({
      number: "420",
      provisionType: "section",
      lawTerm: "oz",
      jurisdictionHint: "sk",
    });
    expect(parseCitationQuery("čl. 1 CSP")).toMatchObject({
      number: "1",
      provisionType: "article",
      lawTerm: "csp",
    });
  });

  test("rozlišuje CZ a SK citácie, mapuje zdieľané rozsahy a používa lokálnu SQLite cache offline", async () => {
    const db = createDb();
    let offline = false;
    let catalogFetches = 0;

    const idx = new OpenCommentaryCitationIndex(db, async (input) => {
      if (offline) throw new TypeError("offline");
      const url = String(input);
      if (url.endsWith("/catalog-all.json")) {
        catalogFetches++;
        return Response.json(SAMPLE_CATALOG, { headers: { ETag: '"cat-1"' } });
      }
      for (const [rel, payload] of Object.entries(LAW_PAYLOADS)) {
        if (url.endsWith(`/${rel}`)) return Response.json(payload);
      }
      return new Response(null, { status: 404 });
    });

    const czOz = await idx.resolve({ q: "§ 2910 OZ" });
    expect(czOz.items[0]).toMatchObject({
      jurisdiction: "cz",
      repo: "Komentar-OZ-89-2012",
      provisionKey: "2910",
      indexUrl: "https://lexaurinthedog.github.io/open-commentary-index/89/2012/2910/",
    });

    const skOz = await idx.resolve({ q: "§ 420 OZ SK" });
    expect(skOz.items[0]).toMatchObject({
      jurisdiction: "sk",
      repo: "Komentar-SK-OZ-40-1964",
      provisionKey: "420",
      indexUrl: "https://lexaurinthedog.github.io/open-commentary-index/sk/40/1964/420/",
    });

    const skCspArt = await idx.resolve({ q: "čl. 1 CSP" });
    expect(skCspArt.items[0]).toMatchObject({
      jurisdiction: "sk",
      repo: "Komentar-SK-CSP-160-2015",
      provisionKey: "cl-1",
    });

    const listina = await idx.resolve({ q: "čl. 36 Listiny" });
    expect(listina.items[0]).toMatchObject({
      jurisdiction: "cz",
      repo: "Komentar-Ustava-Listina-1-2-1993",
      provisionKey: "cl-36",
    });

    // Spoločný výklad § 1245–1246 mapuje § 1246 na primárny kľúč 1245
    const shared = await idx.resolve({ q: "§ 1246 OZ" });
    expect(shared.items[0]).toMatchObject({
      repo: "Komentar-OZ-89-2012",
      provisionKey: "1245",
      coverage: "shared",
    });
    expect(await idx.findSharedProvisionKey("Komentar-OZ-89-2012", "1246")).toBe("1245");

    // Offline cache hit
    offline = true;
    const offlineCsp = await idx.resolve({ q: "§ 137 CSP" });
    expect(offlineCsp.items[0]).toMatchObject({
      repo: "Komentar-SK-CSP-160-2015",
      provisionKey: "137",
    });
    expect(catalogFetches).toBe(1);
  });

  test("blokuje nedôveryhodné URL mimo lexaurinthedog.github.io", async () => {
    const db = createDb();
    const idx = new OpenCommentaryCitationIndex(
      db,
      async () => Response.json(SAMPLE_CATALOG),
      "https://evil.example/open-commentary-index",
    );
    const res = await idx.resolve({ q: "§ 2910 OZ" });
    expect(res.items).toEqual([]);
    expect(res.stale).toBe(true);
  });
});
